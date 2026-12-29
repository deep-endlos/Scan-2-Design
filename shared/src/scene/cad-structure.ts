import {
  CAD_V3_LEVEL_DATUM,
  cadDraftDependencies,
  type CadEditableDraft,
} from "../contracts/cad-v3-draft.js";
import type { Point } from "../contracts/floorplan.js";
import type { SceneMesh } from "../contracts/scene.js";
import type { ValidationIssue } from "../contracts/validation.js";
import {
  along,
  bounds,
  left,
  signedArea,
  simplifyRing,
  unit,
} from "../geometry/math.js";
import { structureOutline } from "../geometry/structural.js";
import { difference, intersect, union, type Pair } from "./clipping.js";
import { triangulateSurface } from "./surfaces.js";

type Geometry = CadEditableDraft["level"]["structural"][number]["geometry"];
type PolygonGeometry = Extract<Geometry, { shape: "polygon" }>;
type Vertical = CadEditableDraft["level"]["openings"][number]["vertical"];
const validRange = (
  value: Vertical,
): value is Exclude<Vertical, { status: "unknown" }> & {
  datum: typeof CAD_V3_LEVEL_DATUM;
} => value.status !== "unknown" && value.datum === CAD_V3_LEVEL_DATUM;
const clearanceToleranceMm = 1e-5;
const clearanceComparisonLimit = 200_000;

/** Check effective ranges only. Source with unknown elevation cannot establish clearance. */
export function cadOpeningClearanceIssues(
  level: CadEditableDraft["level"],
): ValidationIssue[] {
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const walls = new Map(level.walls.map((wall) => [wall.id, wall]));
  const items = level.structural.flatMap((item) => {
    if (item.status === "dismissed" || !validRange(item.vertical)) return [];
    const outline = structureOutline(item);
    const holes = item.geometry.shape === "polygon" ? item.geometry.holes : [];
    return [
      {
        item,
        vertical: item.vertical,
        rings: [
          closedRing(outline),
          ...holes.map((hole) => closedRing(hole, true)),
        ],
        box: bounds(outline),
      },
    ];
  });
  const issues: ValidationIssue[] = [];
  let comparisons = 0;
  for (const opening of level.openings) {
    if (!validRange(opening.vertical)) continue;
    const wall = walls.get(opening.wallId)!;
    const a = nodes.get(wall.startNodeId)!;
    const b = nodes.get(wall.endNodeId)!;
    const direction = unit(a, b);
    const across = left(direction);
    const start = along(a, direction, opening.offsetMm);
    const end = along(start, direction, opening.widthMm);
    const half = wall.thicknessMm / 2;
    const outline = [
      along(start, across, -half),
      along(end, across, -half),
      along(end, across, half),
      along(start, across, half),
    ];
    const box = bounds(outline);
    for (const { item, vertical, rings, box: candidate } of items) {
      if (++comparisons > clearanceComparisonLimit)
        return [
          ...issues,
          {
            code: "STRUCTURAL_CLEARANCE_LIMIT",
            severity: "error",
            message:
              "The plan has too many opening and structure pairs to check clearance.",
          },
        ];
      if (
        candidate.maxX <= box.minX ||
        candidate.minX >= box.maxX ||
        candidate.maxY <= box.minY ||
        candidate.minY >= box.maxY ||
        Math.min(opening.vertical.topMm, vertical.topMm) -
          Math.max(opening.vertical.bottomMm, vertical.bottomMm) <=
          clearanceToleranceMm
      )
        continue;
      if (!intersect([closedRing(outline)], rings).length) continue;
      issues.push({
        code: "OPENING_STRUCTURE_CLASH",
        severity: "error",
        message:
          item.kind === "beam"
            ? "The beam crosses this opening's clear space. Review the beam elevation or the opening height."
            : "A column crosses this opening's clear space. Review the opening and structural suggestion.",
        ref: { type: "opening", id: opening.id },
      });
      break;
    }
  }
  return issues;
}

/**
 * Columns and beams whose effective range reaches above the level ceiling.
 * Every evidence status is checked and nothing is changed: a measured,
 * entered or carried-forward value above a lowered ceiling is reported for
 * the user to resolve. Openings are checked by OPENING_ABOVE_WALL.
 */
export function cadCeilingIssues(
  level: CadEditableDraft["level"],
): ValidationIssue[] {
  const ceiling = level.ceilingHeightMm;
  if (ceiling === null) return [];
  return level.structural.flatMap((item) =>
    item.status !== "dismissed" &&
    validRange(item.vertical) &&
    item.vertical.topMm > ceiling + clearanceToleranceMm
      ? [
          {
            code: "STRUCTURE_ABOVE_CEILING" as const,
            severity: "error" as const,
            message:
              (item.kind === "beam" ? "This beam" : "This column") +
              " reaches above the " +
              ceiling +
              " mm ceiling. Review its elevation or the ceiling height.",
            ref: { type: "structural" as const, id: item.id },
          },
        ]
      : [],
  );
}

