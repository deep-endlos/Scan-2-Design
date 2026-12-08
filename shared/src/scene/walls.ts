import type { Level, Opening, Point, Wall } from "../contracts/floorplan.js";
import type { SceneSurface, WallSide } from "../contracts/scene.js";
import { difference, union, type Pair, type Polygon } from "./clipping.js";
import { openingMeshes, type ApertureCut } from "./openings.js";
import { clippedSurface, type SurfaceFields } from "./surfaces.js";

const EPSILON = 1e-5;

interface WallFrame {
  wall: Wall;
  origin: Point;
  direction: Pair;
  halfWidth: number;
  length: number;
  height: number;
  cuts: ApertureCut[];
}

interface Footprint {
  frame: WallFrame;
  polygon: Polygon;
  key: string;
  bounds: [minX: number, minY: number, maxX: number, maxY: number];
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

      const cuts = (openings.get(wall.id) ?? [])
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
          halfWidth: wall.thicknessMm / 2,
          length,
          height,
          cuts,
        },
      ];
    });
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

// At each height band, openings split wall strips along their centreline. At a
// shared endpoint the convex hull of the remaining wall cross-sections provides
// a bounded bevel. The union of strips and bevels has one exterior at L/T/X
// joins, including when adjoining walls have different heights or thicknesses.
function bandAt(frames: WallFrame[], bottom: number, top: number): Band {
  const pieces: Footprint[] = [];
  const endpoints = new Map<string, { owner: WallFrame; points: Pair[] }>();
  const sample = (bottom + top) / 2;
  for (const frame of frames) {
    if (sample >= frame.height) continue;
    const cuts = frame.cuts
      .filter((cut) => sample > cut.bottom && sample < cut.top)
      .sort((a, b) => a.start - b.start);
    let cursor = 0;
    const half = frame.halfWidth;

    function addEndpoint(id: string, along: number) {
      const joint = endpoints.get(id) ?? { owner: frame, points: [] };
      joint.points.push(at(frame, along, -half), at(frame, along, half));
      endpoints.set(id, joint);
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
      if (start === 0) addEndpoint(frame.wall.startNodeId, 0);
      if (end === frame.length) addEndpoint(frame.wall.endNodeId, end);
    }

    for (const cut of cuts) {
      addStrip(cursor, cut.start);
      cursor = Math.max(cursor, cut.end);
    }
    addStrip(cursor, frame.length);
  }
  for (const { owner, points } of endpoints.values()) {
    if (points.length < 4) continue;
    const bevel = hull(points);
    if (bevel.length >= 3) pieces.push(footprint(owner, bevel));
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
}

function edgesOf({ polygon, frame }: Footprint): Edge[] {
  const ring = polygon[0]!;
  return ring.slice(0, -1).map((a, i) => ({ a, b: ring[i + 1]!, frame }));
}

type VerticalGroup = {
  fields: SurfaceFields;
  direction: Pair;
  across: number;
  pieces: Polygon[];
};

function addVerticalBand(
  groups: Map<string, VerticalGroup>,
  band: Band,
  levelId: string,
) {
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
          const parallel = dx * frame.direction[0] + dy * frame.direction[1];
          const side =
            parallel > 1 - EPSILON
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
          const fields = wallFields(levelId, frame, side, cut);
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

export function wallGeometry(level: Level) {
  const frames = framesFor(level);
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
    .map((top, index) => bandAt(frames, heights[index]!, top));
  const surfaces: WallSurface[] = [];
  const groups = new Map<string, VerticalGroup>();
  for (const [index, band] of bands.entries()) {
    addVerticalBand(groups, band, level.id);
    addCaps(surfaces, level, band, bands[index - 1], false);
    addCaps(surfaces, level, band, bands[index + 1], true);
  }

  for (const {
    fields,
    direction: [dx, dy],
    across,
    pieces,
  } of groups.values()) {
    for (const polygon of union(pieces)) {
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
