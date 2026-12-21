// Pure RoomPlan -> canonical floorplan adapter (ROOMPLAN_INTEGRATION_CONTRACT.md
// sections 3.1, 4 and 5.7). No I/O. Ambiguous geometry fails the candidate with
// evidence; it is never guessed or silently closed.
import {
  DEFAULT_CEILING_HEIGHT_MM,
  parseFloorplanDocument,
  type FloorplanDocument,
  type Level,
  type Opening,
  type Point,
  type Room,
  type RoomType,
  type Wall,
  type WallNode,
} from "@scan-design/shared";
import {
  detectRooms,
  splitWallJunctions,
  strictlyInside,
  suggestStructural,
  validateFloorplan,
} from "@scan-design/shared/geometry";
import {
  sha256,
  type RoomPlanIngest,
  type ScanEntity,
  type ScanSurface,
  type Vec3,
} from "./dto.js";

export const ROOMPLAN_ADAPTER_VERSION = "roomplan-1";
export const SCAN_WALL_THICKNESS_MM = 150;

const SNAP_MM = 10;
const HOST_DISTANCE_MM = 100;
const FLOOR_TOLERANCE_M = 0.05;
const SIN_5 = Math.sin((5 * Math.PI) / 180);
const COS_5 = Math.cos((5 * Math.PI) / 180);
const CURVE_SAGITTA_M = 0.01;

/** What the adapter reads, from the ingest contract or a raw export. */
export type RoomPlanInput = Pick<RoomPlanIngest, "scanId" | "structure">;

export interface ScanIssue {
  message: string;
  appleId?: string;
  point?: Point;
}

export class ScanGeometryError extends Error {
  constructor(readonly issues: ScanIssue[]) {
    super(issues[0]?.message ?? "The scan geometry is invalid.");
    this.name = "ScanGeometryError";
  }
}

export interface NormalizedScan {
  /** Ceiling height stays null until the user confirms the proposal. */
  document: FloorplanDocument;
  ceilingHeightMm: number;
  defaultWallThicknessMm: number;
  roomCount: number;
  wallCount: number;
  warnings: string[];
  evidence: Record<string, unknown>;
}

interface Segment {
  a: Point;
  b: Point;
  heightMm: number;
  appleIds: string[];
}

function fail(message: string, appleId?: string, point?: Point): never {
  throw new ScanGeometryError([
    {
      message,
      ...(appleId ? { appleId } : {}),
      ...(point ? { point } : {}),
    },
  ]);
}

const round = (value: number) => Math.round(value * 10) / 10 || 0;
/** Apple right-handed (x, y up, z) metres to plan millimetres. */
const plan = ([x, , z]: Vec3): Point => ({
  x: round(1000 * x),
  y: round(-1000 * z),
});
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const unit = (a: Point, b: Point): Point => {
  const length = distance(a, b);
  return { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
};
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x;
const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  return (sorted[Math.floor(middle)]! + sorted[Math.ceil(middle) - 1]!) / 2;
};
const signedArea = (ring: Point[]) =>
  ring.reduce((sum, p, i) => sum + cross(p, ring[(i + 1) % ring.length]!), 0) /
  2;

function checkRigid({ transform: m, appleId }: ScanEntity) {
  const columns = [0, 1, 2].map((i) => m[i]!.slice(0, 3) as Vec3);
  const product = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const [x, y, z] = columns as [Vec3, Vec3, Vec3];
  const determinant =
    x[0] * (y[1] * z[2] - y[2] * z[1]) -
    x[1] * (y[0] * z[2] - y[2] * z[0]) +
    x[2] * (y[0] * z[1] - y[1] * z[0]);
  const affine =
    [0, 1, 2].every((i) => Math.abs(m[i]![3]!) <= 1e-6) &&
    Math.abs(m[3]![3]! - 1) <= 1e-6;
  const orthonormal = [x, y, z].every((column, i) =>
    [x, y, z].every(
      (other, j) =>
        Math.abs(product(column, other) - (i === j ? 1 : 0)) <= 1e-3,
    ),
  );
  if (!affine || !orthonormal || Math.abs(determinant - 1) > 1e-3)
    fail("A scanned entity has a scaled or mirrored transform.", appleId);
}

