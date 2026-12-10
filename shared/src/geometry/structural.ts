import type { CadEditableDraft } from "../contracts/cad-v3-draft.js";
import type {
  Level,
  Point,
  StructuralElement,
} from "../contracts/floorplan.js";
import type { GeometryOptions } from "../contracts/geometry.js";
import type { StructuralHint } from "../contracts/jobs.js";
import {
  compareId,
  comparePoint,
  distance,
  dot,
  simplifyRing,
  stableId,
  unit,
} from "./math.js";
import { analyzeRooms } from "./rooms.js";
import { readWallSegments } from "./wall-graph.js";

const COLUMN_MIN_MM = 150;
const COLUMN_MAX_MM = 900;
const DEFAULT_CEILING_MM = 2700;
type Geometry = StructuralElement["geometry"];

/** Segment beam depth is vertical and measured down from the recorded top. */
export function structuralElevation({
  kind,
  geometry,
  elevation,
}: Pick<
  StructuralElement,
  "kind" | "geometry" | "elevation"
>): StructuralElement["elevation"] {
  return kind === "beam" && geometry.shape === "segment"
    ? { ...elevation, bottomMm: elevation.topMm - geometry.depthMm }
    : elevation;
}

function normalizedGeometry(geometry: Geometry): Geometry {
  if (geometry.shape === "rect")
    return { ...geometry, center: { ...geometry.center } };
  const [a, b] =
    comparePoint(geometry.a, geometry.b) <= 0
      ? [geometry.a, geometry.b]
      : [geometry.b, geometry.a];
  return { ...geometry, a: { ...a }, b: { ...b } };
}

function candidate(
  level: Level,
  hint: StructuralHint,
  id: string,
): StructuralElement {
  const geometry = normalizedGeometry(hint.geometry);
  const topMm = level.ceilingHeightMm ?? DEFAULT_CEILING_MM;
  const beamDepth = geometry.depthMm;
  return {
    id,
    kind: hint.kind,
    geometry,
    elevation: structuralElevation({
      kind: hint.kind,
      geometry,
      elevation: {
        bottomMm: hint.kind === "beam" ? Math.max(0, topMm - beamDepth) : 0,
        topMm,
      },
    }),
    status: "suggested",
    detectedBy: "heuristic",
    confidence: hint.confidence,
    reason:
      hint.reason ??
      (hint.kind === "beam"
        ? "Geometry comes from a layer assigned the beam role."
        : "Geometry comes from a layer assigned the column role."),
  };
}

function squareColumn(
  outline: Point[],
  tolerance: number,
): Geometry | undefined {
  const ring = simplifyRing(outline);
  if (ring.length !== 4) return undefined;
  const directions = ring.map((a, index) => unit(a, ring[(index + 1) % 4]!));
  if (
    directions.some(
      (direction, index) =>
        Math.abs(dot(direction, directions[(index + 1) % 4]!)) > 0.12,
    )
  )
    return undefined;
  const [a, b, c, d] = ring as [Point, Point, Point, Point];
  const sides = [
    distance(a, b),
    distance(b, c),
    distance(c, d),
    distance(d, a),
  ];
  const min = Math.min(...sides);
  const max = Math.max(...sides);
  if (
    min < COLUMN_MIN_MM ||
    max > COLUMN_MAX_MM ||
    max / min > 1.25 ||
    Math.abs(sides[0]! - sides[2]!) > tolerance ||
    Math.abs(sides[1]! - sides[3]!) > tolerance
  )
    return undefined;
  return {
    shape: "rect",
    center: { x: (a.x + b.x + c.x + d.x) / 4, y: (a.y + b.y + c.y + d.y) / 4 },
    widthMm: (sides[0]! + sides[2]!) / 2,
    depthMm: (sides[1]! + sides[3]!) / 2,
    rotationDeg: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
  };
}

function asColumn(geometry: Geometry) {
  if (geometry.shape === "rect")
    return {
      center: geometry.center,
      span: Math.max(geometry.widthMm, geometry.depthMm),
    };
  return {
    center: {
      x: (geometry.a.x + geometry.b.x) / 2,
      y: (geometry.a.y + geometry.b.y) / 2,
    },
    span: Math.max(distance(geometry.a, geometry.b), geometry.widthMm),
  };
}

function matchesColumn(a: StructuralElement, b: StructuralElement): boolean {
  if (a.kind !== "column" || b.kind !== "column") return false;
  const first = asColumn(a.geometry);
  const second = asColumn(b.geometry);
  return (
    Math.max(first.span, second.span) <=
      1.5 * Math.min(first.span, second.span) &&
    distance(first.center, second.center) <=
      Math.min(first.span, second.span) * 0.2
  );
}

