import type { Level, Point, Wall, WallNode } from "../contracts/floorplan.js";
import {
  DEFAULT_SNAP_TOLERANCE_MM,
  type GeometryOptions,
  type WallFootprint,
} from "../contracts/geometry.js";
import {
  EPSILON,
  along,
  bounds,
  compareId,
  comparePoint,
  cross,
  distance,
  dot,
  left,
  lineParameters,
  subtract,
  unit,
} from "./math.js";

export interface WallGraphSegment {
  a: Point;
  b: Point;
  wallIds: readonly string[];
  thicknessMm: number;
}

interface SourceSegment extends WallGraphSegment {
  wall: Wall;
  a: WallNode;
  b: WallNode;
}

export function readWallSegments(level: Level): SourceSegment[] {
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  return [...level.walls]
    .sort((a, b) => compareId(a.id, b.id))
    .flatMap((wall) => {
      const a = nodes.get(wall.startNodeId);
      const b = nodes.get(wall.endNodeId);
      return a && b
        ? [{ a, b, wall, wallIds: [wall.id], thicknessMm: wall.thicknessMm }]
        : [];
    });
}

export function snapTolerance(options?: GeometryOptions): number {
  return Math.max(0, options?.snapToleranceMm ?? DEFAULT_SNAP_TOLERANCE_MM);
}

function canonicalSegment(
  segment: WallGraphSegment,
  a: Point,
  b: Point,
): WallGraphSegment {
  return comparePoint(a, b) <= 0
    ? { ...segment, a, b }
    : { ...segment, a: b, b: a };
}

const pointKey = ({ x, y }: Point): string => x + "," + y;

/** Earlier representatives win ties. Every move stays within the requested tolerance. */
function snapPoints(
  points: readonly Point[],
  tolerance: number,
): Map<Point, Point> {
  const cells = new Map<string, Point[]>();
  const cellSize = Math.max(tolerance, EPSILON);
  const result = new Map<Point, Point>();
  for (const point of [...new Set(points)].sort(comparePoint)) {
    const x = Math.floor(point.x / cellSize);
    const y = Math.floor(point.y / cellSize);
    let closest: Point | undefined;
    let best = tolerance;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const candidate of cells.get(x + dx + "," + (y + dy)) ?? []) {
          const separation = distance(point, candidate);
          if (
            separation < best ||
            (separation === best &&
              (!closest || comparePoint(candidate, closest) < 0))
          ) {
            closest = candidate;
            best = separation;
          }
        }
      }
    }
    if (!closest) {
      closest = { x: point.x, y: point.y };
      const key = x + "," + y;
      const cell = cells.get(key);
      if (cell) cell.push(closest);
      else cells.set(key, [closest]);
    }
    result.set(point, closest);
  }
  return result;
}

export function snapWallEndpoints(
  segments: readonly WallGraphSegment[],
  options?: GeometryOptions,
): WallGraphSegment[] {
  const points = snapPoints(
    segments.flatMap(({ a, b }) => [a, b]),
    snapTolerance(options),
  );
  return segments.map((segment) =>
    canonicalSegment(segment, points.get(segment.a)!, points.get(segment.b)!),
  );
}

function compareSegments(a: WallGraphSegment, b: WallGraphSegment): number {
  return (
    comparePoint(a.a, b.a) ||
    comparePoint(a.b, b.b) ||
    a.thicknessMm - b.thicknessMm ||
    compareId(a.wallIds.join("\0"), b.wallIds.join("\0"))
  );
}

export function* nearbyWallPairs<T extends WallGraphSegment>(
  segments: readonly T[],
  margin: number,
): Generator<[T, T]> {
  const sorted = segments
    .map((segment) => ({ segment, ...bounds([segment.a, segment.b]) }))
    .sort((a, b) => a.minX - b.minX || compareSegments(a.segment, b.segment));
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!;
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j]!;
      if (b.minX > a.maxX + margin) break;
      if (b.minY <= a.maxY + margin && a.minY <= b.maxY + margin)
        yield [a.segment, b.segment];
    }
  }
}

function interiorProjection(
  point: Point,
  segment: WallGraphSegment,
  tolerance: number,
): Point | undefined {
  const direction = unit(segment.a, segment.b);
  const delta = subtract(point, segment.a);
  const t = dot(delta, direction);
  if (
    Math.abs(cross(direction, delta)) > tolerance ||
    t <= EPSILON ||
    t >= distance(segment.a, segment.b) - EPSILON
  )
    return undefined;
  return along(segment.a, direction, t);
}

