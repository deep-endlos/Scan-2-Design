import { nicheGeometry } from "./niches.js";
import type { Level, Opening, Point, Wall } from "../contracts/floorplan.js";
import type { SceneSurface, WallSide } from "../contracts/scene.js";
import { findArcs } from "../geometry/arc-chains.js";
import { difference, union, type Pair, type Polygon } from "./clipping.js";
import { openingMeshes, type ApertureCut } from "./openings.js";
import {
  clippedSurface,
  triangulateSurface,
  type SurfaceFields,
} from "./surfaces.js";

const EPSILON = 1e-5;

interface WallFrame {
  wall: Wall;
  origin: Point;
  direction: Pair;
  halfWidth: number;
  length: number;
  height: number;
  cuts: ApertureCut[];
  niches: Opening[];
  arc?: { left: Pair[]; right: Pair[]; startId: string; endId: string };
}

interface Footprint {
  frame: WallFrame;
  polygon: Polygon;
  key: string;
  bounds: [minX: number, minY: number, maxX: number, maxY: number];
  arcSteps?: number;
  /** Walls meeting in a corner piece. Its edges continue their faces. */
  joint?: WallFrame[];
}

interface Band {
  bottom: number;
  top: number;
  pieces: Footprint[];
}

type WallSurface = Omit<SceneSurface, "meshId">;

function at(frame: WallFrame, along: number, across: number): Pair {
  const [dx, dy] = frame.direction;
  return [
    frame.origin.x + dx * along - dy * across,
    frame.origin.y + dy * along + dx * across,
  ];
}

function station(frame: WallFrame, [x, y]: Pair): number {
  return (
    (x - frame.origin.x) * frame.direction[0] +
    (y - frame.origin.y) * frame.direction[1]
  );
}

// Wall faces are built from horizontal bands, which can only cut rectangles.
// An arch is therefore cut as its bounding rectangle, and archSurfaces fills
// the two corners above the curve on each face and adds the curved underside
// (intrados). The curve is a semicircle, or a segmental arc when the opening
// is lower than half its width.
const ARCH_SEGMENT_RADIANS = (3 * Math.PI) / 180;

export function archCurve(cut: ApertureCut): Pair[] | undefined {
  if (cut.opening.kind !== "arch") return;
  const width = cut.end - cut.start;
  const half = width / 2;
  const rise = Math.min(half, cut.top - cut.bottom);
  if (width <= EPSILON || rise <= EPSILON) return;
  const radius = (half * half + rise * rise) / (2 * rise);
  const middle = (cut.start + cut.end) / 2;
  const centerHeight = cut.top - radius;
  // Springing angle: where the circle meets the opening's sides.
  const from = Math.asin(Math.min(1, (cut.top - rise - centerHeight) / radius));
  const sweep = Math.PI - 2 * from;
  const count = Math.min(
    96,
    Math.max(16, Math.ceil(sweep / ARCH_SEGMENT_RADIANS)),
  );
  // From the start-side springing point over the crown to the end side.
  return Array.from({ length: count + 1 }, (_, i): Pair => {
    if (i === 0) return [cut.start, cut.top - rise];
    if (i === count) return [cut.end, cut.top - rise];
    const angle = Math.PI - from - (sweep * i) / count;
    return [
      middle + radius * Math.cos(angle),
      centerHeight + radius * Math.sin(angle),
    ];
  });
}