function world({ transform: [x, y, z, t] }: ScanEntity, [a, b, c]: Vec3): Vec3 {
  return [0, 1, 2].map(
    (i) => a * x![i]! + b * y![i]! + c * z![i]! + t![i]!,
  ) as Vec3;
}

function localCorners(surface: ScanSurface): Vec3[] {
  if (surface.polygonCorners) return surface.polygonCorners;
  const [w, h] = surface.dimensions;
  return [
    [-w / 2, -h / 2, 0],
    [w / 2, -h / 2, 0],
    [w / 2, h / 2, 0],
    [-w / 2, h / 2, 0],
  ];
}

const corners = (surface: ScanSurface) =>
  localCorners(surface).map((corner) => world(surface, corner));

/** Local x/z stations of a wall centreline: two ends, or chords of its arc. */
function stations(wall: ScanSurface): Vec3[] {
  const [width] = wall.dimensions;
  const { curve } = wall;
  if (!curve)
    return [
      [-width / 2, 0, 0],
      [width / 2, 0, 0],
    ];
  const { centerXZ, radius, startAngleRad, endAngleRad } = curve;
  const sweep = endAngleRad - startAngleRad;
  const at = (angle: number): Vec3 => [
    centerXZ[0] + radius * Math.cos(angle),
    0,
    centerXZ[1] + radius * Math.sin(angle),
  ];
  const [start, end] = [at(startAngleRad), at(endAngleRad)];
  if (
    !sweep ||
    Math.abs(sweep) >= 2 * Math.PI ||
    Math.abs(Math.hypot(end[0] - start[0], end[2] - start[2]) - width) > 0.01 ||
    Math.hypot(start[0] + end[0], start[2] + end[2]) / 2 > 0.01
  )
    fail("A curved wall cannot be read reliably. Scan it again.", wall.appleId);
  const step = 2 * Math.acos(1 - Math.min(1, CURVE_SAGITTA_M / radius));
  const count = Math.min(64, Math.max(2, Math.ceil(Math.abs(sweep) / step)));
  return Array.from({ length: count + 1 }, (_, i) =>
    at(startAngleRad + (sweep * i) / count),
  );
}

function floorElevation(data: RoomPlanInput) {
  const { floors, walls } = data.structure;
  if (floors.length) {
    const levels = floors.map((floor) => {
      const heights = corners(floor).map((corner) => corner[1]);
      if (Math.max(...heights) - Math.min(...heights) > FLOOR_TOLERANCE_M)
        fail("A scanned floor is tilted.", floor.appleId);
      return median(heights);
    });
    if (Math.max(...levels) - Math.min(...levels) > FLOOR_TOLERANCE_M)
      fail("The scan has floors at different heights.");
    return { value: median(levels), method: "median_floor" };
  }
  return {
    value: median(
      walls.map((wall) => Math.min(...corners(wall).map((c) => c[1]))),
    ),
    method: "median_wall_bottom",
  };
}

/** True when every edge of the outline is level or plumb: steps, not slopes. */
function rectilinear(wall: ScanSurface) {
  const ring = localCorners(wall);
  return ring.every(([x, y], i) => {
    const [nextX, nextY] = ring[(i + 1) % ring.length]!;
    return (
      Math.abs(nextX - x) <= FLOOR_TOLERANCE_M ||
      Math.abs(nextY - y) <= FLOOR_TOLERANCE_M
    );
  });
}

