import { nichePlacementError } from "./niches.js";
import type {
  FloorplanDocument,
  Level,
  Opening,
  Point,
  Room,
} from "../contracts/floorplan.js";
import type { ValidateFloorplanOptions } from "../contracts/geometry.js";
import type {
  IssueCode,
  ValidationIssue,
  ValidationReport,
} from "../contracts/validation.js";
import {
  EPSILON,
  along,
  bounds,
  compareId,
  cross,
  distance,
  dot,
  lineParameters,
  subtract,
  unit,
} from "./math.js";
import { analyzeRooms } from "./rooms.js";
import { floorHost } from "./studio.js";
import {
  alignWallEndpoints,
  nearbyWallPairs,
  readWallSegments,
  snapTolerance,
  type WallGraphSegment,
} from "./wall-graph.js";

export const VALIDATION_DEFAULTS = {
  gapToleranceMm: 600,
  collinearToleranceMm: 1,
  minWallThicknessMm: 50,
  maxWallThicknessMm: 600,
  minRoomAreaSqMm: 1_000_000,
  minRoomSideMm: 600,
  maxOpeningWidthMm: 4000,
  minPlanSpanMm: 2000,
  maxPlanSpanMm: 200_000,
} as const;

export type ValidationTolerances = {
  [K in keyof typeof VALIDATION_DEFAULTS]: number;
};
export interface ValidationOptions extends ValidateFloorplanOptions {
  tolerances?: Partial<ValidationTolerances>;
}

type IssueRef = NonNullable<ValidationIssue["ref"]>;

function issue(
  code: IssueCode,
  severity: ValidationIssue["severity"],
  message: string,
  ref?: IssueRef,
  point?: Point,
): ValidationIssue {
  return {
    code,
    severity,
    message,
    ...(ref && { ref }),
    ...(point && { point: { x: point.x, y: point.y } }),
  };
}
const ref = (type: IssueRef["type"], id: string): IssueRef => ({ type, id });

function ceilingIssues(level: Level): ValidationIssue[] {
  return level.ceilingHeightMm === null
    ? [
        issue(
          "NO_CEILING_HEIGHT",
          "error",
          level.name + " needs a ceiling height.",
        ),
      ]
    : [];
}

function zeroLengthIssues(
  walls: ReturnType<typeof readWallSegments>,
): ValidationIssue[] {
  return walls.flatMap(({ a, b, wall }) =>
    distance(a, b) <= EPSILON
      ? [
          issue(
            "ZERO_LENGTH_WALL",
            "error",
            "Wall endpoints coincide.",
            ref("wall", wall.id),
            a,
          ),
        ]
      : [],
  );
}

function collinearOverlapIssues(
  walls: ReturnType<typeof readWallSegments>,
  tolerance: number,
  minimum: number,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const segments = walls.filter(({ a, b }) => distance(a, b) > EPSILON);
  for (const [a, b] of nearbyWallPairs(segments, tolerance)) {
    const direction = unit(a.a, a.b);
    const start = subtract(b.a, a.a);
    const end = subtract(b.b, a.a);
    if (
      Math.abs(cross(direction, start)) > tolerance ||
      Math.abs(cross(direction, end)) > tolerance ||
      Math.abs(cross(unit(b.a, b.b), subtract(a.a, b.a))) > tolerance ||
      Math.abs(cross(unit(b.a, b.b), subtract(a.b, b.a))) > tolerance
    )
      continue;
    const first = dot(direction, start);
    const last = dot(direction, end);
    const lower = Math.max(0, Math.min(first, last));
    const upper = Math.min(distance(a.a, a.b), Math.max(first, last));
    if (upper - lower > minimum + EPSILON)
      issues.push(
        issue(
          "OVERLAPPING_WALLS",
          "error",
          "Wall overlaps " + a.wall.id + ".",
          ref("wall", b.wall.id),
          along(a.a, direction, (lower + upper) / 2),
        ),
      );
  }
  return issues;
}

function thicknessIssues(
  level: Level,
  config: ValidationTolerances,
): ValidationIssue[] {
  return level.walls.flatMap(({ id, thicknessMm }) => {
    if (thicknessMm < config.minWallThicknessMm)
      return [
        issue(
          "WALL_TOO_THIN",
          "warning",
          "Wall thickness is below " + config.minWallThicknessMm + " mm.",
          ref("wall", id),
        ),
      ];
    if (thicknessMm > config.maxWallThicknessMm)
      return [
        issue(
          "WALL_TOO_THICK",
          "warning",
          "Wall thickness is above " + config.maxWallThicknessMm + " mm.",
          ref("wall", id),
        ),
      ];
    return [];
  });
}