function archSurfaces(
  level: Level,
  frame: WallFrame,
  cut: ApertureCut,
): WallSurface[] {
  const curve = archCurve(cut);
  if (!curve) return [];
  const crown = Math.floor(curve.length / 2);
  const [dx, dy] = frame.direction;
  const point = (along: number, across: number, height: number) => {
    const [x, z] = at(frame, along, across);
    return { x, y: level.elevationMm + height, z };
  };
  const surfaces: WallSurface[] = [];
  // Side A is the face at +half width, side B at -half width.
  for (const [side, across, outward] of [
    ["A", frame.halfWidth, { x: -dy, y: 0, z: dx }],
    ["B", -frame.halfWidth, { x: dy, y: 0, z: -dx }],
  ] as const) {
    const corners: Pair[][] = [
      [[cut.start, cut.top], ...curve.slice(0, crown + 1).toReversed()],
      [[cut.end, cut.top], ...curve.slice(crown)],
    ];
    for (const ring of corners) {
      const surface = triangulateSurface(
        wallFields(level.id, frame, side),
        [ring],
        ([along, height]) => point(along, across, height),
        outward,
      );
      if (surface) surfaces.push(surface);
    }
  }
  // The underside is one strip with shared vertices so it shades smoothly.
  const n = curve.length;
  const outer = [
    ...curve.map(([along, height]) => point(along, frame.halfWidth, height)),
    ...curve
      .toReversed()
      .map(([along, height]) => point(along, -frame.halfWidth, height)),
  ];
  // The underside faces into the opening: towards the middle of its sill.
  const sill = point((cut.start + cut.end) / 2, 0, cut.bottom);
  const triangles: number[] = [];
  for (let i = 0; i + 1 < n; i++) {
    const a = i;
    const b = i + 1;
    const c = 2 * n - 1 - i;
    const d = 2 * n - 2 - i;
    const origin = outer[a]!;
    const toward = {
      x: sill.x - origin.x,
      y: sill.y - origin.y,
      z: sill.z - origin.z,
    };
    for (const [p, q, r] of [
      [a, b, c],
      [b, d, c],
    ] as const) {
      const o = outer[p]!;
      const u = outer[q]!;
      const v = outer[r]!;
      const ux = u.x - o.x,
        uy = u.y - o.y,
        uz = u.z - o.z;
      const vx = v.x - o.x,
        vy = v.y - o.y,
        vz = v.z - o.z;
      const facing =
        (uy * vz - uz * vy) * toward.x +
        (uz * vx - ux * vz) * toward.y +
        (ux * vy - uy * vx) * toward.z;
      triangles.push(...(facing >= 0 ? [p, q, r] : [p, r, q]));
    }
  }
  surfaces.push({
    ...wallFields(level.id, frame, "end", cut),
    geometry: "surface",
    outer,
    triangles,
  });
  return surfaces;
}

function framesFor(level: Level): WallFrame[] {
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const openings = new Map<string, Opening[]>();
  for (const opening of level.openings) {
    const onWall = openings.get(opening.wallId) ?? [];
    onWall.push(opening);
    openings.set(opening.wallId, onWall);
  }

  return level.walls
    .toSorted((a, b) => (a.id < b.id ? -1 : a.id === b.id ? 0 : 1))
    .flatMap((wall) => {
      const origin = nodes.get(wall.startNodeId);
      const end = nodes.get(wall.endNodeId);
      const height = wall.heightMm ?? level.ceilingHeightMm;
      if (!origin || !end || !height) return [];

      const dx = end.x - origin.x;
      const dy = end.y - origin.y;
      const length = Math.hypot(dx, dy);
      if (length < EPSILON) return [];

      const hosted = openings.get(wall.id) ?? [];
      const cuts = hosted
        .filter((o) => !o.niche)
        .map((opening) => ({
          opening,
          start: Math.max(0, opening.offsetMm),
          end: Math.min(length, opening.offsetMm + opening.widthMm),
          bottom: opening.sillHeightMm,
          top: Math.min(height, opening.sillHeightMm + opening.heightMm),
        }))
        .filter(
          ({ start, end, bottom, top }) =>
            end - start > EPSILON && top - bottom > EPSILON,
        );

      return [
        {
          wall,
          origin,
          direction: [dx / length, dy / length],
          niches: hosted.filter((o) => o.niche),
          halfWidth: wall.thicknessMm / 2,
          length,
          height,
          cuts,
        },
      ];
    });
}