function wallSegments(
  data: RoomPlanInput,
  floor: number,
  warnings: Set<string>,
): Segment[] {
  return data.structure.walls.flatMap((wall) => {
    const [, up] = wall.transform;
    if (up![1]! < COS_5 || Math.abs(wall.transform[0]![1]!) > SIN_5)
      fail("A wall is tilted and needs review. Scan it again.", wall.appleId);
    const points = corners(wall);
    const heights = points.map((point) => point[1]);
    const bottom = Math.min(...heights);
    const top = Math.max(...heights);
    if (Math.abs(bottom - floor) > FLOOR_TOLERANCE_M)
      fail("A wall does not start at the floor.", wall.appleId);
    if (
      heights.some(
        (y) => y - bottom > FLOOR_TOLERANCE_M && top - y > FLOOR_TOLERANCE_M,
      )
    ) {
      if (!rectilinear(wall))
        fail("A wall has a sloped outline.", wall.appleId);
      warnings.add(
        "A wall has a stepped outline, such as under a beam; it is modelled at its full height.",
      );
    }
    if (
      wall.polygonCorners &&
      !wall.curve &&
      wall.polygonCorners.some(
        ([x, , z]) =>
          Math.abs(x) > wall.dimensions[0] / 2 + 0.01 || Math.abs(z) > 0.01,
      )
    )
      fail("A wall outline disagrees with its dimensions.", wall.appleId);
    const heightMm = Math.round(1000 * (top - floor));
    const path = stations(wall).map((station) => plan(world(wall, station)));
    return path.slice(1).map((b, i) => {
      const a = path[i]!;
      if (distance(a, b) <= SNAP_MM)
        fail("A wall is too short to use.", wall.appleId, a);
      return { a, b, heightMm, appleIds: [wall.appleId] };
    });
  });
}

/** One physical wall per collinear overlapping run; ambiguous faces fail. */
function reconcileWalls(segments: Segment[]): Segment[] {
  const walls = [...segments].sort(
    (p, q) => distance(q.a, q.b) - distance(p.a, p.b),
  );
  for (let i = 0; i < walls.length; i++) {
    for (let j = i + 1; j < walls.length; j++) {
      const base = walls[i]!;
      const other = walls[j]!;
      const direction = unit(base.a, base.b);
      if (Math.abs(cross(direction, unit(other.a, other.b))) > SIN_5) continue;
      const length = distance(base.a, base.b);
      const ends = [other.a, other.b].map((p) =>
        dot(minus(p, base.a), direction),
      ) as [number, number];
      const overlap =
        Math.min(length, Math.max(...ends)) - Math.max(0, Math.min(...ends));
      if (overlap <= SNAP_MM) continue;
      const offsets = [other.a, other.b].map((p) =>
        Math.abs(cross(direction, minus(p, base.a))),
      );
      if (offsets.every((offset) => offset <= SNAP_MM)) {
        if (Math.abs(base.heightMm - other.heightMm) > 50)
          fail(
            "Overlapping wall faces have different heights.",
            other.appleIds[0],
            other.a,
          );
        const along = (t: number): Point => ({
          x: round(base.a.x + direction.x * t),
          y: round(base.a.y + direction.y * t),
        });
        walls[i] = {
          a: along(Math.min(0, ...ends)),
          b: along(Math.max(length, ...ends)),
          heightMm: Math.max(base.heightMm, other.heightMm),
          appleIds: [...new Set([...base.appleIds, ...other.appleIds])].sort(),
        };
        walls.splice(j, 1);
        j = i; // The merged run may now reach walls already compared.
      } else if (Math.min(...offsets) < SCAN_WALL_THICKNESS_MM) {
        fail(
          "Two wall faces are too close to tell apart. Scan that area again.",
          other.appleIds[0],
          other.a,
        );
      }
    }
  }
  return walls;
}