type CadLevel = CadEditableDraft["level"];

/** Project the part of each footprint inside the wall onto its local axis.
 * Unknown column heights reserve their footprint for placement only.
 * The authoritative clearance check still requires known elevations.
 */
export function cadOpeningFit(
  level: CadLevel,
  opening: CadLevel["openings"][number],
) {
  const wall = level.walls.find((w) => w.id === opening.wallId);
  const a = level.nodes.find((n) => n.id === wall?.startNodeId);
  const b = level.nodes.find((n) => n.id === wall?.endNodeId);
  if (!wall || !a || !b) return;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length < 1e-6) return;
  const dir = unit(a, b);
  const normal = left(dir);
  const half = wall.thicknessMm / 2;
  const strip = [
    along(a, normal, -half),
    along(b, normal, -half),
    along(b, normal, half),
    along(a, normal, half),
  ];
  const box = bounds(strip);
  const mask = [closedRing(strip)];
  const blocked: { start: number; end: number; id: string; kind: string }[] =
    [];
  for (const other of level.openings) {
    if (other.id !== opening.id && other.wallId === wall.id)
      blocked.push({
        start: other.offsetMm,
        end: other.offsetMm + other.widthMm,
        id: other.id,
        kind: "opening",
      });
  }
  for (const item of level.structural) {
    if (item.status === "dismissed") continue;
    const v = item.vertical,
      o = opening.vertical;
    if (validRange(v) && validRange(o)) {
      if (
        Math.min(v.topMm, o.topMm) - Math.max(v.bottomMm, o.bottomMm) <=
        clearanceToleranceMm
      )
        continue;
    } else if (item.kind !== "column") continue;
    const outline = structureOutline(item);
    const candidate = bounds(outline);
    if (
      candidate.maxX <= box.minX ||
      candidate.minX >= box.maxX ||
      candidate.maxY <= box.minY ||
      candidate.minY >= box.maxY
    )
      continue;
    const holes = item.geometry.shape === "polygon" ? item.geometry.holes : [];
    for (const [outer] of intersect(mask, [
      closedRing(outline),
      ...holes.map((h) => closedRing(h, true)),
    ])) {
      let start = length,
        end = 0;
      for (const [x, y] of outer!) {
        const t = (x - a.x) * dir.x + (y - a.y) * dir.y;
        start = Math.min(start, t);
        end = Math.max(end, t);
      }
      if (end > start)
        blocked.push({ start, end, id: item.id, kind: item.kind });
    }
  }
  const { offsetMm, widthMm } = opening;
  const conflicts = blocked.filter(
    (c) => c.start < offsetMm + widthMm - 1e-6 && c.end > offsetMm + 1e-6,
  );
  const outside = offsetMm < 0 || offsetMm + widthMm > length + 1e-6;
  const gaps: { start: number; end: number }[] = [];
  let cursor = 0;
  for (const block of blocked.sort((x, y) => x.start - y.start)) {
    if (block.start > cursor)
      gaps.push({ start: cursor, end: Math.min(length, block.start) });
    cursor = Math.max(cursor, block.end);
    if (cursor >= length) break;
  }
  if (cursor < length) gaps.push({ start: cursor, end: length });
  let maxWidth = 0,
    atOffset = 0;
  let fix: { offsetMm: number; widthMm: number } | undefined;
  for (const gap of gaps) {
    if (offsetMm >= gap.start - 1e-6 && offsetMm < gap.end)
      atOffset = gap.end - offsetMm;
    // Round inward to avoid placing a jamb inside a fractional footprint.
    const start = Math.ceil((gap.start - 1e-7) * 100) / 100;
    const end = Math.floor((gap.end + 1e-7) * 100) / 100;
    const available = Math.round((end - start) * 100) / 100;
    if (available <= 0) continue;
    maxWidth = Math.max(maxWidth, available);
    const width = Math.min(widthMm, available);
    const offset = Math.max(start, Math.min(end - width, offsetMm));
    if (
      !fix ||
      width > fix.widthMm ||
      (width === fix.widthMm &&
        Math.abs(offset - offsetMm) < Math.abs(fix.offsetMm - offsetMm))
    )
      fix = { offsetMm: Number(offset.toFixed(8)), widthMm: width };
  }
  return {
    length,
    conflicts,
    outside,
    maxWidth,
    atOffset: Math.floor((atOffset + 1e-7) * 100) / 100,
    fix,
  };
}

function closedRing(points: Point[], hole = false): Pair[] {
  const ordered =
    signedArea(points) > 0 !== hole ? points : points.toReversed();
  return [...ordered, ordered[0]!].map(({ x, y }) => [x, y]);
}