// Replace an editable chain with one annular strip. Keep the original frames
// for stepped heights and openings whose stations are measured along chords.
function curvedFrames(level: Level, frames: WallFrame[]) {
  const byId = new Map(frames.map((frame) => [frame.wall.id, frame]));
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const replaced = new Set<string>();
  for (const arc of findArcs(level)) {
    const first = byId.get(arc.wallIds[0]!);
    if (!first || arc.radius <= first.halfWidth) continue;
    if (
      arc.wallIds.some((id) => {
        const frame = byId.get(id);
        return (
          !frame ||
          frame.niches.length ||
          frame.cuts.length ||
          frame.height !== first.height
        );
      })
    )
      continue;
    const startId = arc.nodeIds[0]!;
    const endId = arc.nodeIds.at(-1)!;
    const angle = (id: string) => {
      const p = nodes.get(id)!;
      return Math.atan2(p.y - arc.center.y, p.x - arc.center.x);
    };
    const base = angle(startId);
    let sweep = 0;
    for (let i = 1; i < arc.nodeIds.length; i++) {
      const delta = angle(arc.nodeIds[i]!) - angle(arc.nodeIds[i - 1]!);
      sweep += Math.atan2(Math.sin(delta), Math.cos(delta));
    }
    if (Math.abs(sweep) < EPSILON || Math.abs(sweep) >= 2 * Math.PI) continue;
    // Limit both angular spacing and chord error on the outer radius.
    const step = Math.min(
      Math.PI / 90,
      2 * Math.acos(1 - 0.25 / (arc.radius + first.halfWidth)),
    );
    const steps = Math.min(720, Math.ceil(Math.abs(sweep) / step));
    const rail = (offset: number) =>
      Array.from({ length: steps + 1 }, (_, i): Pair => {
        const theta = base + (sweep * i) / steps;
        const radius = arc.radius - Math.sign(sweep) * offset;
        return [
          arc.center.x + radius * Math.cos(theta),
          arc.center.y + radius * Math.sin(theta),
        ];
      });
    first.arc = {
      left: rail(first.halfWidth),
      right: rail(-first.halfWidth),
      startId,
      endId,
    };
    for (const id of arc.wallIds.slice(1)) replaced.add(id);
  }
  return frames.filter((frame) => !replaced.has(frame.wall.id));
}

function footprint(frame: WallFrame, points: Pair[]): Footprint {
  return {
    frame,
    polygon: [[...points, points[0]!]],
    key: points.flat().join(","),
    bounds: [
      Math.min(...points.map(([x]) => x)),
      Math.min(...points.map(([, y]) => y)),
      Math.max(...points.map(([x]) => x)),
      Math.max(...points.map(([, y]) => y)),
    ],
  };
}

function hull(points: Pair[]): Pair[] {
  const sorted = points.toSorted(([ax, ay], [bx, by]) => ax - bx || ay - by);
  function half(sequence: Pair[]) {
    const result: Pair[] = [];
    for (const point of sequence) {
      while (result.length >= 2) {
        const a = result.at(-2)!;
        const b = result.at(-1)!;
        if (
          (b[0] - a[0]) * (point[1] - a[1]) -
            (b[1] - a[1]) * (point[0] - a[0]) >
          EPSILON
        )
          break;
        result.pop();
      }
      result.push(point);
    }
    return result.slice(0, -1);
  }
  return half(sorted).concat(half(sorted.toReversed()));
}

interface Joint {
  owner: WallFrame;
  points: Pair[];
  /** Straight walls only, with their direction away from the node. */
  arms: { frame: WallFrame; node: Pair; out: Pair }[];
  curved: boolean;
}
// Sharper corners than about 39 degrees keep a bevel instead of a long spike.
const MITRE_LIMIT = 3;

