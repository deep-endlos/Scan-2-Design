import type {
  FloorplanDocument,
  Level,
  Point,
  Room,
  ValidationIssue,
  ValidationReport,
  ValidationStage,
  Wall,
} from "../../src/contracts/index.js";

function uniquePoints(points: Point[]): boolean {
  return new Set(points.map(({ x, y }) => `${x},${y}`)).size === points.length;
}

// Browser mocks support tracing one rectangular room with a four-wall loop.
function traceRoom(level: Level): Room | undefined {
  if (level.walls.length !== 4) return;
  const nodeIds = new Set(
    level.walls.flatMap((wall) => [wall.startNodeId, wall.endNodeId]),
  );
  const corners = level.nodes.filter(({ id }) => nodeIds.has(id));
  if (corners.length !== 4 || !uniquePoints(corners)) return;
  const xs = [...new Set(corners.map(({ x }) => x))].sort((a, b) => a - b);
  const ys = [...new Set(corners.map(({ y }) => y))].sort((a, b) => a - b);
  const [left, right] = xs;
  const [bottom, top] = ys;
  if (
    xs.length !== 2 ||
    ys.length !== 2 ||
    left === undefined ||
    right === undefined ||
    bottom === undefined ||
    top === undefined
  )
    return;

  const perimeter: Point[] = [
    { x: left, y: bottom },
    { x: right, y: bottom },
    { x: right, y: top },
    { x: left, y: top },
  ];
  const ids = perimeter.map(
    ({ x, y }) => corners.find((node) => node.x === x && node.y === y)?.id,
  );
  const boundary = ids.map((start, i) => {
    const end = ids[(i + 1) % ids.length];
    return level.walls.find(
      (wall) =>
        (wall.startNodeId === start && wall.endNodeId === end) ||
        (wall.startNodeId === end && wall.endNodeId === start),
    );
  });
  const [south, east, north, west] = boundary;
  if (!south || !east || !north || !west) return;

  const x1 = left + west.thicknessMm / 2;
  const x2 = right - east.thicknessMm / 2;
  const y1 = bottom + south.thicknessMm / 2;
  const y2 = top - north.thicknessMm / 2;
  if (x2 <= x1 || y2 <= y1) return;

  const id = `room_${level.id}_trace`;
  const existing = level.rooms.find((room) => room.id === id);
  return {
    id,
    type: existing?.type ?? null,
    label: existing?.label ?? "",
    polygon: [
      { x: x1, y: y1 },
      { x: x2, y: y1 },
      { x: x2, y: y2 },
      { x: x1, y: y2 },
    ],
    boundaryWallIds: [south.id, east.id, north.id, west.id],
    areaSqMm: (x2 - x1) * (y2 - y1),
  };
}