function danglingEndpoints(segments: readonly WallGraphSegment[]) {
  const endpoints = new Map<
    Point,
    { point: Point; other: Point; wallId: string } | null
  >();
  for (const { a, b, wallIds } of segments) {
    endpoints.set(
      a,
      endpoints.has(a) ? null : { point: a, other: b, wallId: wallIds[0]! },
    );
    endpoints.set(
      b,
      endpoints.has(b) ? null : { point: b, other: a, wallId: wallIds[0]! },
    );
  }
  return [...endpoints.values()].filter((end) => end !== null);
}

function danglingWallIssues(
  endpoints: ReturnType<typeof danglingEndpoints>,
): ValidationIssue[] {
  return endpoints.map(({ point, wallId }) =>
    issue(
      "DANGLING_WALL",
      "warning",
      "Wall endpoint is unconnected.",
      ref("wall", wallId),
      point,
    ),
  );
}

function openRoomIssues(
  endpoints: ReturnType<typeof danglingEndpoints>,
  rooms: readonly Room[],
  pinched: readonly Point[],
  gapTolerance: number,
  segments: readonly WallGraphSegment[],
): ValidationIssue[] {
  const pairs: { a: number; b: number; span: number }[] = [];
  for (let a = 0; a < endpoints.length; a++) {
    for (let b = a + 1; b < endpoints.length; b++) {
      const first = endpoints[a]!;
      const second = endpoints[b]!;
      const span = distance(first.point, second.point);
      if (
        first.wallId === second.wallId ||
        span <= EPSILON ||
        span > gapTolerance
      )
        continue;
      const towardGap = unit(first.point, second.point);
      if (
        dot(unit(first.other, first.point), towardGap) >= 0.5 &&
        dot(unit(second.point, second.other), towardGap) >= 0.5
      )
        pairs.push({ a, b, span });
    }
  }
  const paired = new Set<number>();
  const gaps = pairs
    .sort((a, b) => a.span - b.span)
    .flatMap(({ a, b }) => {
      if (paired.has(a) || paired.has(b)) return [];
      paired.add(a);
      paired.add(b);
      const first = endpoints[a]!;
      const second = endpoints[b]!;
      const midpoint = along(
        first.point,
        subtract(second.point, first.point),
        0.5,
      );
      return [
        issue(
          "OPEN_ROOM_LOOP",
          "error",
          "Unconnected wall ends leave a gap in the layout.",
          ref("wall", first.wallId),
          midpoint,
        ),
      ];
    });
  const issues = [
    ...gaps,
    ...openJunctionIssues(
      endpoints.filter((_, index) => !paired.has(index)),
      segments,
      gapTolerance,
    ),
    ...incompleteOutlineIssues(endpoints, segments, gapTolerance),
    ...pinched.map((point) =>
      issue(
        "OPEN_ROOM_LOOP",
        "error",
        "Wall thickness leaves no usable interior in this enclosure.",
        undefined,
        point,
      ),
    ),
  ];
  if (rooms.length === 0 && issues.length === 0) {
    const first = endpoints[0];
    issues.push(
      issue(
        "OPEN_ROOM_LOOP",
        "error",
        "The layout needs an enclosed room.",
        first && ref("wall", first.wallId),
        first?.point,
      ),
    );
  }
  return issues;
}

function incompleteOutlineIssues(
  endpoints: ReturnType<typeof danglingEndpoints>,
  segments: readonly WallGraphSegment[],
  gapTolerance: number,
): ValidationIssue[] {
  const neighbors = new Map<Point, Point[]>();
  for (const { a, b } of segments) {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const adjacent = neighbors.get(from);
      if (adjacent) adjacent.push(to);
      else neighbors.set(from, [to]);
    }
  }
  const visited = new Set<Point>();
  return endpoints.flatMap(({ point, other, wallId }) => {
    if (visited.has(point)) return [];
    let previous = point;
    let last = other;
    let turns = 0;
    let doubledArea = 0;
    let turnDirection = 0;
    while (neighbors.get(last)?.length === 2) {
      const next = neighbors.get(last)?.find((node) => node !== previous);
      if (!next) return [];
      const bend = cross(unit(previous, last), unit(last, next));
      if (Math.abs(bend) >= 0.25) {
        if (turnDirection && Math.sign(bend) !== turnDirection) return [];
        turnDirection = Math.sign(bend);
        turns++;
      }
      doubledArea += cross(subtract(last, point), subtract(next, point));
      previous = last;
      last = next;
    }
    visited.add(last);

    // A free wall or a branch off an enclosure can remain open. An unbranched
    // run with two inward corners and room-scale area already outlines space.
    if (
      neighbors.get(last)?.length !== 1 ||
      turns < 2 ||
      distance(point, last) <= gapTolerance ||
      Math.abs(doubledArea) < 2 * VALIDATION_DEFAULTS.minRoomAreaSqMm ||
      dot(unit(other, point), unit(point, last)) < -EPSILON ||
      dot(unit(previous, last), unit(last, point)) < -EPSILON
    )
      return [];

    return [
      issue(
        "OPEN_ROOM_LOOP",
        "error",
        "An incomplete wall outline is missing a closing side.",
        ref("wall", wallId),
        along(point, subtract(last, point), 0.5),
      ),
    ];
  });
}