/** Where the two outer faces of a corner meet, when all its walls lean one way. */
function mitre({ arms, curved }: Joint): Pair[] {
  if (curved || arms.length < 2) return [];
  const sorted = arms
    .map((arm) => ({ ...arm, angle: Math.atan2(arm.out[1], arm.out[0]) }))
    .sort((a, b) => a.angle - b.angle);
  for (const [i, a] of sorted.entries()) {
    const b = sorted[(i + 1) % sorted.length]!;
    const turn = b.angle - a.angle + (i + 1 === sorted.length ? 2 * Math.PI : 0);
    if (turn <= Math.PI + 1e-6) continue;
    const [ax, ay] = a.out,
      [bx, by] = b.out;
    const p = a.frame.halfWidth,
      q = b.frame.halfWidth;
    const cross = ax * by - ay * bx;
    if (Math.abs(cross) < 1e-6) return [];
    // Left face of a meets right face of b, relative to the node.
    const rx = q * by + p * ay,
      ry = -q * bx - p * ax;
    const s = (rx * by - ry * bx) / cross;
    const x = -p * ay + s * ax,
      y = p * ax + s * ay;
    return Math.hypot(x, y) <= MITRE_LIMIT * Math.max(p, q)
      ? [[a.node[0] + x, a.node[1] + y]]
      : [];
  }
  return [];
}

// At each height band, openings split wall strips along their centreline. At a
// shared endpoint the convex hull of the remaining wall cross-sections and their
// outer corner provides a square mitre, or a bounded bevel at sharp corners. The union of strips and bevels has one exterior at L/T/X
// joins, including when adjoining walls have different heights or thicknesses.
function bandAt(
  frames: WallFrame[],
  corners: Map<string, string>,
  bottom: number,
  top: number,
): Band {
  const pieces: Footprint[] = [];
  const endpoints = new Map<string, Joint>();
  const sample = (bottom + top) / 2;
  for (const frame of frames) {
    if (sample >= frame.height) continue;
    const cuts = frame.cuts
      .filter((cut) => sample > cut.bottom && sample < cut.top)
      .sort((a, b) => a.start - b.start);
    let cursor = 0;
    const half = frame.halfWidth;

    function addJoint(nodeId: string, a: Pair, b: Pair, out?: 1 | -1) {
      const id = corners.get(nodeId) ?? nodeId;
      const joint: Joint = endpoints.get(id) ?? {
        owner: frame,
        points: [],
        arms: [],
        curved: false,
      };
      joint.points.push(a, b);
      if (out)
        joint.arms.push({
          frame,
          node: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
          out: [frame.direction[0] * out, frame.direction[1] * out],
        });
      else joint.curved = true;
      endpoints.set(id, joint);
    }

    if (frame.arc) {
      const { left, right, startId, endId } = frame.arc;
      pieces.push({
        ...footprint(frame, [...right, ...left.toReversed()]),
        arcSteps: right.length - 1,
      });
      addJoint(startId, right[0]!, left[0]!);
      addJoint(endId, right.at(-1)!, left.at(-1)!);
      continue;
    }

    function addStrip(start: number, end: number) {
      if (end - start <= EPSILON) return;
      pieces.push(
        footprint(frame, [
          at(frame, start, -half),
          at(frame, end, -half),
          at(frame, end, half),
          at(frame, start, half),
        ]),
      );
      if (start === 0)
        addJoint(
          frame.wall.startNodeId,
          at(frame, start, -half),
          at(frame, start, half),
          1,
        );
      if (end === frame.length)
        addJoint(
          frame.wall.endNodeId,
          at(frame, end, -half),
          at(frame, end, half),
          -1,
        );
    }

    for (const cut of cuts) {
      addStrip(cursor, cut.start);
      cursor = Math.max(cursor, cut.end);
    }
    addStrip(cursor, frame.length);
  }
  for (const joint of endpoints.values()) {
    const { owner, points, arms } = joint;
    if (points.length < 4) continue;
    const corner = hull([...points, ...mitre(joint)]);
    if (corner.length >= 3)
      pieces.push({
        ...footprint(owner, corner),
        joint: arms.map(({ frame }) => frame),
      });
  }
  return { bottom, top, pieces };
}

function wallFields(
  levelId: string,
  frame: WallFrame,
  side: WallSide,
  cut?: ApertureCut,
): SurfaceFields {
  if (cut) {
    const { id, kind } = cut.opening;
    return {
      name: `opening:${id}`,
      metadata: { kind: "opening", id, levelId },
      material: kind === "door" || kind === "window" ? kind : "opening",
    };
  }
  const id = frame.wall.id;
  return {
    name: `wall:${id}:${side}`,
    metadata: { kind: "wall", id, side, levelId },
    material: "wall",
  };
}