/** Extend free ends meeting a perpendicular wall face for room walks only.
 * Keep the authored nodes and opening offsets untouched. */
export function roomWallSegments(level: Level, options?: GeometryOptions) {
  const walls = readWallSegments(level);
  const tolerance = snapTolerance(options);
  const degree = new Map<Point, number>();
  let margin = tolerance;
  for (const wall of walls) {
    margin = Math.max(margin, wall.thicknessMm / 2 + tolerance);
    for (const p of [wall.a, wall.b]) degree.set(p, (degree.get(p) ?? 0) + 1);
  }
  const contacts = new Map<Point, Point | null>();
  function consider(wall: SourceSegment, target: SourceSegment) {
    const u = unit(wall.a, wall.b);
    const v = unit(target.a, target.b);
    if (Math.abs(dot(u, v)) > 0.05) return;
    const hit = lineParameters(wall.a, u, target.a, v);
    if (!hit || hit.s < 0 || hit.s > distance(target.a, target.b)) return;
    const length = distance(wall.a, wall.b);
    const end = hit.t < 0 ? wall.a : wall.b;
    const gap = hit.t < 0 ? -hit.t : hit.t - length;
    if (
      degree.get(end) !== 1 ||
      gap <= tolerance ||
      Math.abs(gap - target.thicknessMm / 2) > tolerance
    )
      return;
    const projection = along(target.a, v, hit.s);
    const joint = [target.a, target.b].find(
      (p) =>
        degree.get(p)! > 1 && distance(p, projection) <= wall.thicknessMm / 2,
    );
    contacts.set(end, contacts.has(end) ? null : (joint ?? projection));
  }
  for (const [a, b] of nearbyWallPairs(walls, margin)) {
    consider(a, b);
    consider(b, a);
  }
  return walls.map((w) => ({
    ...w,
    a: contacts.get(w.a) ?? w.a,
    b: contacts.get(w.b) ?? w.b,
  }));
}

function prepareWallJunctions(
  input: readonly WallGraphSegment[],
  options?: GeometryOptions,
) {
  const tolerance = snapTolerance(options);
  const snapped = snapPoints(
    input.flatMap(({ a, b }) => [a, b]),
    tolerance,
  );
  const segments = input
    .map((segment) =>
      canonicalSegment(
        segment,
        snapped.get(segment.a)!,
        snapped.get(segment.b)!,
      ),
    )
    .filter(({ a, b }) => distance(a, b) > EPSILON)
    .sort(compareSegments);
  const ends = new Map<
    Point,
    { point: Point; target: WallGraphSegment; distance: number }
  >();

  function consider(point: Point, target: WallGraphSegment) {
    if (point === target.a || point === target.b) return;
    const projection = interiorProjection(point, target, tolerance + EPSILON);
    if (!projection) return;
    const separation = distance(point, projection);
    const current = ends.get(point);
    if (!current || separation < current.distance)
      ends.set(point, { point: projection, target, distance: separation });
  }

  for (const [a, b] of nearbyWallPairs(segments, tolerance)) {
    consider(a.a, b);
    consider(a.b, b);
    consider(b.a, a);
    consider(b.b, a);
  }

  return { segments, snapped, ends };
}

/** Use the same snapped stations as room detection without splitting directed walls or moving openings along them. */
export function alignWallEndpoints(
  level: Level,
  options?: GeometryOptions,
): Level {
  const { snapped, ends } = prepareWallJunctions(
    readWallSegments(level),
    options,
  );
  const nodes = level.nodes.map((node) => {
    const snap = snapped.get(node);
    const point = snap && (ends.get(snap)?.point ?? snap);
    return point && distance(point, node) > EPSILON
      ? { ...node, ...point }
      : node;
  });
  return { ...level, nodes };
}