function buildWalls(scanId: string, segments: Segment[]) {
  const sources = new Map(
    segments.map((segment, index) => [String(index), segment]),
  );
  const pieces = splitWallJunctions(
    segments.map(({ a, b }, index) => ({
      a,
      b,
      thicknessMm: SCAN_WALL_THICKNESS_MM,
      wallIds: [String(index)],
    })),
    { snapToleranceMm: SNAP_MM },
  );
  const id = (prefix: string, ...key: unknown[]) =>
    prefix + sha256(JSON.stringify([scanId, ...key])).slice(0, 20);
  const nodes = new Map<string, WallNode>();
  const node = (p: Point) => {
    const x = round(p.x);
    const y = round(p.y);
    const key = `${x},${y}`;
    if (!nodes.has(key)) nodes.set(key, { id: id("node_", x, y), x, y });
    return nodes.get(key)!;
  };
  const counts = new Map<string, number>();
  const mapping: { canonicalId: string; appleIds: string[] }[] = [];
  const walls: Wall[] = pieces.map((piece) => {
    const merged = piece.wallIds.map((key) => sources.get(key)!);
    const appleIds = [...new Set(merged.flatMap((s) => s.appleIds))].sort();
    const primary = appleIds[0]!;
    const index = counts.get(primary) ?? 0;
    counts.set(primary, index + 1);
    const wall: Wall = {
      id: id("wall_", appleIds, index),
      startNodeId: node(piece.a).id,
      endNodeId: node(piece.b).id,
      thicknessMm: SCAN_WALL_THICKNESS_MM,
      heightMm: Math.max(...merged.map((s) => s.heightMm)),
      loadBearing: null,
      source: { kind: "scan", ref: primary },
    };
    mapping.push({ canonicalId: wall.id, appleIds });
    return wall;
  });
  return { nodes: [...nodes.values()], walls, mapping, id };
}

function buildOpenings(
  data: RoomPlanInput,
  floor: number,
  graph: ReturnType<typeof buildWalls>,
) {
  const points = new Map(graph.nodes.map((n) => [n.id, n]));
  const wallIds = new Set(data.structure.walls.map((w) => w.appleId));
  const appleWalls = new Map(
    graph.mapping.map((m) => [m.canonicalId, m.appleIds]),
  );
  const openings: Opening[] = [];
  const mapping: { canonicalId: string; appleIds: string[] }[] = [];
  const groups = [
    ["door", data.structure.doors],
    ["window", data.structure.windows],
    ["opening", data.structure.openings],
  ] as const;
  for (const [kind, surfaces] of groups) {
    for (const surface of surfaces) {
      const world3 = corners(surface);
      const planar = world3.map(plan);
      const axis = surface.transform[0]!;
      const direction = unit({ x: 0, y: 0 }, { x: axis[0]!, y: -axis[2]! });
      const parent =
        surface.parentAppleId && wallIds.has(surface.parentAppleId)
          ? surface.parentAppleId
          : undefined;
      const hosts = graph.walls.flatMap((wall) => {
        if (parent && !appleWalls.get(wall.id)!.includes(parent)) return [];
        const a = points.get(wall.startNodeId)!;
        const b = points.get(wall.endNodeId)!;
        const d = unit(a, b);
        const length = distance(a, b);
        const along = planar.map((p) => dot(minus(p, a), d));
        const from = Math.min(...along);
        const to = Math.max(...along);
        return Math.abs(cross(direction, d)) <= SIN_5 &&
          planar.every(
            (p) => Math.abs(cross(d, minus(p, a))) <= HOST_DISTANCE_MM,
          ) &&
          from >= -SNAP_MM &&
          to <= length + SNAP_MM
          ? [{ wall, from: Math.max(0, from), to: Math.min(length, to) }]
          : [];
      });
      if (hosts.length !== 1)
        fail(
          `A ${kind} cannot be placed on exactly one wall.`,
          surface.appleId,
          planar[0],
        );
      const { wall, from, to } = hosts[0]!;
      const heights = world3.map((p) => p[1]);
      let sill = Math.round(1000 * (Math.min(...heights) - floor));
      let height = Math.round(
        1000 * (Math.max(...heights) - Math.min(...heights)),
      );
      if (Math.abs(sill) <= SNAP_MM) {
        height += sill;
        sill = 0;
      }
      if (sill < 0 || sill + height > wall.heightMm! + SNAP_MM)
        fail(`A ${kind} extends beyond its wall.`, surface.appleId, planar[0]);
      const opening: Opening = {
        id: graph.id("open_", surface.appleId),
        wallId: wall.id,
        kind,
        offsetMm: round(from),
        widthMm: round(to - from),
        heightMm: Math.min(height, wall.heightMm! - sill),
        sillHeightMm: sill,
      };
      if (opening.widthMm <= 0 || opening.heightMm <= 0)
        fail(`A ${kind} has no usable size.`, surface.appleId, planar[0]);
      const duplicate = openings.findIndex(
        (other) =>
          other.wallId === opening.wallId &&
          other.kind === opening.kind &&
          (["offsetMm", "widthMm", "heightMm", "sillHeightMm"] as const).every(
            (key) => Math.abs(other[key] - opening[key]) <= SNAP_MM,
          ),
      );
      if (duplicate >= 0) mapping[duplicate]!.appleIds.push(surface.appleId);
      else {
        openings.push(opening);
        mapping.push({ canonicalId: opening.id, appleIds: [surface.appleId] });
      }
    }
  }
  return { openings, mapping };
}