interface Edge {
  a: Pair;
  b: Pair;
  frame: WallFrame;
  curveSide?: "A" | "B";
}

/** Signed distance from the centreline: positive on side A. */
function offset({ origin, direction }: WallFrame, [x, y]: Pair) {
  return direction[0] * (y - origin.y) - direction[1] * (x - origin.x);
}

function edgesOf({ polygon, frame, arcSteps, joint }: Footprint): Edge[] {
  const ring = polygon[0]!;
  return ring.slice(0, -1).map((a, i): Edge => {
    const b = ring[i + 1]!;
    const owner = joint?.find((f) =>
      [offset(f, a), offset(f, b)].every(
        (d, _, [first]) =>
          Math.abs(Math.abs(d) - f.halfWidth) < EPSILON &&
          Math.abs(d - first!) < EPSILON,
      ),
    );
    const edge: Edge = { a, b, frame: owner ?? frame };
    if (arcSteps && i < arcSteps) edge.curveSide = "B";
    if (arcSteps && i > arcSteps && i <= 2 * arcSteps) edge.curveSide = "A";
    return edge;
  });
}

type CurvedFace = { surface: WallSurface; vertices: Map<string, number> };

// Weld adjacent clipped spans so Babylon interpolates normals along each
// curved side, while the caps and end faces retain their sharp edges.
function addCurvedSpan(
  faces: Map<string, CurvedFace>,
  fields: SurfaceFields,
  a: Pair,
  b: Pair,
  bottom: number,
  top: number,
) {
  const face: CurvedFace = faces.get(fields.name) ?? {
    surface: { ...fields, geometry: "surface", outer: [], triangles: [] },
    vertices: new Map(),
  };
  const { surface, vertices } = face;
  function vertex([x, z]: Pair, y: number) {
    const key = [x.toFixed(5), y, z.toFixed(5)].join(",");
    const existing = vertices.get(key);
    if (existing !== undefined) return existing;
    const index = surface.outer.push({ x, y, z }) - 1;
    vertices.set(key, index);
    return index;
  }
  const p = vertex(a, bottom),
    q = vertex(b, bottom);
  const r = vertex(a, top),
    s = vertex(b, top);
  surface.triangles.push(p, r, q, q, r, s);
  faces.set(fields.name, face);
}

type VerticalGroup = {
  fields: SurfaceFields;
  direction: Pair;
  across: number;
  pieces: Polygon[];
  /** False for short returns, such as a step between two thicknesses. */
  main: boolean;
};