function supportedRings({
  outline,
  holes,
}: PolygonGeometry): Pair[][] | undefined {
  const origin = outline[0]!;
  const rings = [outline, ...holes].map((ring, i) => {
    const local = simplifyRing(
      ring.map(({ x, y }) => ({ x: x - origin.x, y: y - origin.y })),
    );
    return signedArea(local) > 0 === (i === 0) ? local : local.reverse();
  });
  if (
    rings.some((ring) => ring.length < 3 || Math.abs(signedArea(ring)) < 1e-6)
  )
    return;
  const toClosed = (ring: Point[]): Pair[] =>
    [...ring, ring[0]!].map(({ x, y }) => [x, y]);
  const unioned = union([[toClosed(rings[0]!)]]);
  const cuts = rings.slice(1).map((ring) => [toClosed([...ring].reverse())]);
  const result = unioned.length === 1 ? difference(unioned[0]!, cuts) : [];
  const actual = result[0];
  if (result.length !== 1 || !actual || actual.length !== rings.length) return;
  const sameVertices = (path: Pair[], ring: Point[]) => {
    const key = (x: number, y: number) =>
      `${Math.round(x * 1e6)}:${Math.round(y * 1e6)}`;
    const vertices = new Set(ring.map(({ x, y }) => key(x, y)));
    return (
      path.length === ring.length + 1 &&
      path.slice(0, -1).every(([x, y]) => vertices.delete(key(x, y)))
    );
  };
  if (
    !sameVertices(actual[0]!, rings[0]!) ||
    !rings
      .slice(1)
      .every((ring) => actual.slice(1).some((path) => sameVertices(path, ring)))
  )
    return;
  return rings.map((ring) =>
    ring.map(({ x, y }) => [x + origin.x, y + origin.y]),
  );
}

/** Native V3 rendering expands the subset of structures handled by the V1 projection. */
export function cadSceneDependencies(draft: CadEditableDraft) {
  const dependencies = cadDraftDependencies(draft);
  const awaiting = new Set(dependencies.structuralElevationIds);
  dependencies.structuralProjectionIds = draft.level.structural
    .filter(
      (item) =>
        item.status !== "dismissed" &&
        !awaiting.has(item.id) &&
        item.vertical.status !== "unknown" &&
        item.vertical.datum === CAD_V3_LEVEL_DATUM &&
        item.geometry.shape === "polygon" &&
        !supportedRings(item.geometry),
    )
    .map(({ id }) => id);
  return dependencies;
}

export function cadPolygonMeshes(
  geometry: PolygonGeometry,
  id: string,
  kind: "beam" | "column",
  levelId: string,
  bottomMm: number,
  topMm: number,
  /** Where to divide a side, as fractions of its length. */
  splits: (a: Pair, b: Pair) => number[] = () => [],
): SceneMesh[] {
  const rings = supportedRings(geometry);
  if (!rings) throw new Error("Unsupported CAD structural footprint.");
  const name = `${kind}:${id}`;
  const fields = { name, metadata: { kind, id, levelId }, material: kind };
  const meshes: SceneMesh[] = [];
  for (const [part, y, normal] of [
    ["top", topMm, 1],
    ["bottom", bottomMm, -1],
  ] as const) {
    const mesh = triangulateSurface(fields, rings, ([x, z]) => ({ x, y, z }), {
      x: 0,
      y: normal,
      z: 0,
    });
    if (!mesh) throw new Error("CAD structural cap could not be triangulated.");
    meshes.push({ ...mesh, meshId: `${name}:${part}` });
  }
  for (const [i, ring] of rings.entries()) {
    ring.forEach(([x, z], j) => {
      const [nextX, nextZ] = ring[(j + 1) % ring.length]!;
      const span = Math.hypot(nextX - x, nextZ - z);
      const stops = [0, span];
      for (const t of splits([x, z], [nextX, nextZ]))
        if (stops.every((s) => Math.abs(s - t * span) > 1))
          stops.push(t * span);
      stops.sort((p, q) => p - q);
      for (const [k, start] of stops.slice(0, -1).entries()) {
        const end = stops[k + 1]!;
        const mesh = triangulateSurface(
          fields,
          [
            [
              [start, bottomMm],
              [end, bottomMm],
              [end, topMm],
              [start, topMm],
            ],
          ],
          ([s, y]) => ({
            x: x + ((nextX - x) * s) / span,
            y,
            z: z + ((nextZ - z) * s) / span,
          }),
          { x: nextZ - z, y: 0, z: x - nextX },
        );
        const part = k ? `:${k}` : "";
        if (mesh)
          meshes.push({ ...mesh, meshId: `${name}:side:${i}:${j}${part}` });
      }
    });
  }
  return meshes;
}