function openJunctionIssues(
  endpoints: ReturnType<typeof danglingEndpoints>,
  segments: readonly WallGraphSegment[],
  gapTolerance: number,
): ValidationIssue[] {
  if (!endpoints.length) return [];
  const adjacency = new Map<Point, Point[]>();
  for (const { a, b } of segments) {
    const from = adjacency.get(a);
    const to = adjacency.get(b);
    if (from) from.push(b);
    else adjacency.set(a, [b]);
    if (to) to.push(a);
    else adjacency.set(b, [a]);
  }
  const components = new Map<Point, Point>();
  for (const root of adjacency.keys()) {
    if (components.has(root)) continue;
    const queue = [root];
    components.set(root, root);
    for (const current of queue) {
      for (const next of adjacency.get(current)!) {
        if (components.has(next)) continue;
        components.set(next, root);
        queue.push(next);
      }
    }
  }
  return endpoints.flatMap(({ point, other, wallId }) => {
    const heading = unit(other, point);
    let nearest = Infinity;
    for (const { a, b } of segments) {
      if (
        components.get(a) !== components.get(point) ||
        a === point ||
        b === point
      )
        continue;
      const hit = lineParameters(point, heading, a, unit(a, b));
      if (
        hit &&
        hit.t > EPSILON &&
        hit.t <= gapTolerance &&
        hit.s > EPSILON &&
        hit.s < distance(a, b) - EPSILON
      )
        nearest = Math.min(nearest, hit.t);
    }
    // Extending to another component would only attach a spur and cannot close a loop.
    return nearest < Infinity
      ? [
          issue(
            "OPEN_ROOM_LOOP",
            "error",
            "A wall stops short of a junction that would close a room.",
            ref("wall", wallId),
            along(point, heading, nearest / 2),
          ),
        ]
      : [];
  });
}

function roomSizeIssues(
  rooms: readonly Room[],
  config: ValidationTolerances,
): ValidationIssue[] {
  return rooms.flatMap(({ id, areaSqMm, polygon }) => {
    const shortSide = polygon.some(
      (a, index) =>
        distance(a, polygon[(index + 1) % polygon.length]!) <
        config.minRoomSideMm,
    );
    return areaSqMm < config.minRoomAreaSqMm || shortSide
      ? [
          issue(
            "ROOM_TOO_SMALL",
            "warning",
            "Room area or side length is below the recommended minimum.",
            ref("room", id),
          ),
        ]
      : [];
  });
}

function openingBoundsIssues(
  openings: readonly Opening[],
  walls: ReadonlyMap<string, ReturnType<typeof readWallSegments>[number]>,
): ValidationIssue[] {
  return openings.flatMap((opening) => {
    const wall = walls.get(opening.wallId);
    if (
      wall &&
      opening.offsetMm >= -EPSILON &&
      opening.offsetMm + opening.widthMm <= distance(wall.a, wall.b) + EPSILON
    )
      return [];
    return [
      issue(
        "OPENING_OUT_OF_WALL",
        "error",
        "Opening extends beyond its wall.",
        ref("opening", opening.id),
      ),
    ];
  });
}

function openingOverlapIssues(openings: readonly Opening[]): ValidationIssue[] {
  const ordered = [...openings].sort(
    (a, b) =>
      compareId(a.wallId, b.wallId) ||
      a.offsetMm - b.offsetMm ||
      compareId(a.id, b.id),
  );
  let furthest: Opening | undefined;
  const issues: ValidationIssue[] = [];
  for (const opening of ordered) {
    if (furthest?.wallId !== opening.wallId) {
      furthest = opening;
      continue;
    }
    const end = furthest.offsetMm + furthest.widthMm;
    if (opening.offsetMm < end - EPSILON)
      issues.push(
        issue(
          "OPENINGS_OVERLAP",
          "error",
          "Opening overlaps " + furthest.id + " on the same wall.",
          ref("opening", opening.id),
        ),
      );
    if (opening.offsetMm + opening.widthMm > end) furthest = opening;
  }
  return issues;
}