function addVerticalBand(
  groups: Map<string, VerticalGroup>,
  curves: Map<string, CurvedFace>,
  band: Band,
  level: Level,
) {
  const levelId = level.id;
  if (!band.pieces.length) return;
  const edges = band.pieces.flatMap(edgesOf);
  const outline = union(band.pieces.map(({ polygon }) => polygon));
  for (const polygon of outline) {
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const [a, b] = [ring[i - 1]!, ring[i]!];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length < EPSILON) continue;

        // The union may combine collinear edges of different walls. Recover
        // their original spans so every visible triangle picks its own wall.
        const dx = (b[0] - a[0]) / length;
        const dy = (b[1] - a[1]) / length;
        const along = ([x, y]: Pair) => dx * (x - a[0]) + dy * (y - a[1]);
        const distance = ([x, y]: Pair) => dx * (y - a[1]) - dy * (x - a[0]);
        const spans = edges.flatMap((edge) => {
          if (
            Math.abs(distance(edge.a)) > EPSILON ||
            Math.abs(distance(edge.b)) > EPSILON
          )
            return [];
          const start = Math.max(0, along(edge.a));
          const end = Math.min(length, along(edge.b));
          return end - start > EPSILON ? [{ edge, start, end }] : [];
        });
        const breaks = [
          ...new Set(spans.flatMap(({ start, end }) => [start, end])),
        ].sort((s, t) => s - t);
        for (let j = 1; j < breaks.length; j++) {
          const start = breaks[j - 1]!;
          const end = breaks[j]!;
          if (end - start < EPSILON) continue;
          const middle = (start + end) / 2;
          const span = spans.find(
            (entry) => entry.start <= middle && middle <= entry.end,
          );
          if (!span) continue;
          const { frame, a: sourceA, b: sourceB } = span.edge;
          if (span.edge.curveSide) {
            addCurvedSpan(
              curves,
              wallFields(levelId, frame, span.edge.curveSide),
              start < EPSILON ? a : [a[0] + start * dx, a[1] + start * dy],
              length - end < EPSILON ? b : [a[0] + end * dx, a[1] + end * dy],
              level.elevationMm + band.bottom,
              level.elevationMm + band.top,
            );
            continue;
          }
          const parallel = dx * frame.direction[0] + dy * frame.direction[1];
          const side = frame.arc
            ? "end"
            : parallel > 1 - EPSILON
              ? "B"
              : parallel < -1 + EPSILON
                ? "A"
                : "end";
          const crossStation = station(frame, sourceA);
          const height = (band.bottom + band.top) / 2;
          const cut =
            side === "end" &&
            Math.abs(crossStation - station(frame, sourceB)) < EPSILON
              ? frame.cuts.find(
                  (entry) =>
                    height > entry.bottom &&
                    height < entry.top &&
                    (Math.abs(crossStation - entry.start) < EPSILON ||
                      Math.abs(crossStation - entry.end) < EPSILON),
                )
              : undefined;
          // A return lying on one half of the wall belongs to that face, so it
          // takes the same finish. Only full-width tips stay an "end".
          const reach = [start, end].map((t) =>
            offset(frame, [a[0] + t * dx, a[1] + t * dy]),
          );
          const face =
            side !== "end" || cut || frame.arc
              ? side
              : Math.min(...reach) > -EPSILON
                ? "A"
                : Math.max(...reach) < EPSILON
                  ? "B"
                  : side;
          const fields = wallFields(levelId, frame, face, cut);
          const direction: Pair =
            side === "B"
              ? frame.direction
              : side === "A"
                ? [-frame.direction[0], -frame.direction[1]]
                : [dx, dy];
          const [tx, ty] = direction;
          const across = -ty * sourceA[0] + tx * sourceA[1];
          const key = JSON.stringify([
            fields.name,
            tx.toFixed(8),
            ty.toFixed(8),
            across.toFixed(6),
          ]);
          const group = groups.get(key) ?? {
            fields,
            direction,
            across,
            pieces: [],
            main: face === side,
          };
          const from = tx * (a[0] + start * dx) + ty * (a[1] + start * dy);
          const to = tx * (a[0] + end * dx) + ty * (a[1] + end * dy);
          group.pieces.push([
            [
              [from, band.bottom],
              [to, band.bottom],
              [to, band.top],
              [from, band.top],
              [from, band.bottom],
            ],
          ]);
          groups.set(key, group);
        }
      }
    }
  }
}

function overlaps(a: Footprint, b: Footprint): boolean {
  return (
    a.bounds[0] < b.bounds[2] - EPSILON &&
    a.bounds[2] > b.bounds[0] + EPSILON &&
    a.bounds[1] < b.bounds[3] - EPSILON &&
    a.bounds[3] > b.bounds[1] + EPSILON
  );
}