export function deriveMockRooms(
  document: FloorplanDocument,
  previous: FloorplanDocument,
): FloorplanDocument {
  return {
    ...document,
    levels: document.levels.map((level) => {
      if (level.underlay) {
        const room = traceRoom(level);
        return { ...level, rooms: room ? [room] : [] };
      }
      const previousLevel = previous.levels.find(({ id }) => id === level.id);
      const walls = new Set(level.walls.map(({ id }) => id));
      const edits = new Map(level.rooms.map((room) => [room.id, room]));
      const rooms = (previousLevel?.rooms ?? [])
        .filter(({ boundaryWallIds }) =>
          boundaryWallIds.every((id) => walls.has(id)),
        )
        .map((room) => {
          const edit = edits.get(room.id);
          return edit ? { ...room, label: edit.label, type: edit.type } : room;
        });
      return { ...level, rooms };
    }),
  };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function gapPoint(nodes: Point[]): Point | undefined {
  let smallest = Infinity;
  let gap: Point | undefined;
  for (const [i, a] of nodes.entries()) {
    for (const b of nodes.slice(i + 1)) {
      const length = distance(a, b);
      if (length < smallest) {
        smallest = length;
        gap = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      }
    }
  }
  return gap;
}

function validateLevel(
  level: Level,
  stage: ValidationStage,
  issues: ValidationIssue[],
) {
  const error = (
    code: ValidationIssue["code"],
    message: string,
    ref?: ValidationIssue["ref"],
    point?: Point,
  ) => {
    issues.push({ code, message, severity: "error", ref, point });
  };
  if (level.ceilingHeightMm === null)
    error("NO_CEILING_HEIGHT", "Set a ceiling height.");

  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const adjacency = new Map<string, number>();
  const wallLengths = new Map<string, number>();
  const walls = new Map<string, Wall>();
  const wallPairs = new Set<string>();
  for (const wall of level.walls) {
    const a = nodes.get(wall.startNodeId);
    const b = nodes.get(wall.endNodeId);
    if (!a || !b) continue;
    const length = distance(a, b);
    if (length === 0)
      error("ZERO_LENGTH_WALL", "Wall length must exceed zero.", {
        type: "wall",
        id: wall.id,
      });
    const key = JSON.stringify([wall.startNodeId, wall.endNodeId].sort());
    if (wallPairs.has(key)) {
      error("OVERLAPPING_WALLS", "Duplicate segment overlaps another wall.", {
        type: "wall",
        id: wall.id,
      });
    }
    wallPairs.add(key);
    wallLengths.set(wall.id, length);
    walls.set(wall.id, wall);
    for (const node of [a, b])
      adjacency.set(node.id, (adjacency.get(node.id) ?? 0) + 1);
  }
  const loose = level.nodes.filter(({ id }) => adjacency.get(id) === 1);
  if (!level.rooms.length || loose.length >= 2) {
    error("OPEN_ROOM_LOOP", "Close the wall loop.", undefined, gapPoint(loose));
  }

  const openingsByWall = new Map<string, Level["openings"]>();
  for (const opening of level.openings) {
    const length = wallLengths.get(opening.wallId) ?? 0;
    const wallHeight =
      walls.get(opening.wallId)?.heightMm ?? level.ceilingHeightMm;
    const ref = { type: "opening", id: opening.id } as const;
    if (opening.offsetMm < 0 || opening.offsetMm + opening.widthMm > length) {
      error("OPENING_OUT_OF_WALL", "Opening extends beyond the wall.", ref);
    }
    if (
      wallHeight !== null &&
      opening.sillHeightMm + opening.heightMm > wallHeight
    ) {
      error("OPENING_ABOVE_WALL", "Opening extends above the wall.", ref);
    }
    const siblings = openingsByWall.get(opening.wallId) ?? [];
    siblings.push(opening);
    openingsByWall.set(opening.wallId, siblings);
  }
  for (const openings of openingsByWall.values()) {
    let end = -Infinity;
    for (const opening of openings.sort((a, b) => a.offsetMm - b.offsetMm)) {
      if (opening.offsetMm < end) {
        error("OPENINGS_OVERLAP", "Openings overlap on this wall.", {
          type: "opening",
          id: opening.id,
        });
      }
      end = Math.max(end, opening.offsetMm + opening.widthMm);
    }
  }
  if (stage === "final") {
    for (const room of level.rooms) {
      if (room.type === null)
        error("ROOM_UNTYPED", "Choose a room type.", {
          type: "room",
          id: room.id,
        });
    }
    for (const structural of level.structural) {
      if (structural.status === "suggested") {
        error("STRUCTURAL_UNRESOLVED", "Resolve this structural alert.", {
          type: "structural",
          id: structural.id,
        });
      }
    }
  }
}

export function validateMockFloorplan(
  document: FloorplanDocument,
  stage: ValidationStage,
): ValidationReport {
  const issues: ValidationIssue[] = [];
  for (const level of document.levels) validateLevel(level, stage, issues);
  return { passed: issues.length === 0, issues };
}