/** Connect near T endpoints and node exact crossings. Original wall IDs survive subdivision. */
export function splitWallJunctions(
  input: readonly WallGraphSegment[],
  options?: GeometryOptions,
): WallGraphSegment[] {
  const { segments, ends } = prepareWallJunctions(input, options);

  const noded = new Map(
    segments.map((segment) => [
      segment,
      canonicalSegment(
        segment,
        ends.get(segment.a)?.point ?? segment.a,
        ends.get(segment.b)?.point ?? segment.b,
      ),
    ]),
  );
  const cuts = new Map(
    [...noded.values()].map((segment) => [segment, [segment.a, segment.b]]),
  );
  for (const { point, target } of ends.values())
    cuts.get(noded.get(target)!)!.push(point);

  for (const [a, b] of nearbyWallPairs([...noded.values()], EPSILON)) {
    if (distance(a.a, a.b) <= EPSILON || distance(b.a, b.b) <= EPSILON)
      continue;
    const u = unit(a.a, a.b);
    const parameters = lineParameters(a.a, u, b.a, unit(b.a, b.b));
    if (!parameters) continue;
    const { t, s } = parameters;
    if (
      t < -EPSILON ||
      s < -EPSILON ||
      t > distance(a.a, a.b) + EPSILON ||
      s > distance(b.a, b.b) + EPSILON
    )
      continue;
    const point = along(a.a, u, t);
    cuts.get(a)!.push(point);
    cuts.get(b)!.push(point);
  }

  const vertices = snapPoints([...cuts.values()].flat(), EPSILON);
  const unique = new Map<string, WallGraphSegment>();
  for (const [segment, points] of cuts) {
    const ordered = [
      ...new Set(points.map((point) => vertices.get(point)!)),
    ].sort(comparePoint);
    // A nearly vertical series of cuts must be ordered by distance along its wall.
    const direction = subtract(segment.b, segment.a);
    ordered.sort((a, b) => dot(subtract(a, b), direction));
    for (let i = 1; i < ordered.length; i++) {
      const a = ordered[i - 1]!;
      const b = ordered[i]!;
      const piece = canonicalSegment(segment, a, b);
      const key = pointKey(piece.a) + "|" + pointKey(piece.b);
      const previous = unique.get(key);
      unique.set(
        key,
        previous
          ? {
              ...piece,
              thicknessMm: Math.max(previous.thicknessMm, segment.thicknessMm),
              wallIds: [
                ...new Set([...previous.wallIds, ...segment.wallIds]),
              ].sort(compareId),
            }
          : piece,
      );
    }
  }
  return [...unique.values()].sort(compareSegments);
}

/** Merge straight, equal-thickness runs through degree-two vertices. */
export function mergeCollinearWalls(
  input: readonly WallGraphSegment[],
): WallGraphSegment[] {
  const segments = input.filter(({ a, b }) => distance(a, b) > EPSILON);
  const adjacency = new Map<string, WallGraphSegment[]>();
  for (const segment of segments) {
    for (const point of [segment.a, segment.b]) {
      const key = pointKey(point);
      const neighbors = adjacency.get(key);
      if (neighbors) neighbors.push(segment);
      else adjacency.set(key, [segment]);
    }
  }

  const seen = new Set<WallGraphSegment>();
  return segments
    .flatMap((segment) => {
      if (seen.has(segment)) return [];
      const wallIds = new Set(segment.wallIds);
      seen.add(segment);
      const extend = (from: Point, toward: Point) => {
        let end = from;
        const direction = unit(toward, from);
        while (true) {
          const neighbors = adjacency.get(pointKey(end))!;
          const next = neighbors.find((candidate) => !seen.has(candidate));
          if (
            neighbors.length !== 2 ||
            !next ||
            next.thicknessMm !== segment.thicknessMm
          )
            return end;
          const opposite = pointKey(end) === pointKey(next.a) ? next.b : next.a;
          const heading = unit(end, opposite);
          if (
            Math.abs(cross(direction, heading)) > EPSILON ||
            dot(direction, heading) <= 0
          )
            return end;
          seen.add(next);
          for (const id of next.wallIds) wallIds.add(id);
          end = opposite;
        }
      };
      const a = extend(segment.a, segment.b);
      const b = extend(segment.b, segment.a);
      return [
        canonicalSegment(
          {
            a,
            b,
            thicknessMm: segment.thicknessMm,
            wallIds: [...wallIds].sort(compareId),
          },
          a,
          b,
        ),
      ];
    })
    .sort(compareSegments);
}

/** Butt-ended CCW plan footprints. Junction unions and opening cuts belong to the scene builder. */
export function buildWallFootprints(
  level: Level,
  options?: GeometryOptions,
): WallFootprint[] {
  const aligned = readWallSegments(alignWallEndpoints(level, options));
  return aligned.flatMap((segment) => {
    const { a, b, thicknessMm } = canonicalSegment(
      segment,
      segment.a,
      segment.b,
    );
    if (distance(a, b) <= EPSILON) return [];
    const normal = left(unit(a, b));
    const half = thicknessMm / 2;
    return [
      {
        wallId: segment.wall.id,
        outer: [
          along(a, normal, -half),
          along(b, normal, -half),
          along(b, normal, half),
          along(a, normal, half),
        ],
      },
    ];
  });
}