function openingHeightIssues(level: Level): ValidationIssue[] {
  const walls = new Map(level.walls.map((wall) => [wall.id, wall]));
  return level.openings.flatMap((opening) => {
    const host = walls.get(opening.wallId);
    const error = opening.niche && nichePlacementError(level, opening);
    if (error)
      return [
        issue(
          "OPENING_OUT_OF_WALL",
          "error",
          error,
          ref("opening", opening.id),
        ),
      ];
    const height = host?.heightMm ?? level.ceilingHeightMm;
    if (
      height === null ||
      opening.sillHeightMm + opening.heightMm <= height + EPSILON
    )
      return [];
    return [
      issue(
        "OPENING_ABOVE_WALL",
        "error",
        "Opening height including its sill extends above the wall.",
        ref("opening", opening.id),
      ),
    ];
  });
}

function openingWidthIssues(
  openings: readonly Opening[],
  limit: number,
): ValidationIssue[] {
  return openings.flatMap(({ id, widthMm }) =>
    widthMm > limit
      ? [
          issue(
            "OPENING_TOO_LARGE",
            "warning",
            "Opening is wider than " + limit + " mm.",
            ref("opening", id),
          ),
        ]
      : [],
  );
}

function roomTypeIssues(rooms: readonly Room[]): ValidationIssue[] {
  return rooms.flatMap(({ id, type }) =>
    type === null
      ? [issue("ROOM_UNTYPED", "error", "Assign a room type.", ref("room", id))]
      : [],
  );
}

function structuralIssues(level: Level): ValidationIssue[] {
  return level.structural.flatMap(({ id, status }) =>
    status === "suggested"
      ? [
          issue(
            "STRUCTURAL_UNRESOLVED",
            "error",
            "Confirm or dismiss the structural suggestion.",
            ref("structural", id),
          ),
        ]
      : [],
  );
}

function scaleIssues(
  segments: readonly WallGraphSegment[],
  config: ValidationTolerances,
): ValidationIssue[] {
  if (segments.length === 0) return [];
  const { minX, minY, maxX, maxY } = bounds(
    segments.flatMap(({ a, b }) => [a, b]),
  );
  const span = Math.max(maxX - minX, maxY - minY);
  return span < config.minPlanSpanMm || span > config.maxPlanSpanMm
    ? [
        issue(
          "SCALE_SUSPICIOUS",
          "warning",
          "Plan extent is outside the expected scale range.",
        ),
      ]
    : [];
}

export function validateFloorplan(
  document: FloorplanDocument,
  options: ValidationOptions,
): ValidationReport {
  const config = { ...VALIDATION_DEFAULTS, ...options.tolerances };
  const issues = document.levels.flatMap((level) => {
    const { segments, rooms, pinched } = analyzeRooms(level, options);
    const alignedWalls = readWallSegments(alignWallEndpoints(level, options));
    const endpoints = danglingEndpoints(segments);
    const supportedRooms = new Set(rooms.map(({ id }) => id));
    return [
      ...ceilingIssues(level),
      ...(level.fixtures ?? [])
        .filter((f) => f.kind === "void" && !floorHost({ ...level, rooms }, f))
        .map((): ValidationIssue => ({
          severity: "error",
          code: "INVALID_FLOOR_OPENING",
          message:
            "Place each floor opening completely inside one room, clear of other openings.",
        })),
      ...zeroLengthIssues(alignedWalls),
      ...collinearOverlapIssues(
        alignedWalls,
        config.collinearToleranceMm,
        snapTolerance(options),
      ),
      ...thicknessIssues(level, config),
      ...danglingWallIssues(endpoints),
      ...openRoomIssues(
        endpoints,
        rooms,
        pinched,
        config.gapToleranceMm,
        segments,
      ),
      ...(options.requireRoomAgreement
        ? level.rooms
            .filter(({ id }) => !supportedRooms.has(id))
            .map(({ id, polygon }) =>
              issue(
                "OPEN_ROOM_LOOP",
                "error",
                "An extracted room lacks a closed editable wall boundary.",
                ref("room", id),
                polygon[0],
              ),
            )
        : []),
      ...roomSizeIssues(rooms, config),
      ...openingBoundsIssues(
        level.openings,
        new Map(alignedWalls.map((wall) => [wall.wall.id, wall])),
      ),
      ...openingOverlapIssues(level.openings),
      ...openingHeightIssues(level),
      ...openingWidthIssues(level.openings, config.maxOpeningWidthMm),
      ...scaleIssues(segments, config),
      ...(options.stage === "final"
        ? [...roomTypeIssues(rooms), ...structuralIssues(level)]
        : []),
    ];
  });
  return {
    passed: issues.every(({ severity }) => severity !== "error"),
    issues,
  };
}