/** Suggestions indicate where to review the drawing. They carry no structural certification. */
export function suggestStructural(
  level: Level,
  hints: readonly StructuralHint[],
  options?: GeometryOptions,
): StructuralElement[] {
  const { segments, closedOutlines } = analyzeRooms(
    { ...level, rooms: [] },
    options,
  );
  const candidates = hints.map((hint) =>
    candidate(
      level,
      hint,
      stableId("struct_hint_", [
        level.id,
        hint.kind,
        hint.ref ?? normalizedGeometry(hint.geometry),
      ]),
    ),
  );
  const tolerance = Math.max(10, options?.snapToleranceMm ?? 10);
  for (const { polygon, wallIds } of closedOutlines) {
    const geometry = squareColumn(polygon, tolerance);
    if (!geometry) continue;
    const suggestion = candidate(
      level,
      {
        kind: "column",
        geometry,
        reason: "Small near-square enclosure in the wall geometry.",
        confidence: 0.55,
      },
      stableId("struct_square_", [level.id, wallIds]),
    );
    if (!candidates.some((other) => matchesColumn(suggestion, other)))
      candidates.push(suggestion);
  }

  const atVertex = new Map<Point, Set<string>>();
  const neighbors = new Map<string, Set<string>>();
  const walls = readWallSegments(level);
  const byId = new Map(walls.map(({ wall }) => [wall.id, wall]));
  for (const { a, b, wallIds } of segments) {
    for (const point of [a, b]) {
      const ids = atVertex.get(point) ?? new Set<string>();
      for (const id of wallIds) ids.add(id);
      atVertex.set(point, ids);
    }
  }
  for (const ids of atVertex.values()) {
    for (const id of ids) {
      const adjacent = neighbors.get(id) ?? new Set<string>();
      for (const other of ids) if (id !== other) adjacent.add(other);
      neighbors.set(id, adjacent);
    }
  }

  for (const { wall, a, b, thicknessMm } of walls) {
    if (thicknessMm < 300 || distance(a, b) === 0) continue;
    const adjacent = [...(neighbors.get(wall.id) ?? [])]
      .map((id) => byId.get(id)!.thicknessMm)
      .sort((a, b) => a - b);
    if (!adjacent.length) continue;
    const median =
      (adjacent[Math.floor((adjacent.length - 1) / 2)]! +
        adjacent[Math.floor(adjacent.length / 2)]!) /
      2;
    if (thicknessMm < median * 2 || thicknessMm - median < 150) continue;
    const suggestion = candidate(
      level,
      {
        kind: "column",
        geometry: {
          shape: "segment",
          a,
          b,
          widthMm: thicknessMm,
          depthMm: thicknessMm,
        },
        reason:
          "Wall thickness is at least twice the median of its adjacent walls.",
        confidence: 0.4,
      },
      stableId("struct_thick_", [level.id, wall.id]),
    );
    if (!candidates.some((other) => matchesColumn(suggestion, other)))
      candidates.push(suggestion);
  }

  const result = new Map(
    level.structural
      .filter(
        ({ id, status }) =>
          status !== "suggested" ||
          (!id.startsWith("struct_square_") && !id.startsWith("struct_thick_")),
      )
      .map((element) => [
        element.id,
        {
          ...element,
          geometry: structuredClone(element.geometry),
          elevation: { ...element.elevation },
        },
      ]),
  );
  for (const suggestion of candidates) {
    const previous = result.get(suggestion.id);
    if (previous && previous.status !== "suggested") continue;
    if (
      [...result.values()].some(
        (element) =>
          element.id !== suggestion.id &&
          element.status !== "suggested" &&
          matchesColumn(suggestion, element),
      )
    )
      continue;
    result.set(suggestion.id, suggestion);
  }
  return [...result.values()].sort((a, b) => compareId(a.id, b.id));
}

export function structureOutline({
  geometry,
}:
  | StructuralElement
  | CadEditableDraft["level"]["structural"][number]): Point[] {
  if (geometry.shape === "polygon") return geometry.outline;
  if (geometry.shape === "rect") {
    const angle = (geometry.rotationDeg * Math.PI) / 180;
    const halfW = geometry.widthMm / 2;
    const halfD = geometry.depthMm / 2;
    return (
      [
        [-halfW, -halfD],
        [halfW, -halfD],
        [halfW, halfD],
        [-halfW, halfD],
      ] as const
    ).map(([x, y]) => ({
      x: geometry.center.x + x * Math.cos(angle) - y * Math.sin(angle),
      y: geometry.center.y + x * Math.sin(angle) + y * Math.cos(angle),
    }));
  }
  const { a, b, widthMm } = geometry;
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const dx = (-Math.sin(angle) * widthMm) / 2;
  const dy = (Math.cos(angle) * widthMm) / 2;
  return [
    { x: a.x + dx, y: a.y + dy },
    { x: b.x + dx, y: b.y + dy },
    { x: b.x - dx, y: b.y - dy },
    { x: a.x - dx, y: a.y - dy },
  ];
}