const SECTION_TYPES: Record<string, { type: RoomType; label: string }> = {
  livingRoom: { type: "living", label: "Living room" },
  bedroom: { type: "bedroom", label: "Bedroom" },
  bathroom: { type: "bathroom", label: "Bathroom" },
  kitchen: { type: "kitchen", label: "Kitchen" },
  diningRoom: { type: "dining", label: "Dining room" },
};

/** A section suggests a type only when every section in the room agrees. */
function typeRooms(rooms: Room[], data: RoomPlanInput): Room[] {
  return rooms.map((room) => {
    const found = new Set(
      data.structure.sections
        .filter(({ center }) => strictlyInside(plan(center), room.polygon))
        .map(({ category }) => category),
    );
    const match = found.size === 1 ? SECTION_TYPES[[...found][0]!] : undefined;
    return match ? { ...room, ...match } : room;
  });
}

/** Measured floors must be enclosed by derived rooms; area gaps are reported. */
function checkFloors(
  data: RoomPlanInput,
  rooms: Room[],
  warnings: Set<string>,
) {
  const measured = new Map<Room, number>();
  for (const floor of data.structure.floors) {
    let ring = corners(floor).map(plan);
    if (signedArea(ring) < 0) ring = ring.reverse();
    const samples = ring.flatMap((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      if (distance(a, b) < 300) return [];
      const d = unit(a, b);
      const sample = {
        x: (a.x + b.x) / 2 - d.y * 200,
        y: (a.y + b.y) / 2 + d.x * 200,
      };
      return strictlyInside(sample, ring) ? [sample] : [];
    });
    const covering = samples.map((sample) =>
      rooms.find((room) => strictlyInside(sample, room.polygon)),
    );
    if (!samples.length || covering.some((room) => !room))
      fail(
        "Part of the scanned floor is not enclosed by walls.",
        floor.appleId,
        samples[0] ?? ring[0],
      );
    const room = covering[0]!;
    measured.set(room, (measured.get(room) ?? 0) + Math.abs(signedArea(ring)));
  }
  if (!data.structure.floors.length) {
    warnings.add("No floor surfaces were measured; check every room outline.");
    return;
  }
  for (const room of rooms) {
    const area = measured.get(room);
    if (area === undefined)
      warnings.add("A room has no measured floor; check its outline.");
    else if (Math.abs(area - room.areaSqMm) / area > 0.15)
      warnings.add(
        "A room area differs from its measured floor by more than 15%.",
      );
  }
}