function addCaps(
  surfaces: WallSurface[],
  level: Level,
  band: Band,
  neighbor: Band | undefined,
  up: boolean,
) {
  const height = up ? band.top : band.bottom;
  const unchanged = new Set(neighbor?.pieces.map(({ key }) => key));
  for (const [index, piece] of band.pieces.entries()) {
    if (unchanged.has(piece.key)) continue;
    const covering = (neighbor?.pieces ?? []).filter((other) =>
      overlaps(piece, other),
    );
    // Earlier pieces own a shared horizontal face. Adjacent bands own none of
    // their overlapping area, so internal faces are never sent to Babylon.
    const earlier = band.pieces
      .slice(0, index)
      .filter((other) => overlaps(piece, other));
    const polygons = difference(
      piece.polygon,
      covering.concat(earlier).map(({ polygon }) => polygon),
    );
    for (const polygon of polygons) {
      const stations = polygon[0]!.map((point) => station(piece.frame, point));
      const cut = piece.frame.cuts.find(
        (entry) =>
          Math.abs(height - (up ? entry.bottom : entry.top)) < EPSILON &&
          stations.every(
            (s) => entry.start - EPSILON <= s && s <= entry.end + EPSILON,
          ),
      );
      const surface = clippedSurface(
        wallFields(level.id, piece.frame, up ? "top" : "end", cut),
        polygon,
        ([x, z]) => ({ x, y: level.elevationMm + height, z }),
        { x: 0, y: up ? 1 : -1, z: 0 },
      );
      if (surface) surfaces.push(surface);
    }
  }
}

/** Imported plans can have separate nodes at one point. They form one corner. */
function cornerIds(level: Level) {
  const found: Level["nodes"] = [];
  return new Map(
    level.nodes.map((node) => {
      const same = found.find(
        (other) =>
          Math.abs(other.x - node.x) < 1e-3 && Math.abs(other.y - node.y) < 1e-3,
      );
      if (!same) found.push(node);
      return [node.id, (same ?? node).id];
    }),
  );
}

export function wallGeometry(level: Level) {
  const corners = cornerIds(level);
  const frames = curvedFrames(level, framesFor(level));
  const heights = [
    ...new Set([
      0,
      ...frames.flatMap(({ height, cuts }) => [
        height,
        ...cuts.flatMap(({ bottom, top }) => [bottom, top]),
      ]),
    ]),
  ].sort((a, b) => a - b);
  const bands = heights
    .slice(1)
    .map((top, index) => bandAt(frames, corners, heights[index]!, top));
  const surfaces: WallSurface[] = [];
  const groups = new Map<string, VerticalGroup>();
  const curves = new Map<string, CurvedFace>();
  for (const [index, band] of bands.entries()) {
    addVerticalBand(groups, curves, band, level);
    addCaps(surfaces, level, band, bands[index - 1], false);
    addCaps(surfaces, level, band, bands[index + 1], true);
  }

  const masks = new Map<string, Polygon[]>();
  for (const frame of frames)
    for (const opening of frame.niches) {
      const side = opening.niche!.side;
      const name = wallFields(level.id, frame, side).name;
      const { holes, interior } = nicheGeometry(level, frame, opening);
      const list = masks.get(name) ?? [];
      list.push(...holes);
      masks.set(name, list);
      surfaces.push(...interior);
    }
  for (const { surface } of curves.values()) surfaces.push(surface);
  for (const {
    fields,
    direction: [dx, dy],
    across,
    pieces,
    main,
  } of [...groups.values()].sort((a, b) => Number(b.main) - Number(a.main))) {
    const cutouts = main ? (masks.get(fields.name) ?? []) : [];
    for (const polygon of union(pieces).flatMap((p) =>
      difference(p, cutouts),
    )) {
      const surface = clippedSurface(
        fields,
        polygon,
        ([along, height]) => ({
          x: dx * along - dy * across,
          y: level.elevationMm + height,
          z: dy * along + dx * across,
        }),
        { x: dy, y: 0, z: -dx },
      );
      if (surface) surfaces.push(surface);
    }
  }
  for (const frame of frames)
    for (const cut of frame.cuts)
      surfaces.push(...archSurfaces(level, frame, cut));
  const openings = frames.flatMap((frame) =>
    frame.cuts.flatMap((cut) =>
      openingMeshes(
        level,
        cut,
        frame.direction,
        frame.wall.thicknessMm,
        (along, across) => at(frame, along, across),
      ),
    ),
  );
  return { surfaces, openings };
}