function objectEvidence(object: ScanEntity, floor: number) {
  const [w, h, d] = object.dimensions;
  const box: Vec3[] = [-1, 1].flatMap((i) =>
    [-1, 1].flatMap((j) =>
      [-1, 1].map((k) =>
        world(object, [(i * w) / 2, (j * h) / 2, (k * d) / 2]),
      ),
    ),
  );
  const axis = object.transform[0]!;
  const heights = box.map((p) => 1000 * (p[1] - floor));
  return {
    appleId: object.appleId,
    category: object.category,
    centerMm: plan(world(object, [0, 0, 0])),
    cornersMm: box.map((p) => ({
      ...plan(p),
      elevationMm: round(1000 * (p[1] - floor)),
    })),
    sizeMm: {
      width: round(w * 1000),
      height: round(h * 1000),
      depth: round(d * 1000),
    },
    bottomMm: round(Math.min(...heights)),
    topMm: round(Math.max(...heights)),
    rotationDeg: round((Math.atan2(-axis[2]!, axis[0]!) * 180) / Math.PI),
  };
}

export function normalizeRoomPlan(data: RoomPlanInput): NormalizedScan {
  const { structure } = data;
  const entities = [
    ...structure.walls,
    ...structure.doors,
    ...structure.windows,
    ...structure.openings,
    ...structure.floors,
    ...structure.objects,
  ];
  const stories = new Set(
    [...entities, ...structure.rooms, ...structure.sections].flatMap(
      ({ story }) => (story === null ? [] : [story]),
    ),
  );
  if (stories.size > 1) fail("Scan one floor at a time.");
  for (const entity of entities) checkRigid(entity);

  const floor = floorElevation(data);
  const warnings = new Set([
    `Wall thickness of ${SCAN_WALL_THICKNESS_MM} mm is assumed; scans measure wall faces only.`,
  ]);
  const segments = reconcileWalls(wallSegments(data, floor.value, warnings));
  const graph = buildWalls(data.scanId, segments);
  const openings = buildOpenings(data, floor.value, graph);
  const level: Level = {
    id: graph.id("level_"),
    name: "Ground Floor",
    index: 0,
    elevationMm: 0,
    ceilingHeightMm: null,
    nodes: graph.nodes,
    walls: graph.walls,
    openings: openings.openings,
    rooms: [],
    structural: [],
  };
  const rooms = typeRooms(detectRooms(level), data);
  if (!rooms.length) fail("The scanned walls do not enclose a room.");
  checkFloors(data, rooms, warnings);
  if (structure.walls.some((wall) => wall.curve))
    warnings.add("Curved walls were converted to straight segments.");
  if (structure.rooms.length && rooms.length !== structure.rooms.length)
    warnings.add(
      `The scanner captured ${structure.rooms.length} spaces; ${rooms.length} enclosed rooms were found.`,
    );
  const completed: Level = {
    ...level,
    rooms,
    structural: suggestStructural({ ...level, rooms }, []),
  };
  const ceilingHeightMm = Math.round(
    median(graph.walls.map((wall) => wall.heightMm!)) ||
      DEFAULT_CEILING_HEIGHT_MM,
  );
  const parsed = parseFloorplanDocument({
    schemaVersion: 1,
    units: "mm",
    levels: [completed],
  });
  if (!parsed.success) fail("The scan produced an inconsistent floor plan.");
  const review = validateFloorplan(
    { ...parsed.data, levels: [{ ...completed, ceilingHeightMm }] },
    { stage: "review" },
  );
  if (!review.passed)
    throw new ScanGeometryError(
      review.issues
        .filter(({ severity }) => severity === "error")
        .slice(0, 20)
        .map(({ message, point }) => ({
          message,
          ...(point ? { point } : {}),
        })),
    );
  for (const { severity, message } of review.issues)
    if (severity === "warning") warnings.add(message);

  return {
    document: parsed.data,
    ceilingHeightMm,
    defaultWallThicknessMm: SCAN_WALL_THICKNESS_MM,
    roomCount: rooms.length,
    wallCount: graph.walls.length,
    warnings: [...warnings],
    evidence: {
      adapterVersion: ROOMPLAN_ADAPTER_VERSION,
      scanId: data.scanId,
      originM: { x: 0, z: 0, floorY: floor.value },
      floorElevationMethod: floor.method,
      wallMapping: graph.mapping,
      openingMapping: openings.mapping,
      objects: structure.objects.map((object) =>
        objectEvidence(object, floor.value),
      ),
    },
  };
}
