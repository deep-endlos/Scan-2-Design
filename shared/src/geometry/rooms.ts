import {columnJunctions} from "./column-junctions.js";
import type { Level, Point, Room } from "../contracts/floorplan.js";
import type { GeometryOptions } from "../contracts/geometry.js";
import {
  EPSILON,
  along,
  compareId,
  comparePoint,
  dot,
  isSimpleRing,
  left,
  lineParameters,
  signedArea,
  simplifyRing,
  stableId,
  strictlyInside,
  unit,
} from "./math.js";
import { prepareRoomOverlap, roomOverlap } from "./room-overlap.js";
import {
  roomWallSegments,
  splitWallJunctions,
  type WallGraphSegment,
} from "./wall-graph.js";

interface HalfEdge {
  from: Point;
  to: Point;
  twin: number;
  angle: number;
  wall: WallGraphSegment;
}

interface Face {
  edges: HalfEdge[];
  centerArea: number;
  polygon: Point[];
  area: number;
  wallIds: string[];
}

function walkFaces(segments: readonly WallGraphSegment[]): HalfEdge[][] {
  const edges: HalfEdge[] = [];
  const outgoing = new Map<Point, number[]>();
  const push = (
    wall: WallGraphSegment,
    from: Point,
    to: Point,
    twin: number,
  ) => {
    const index =
      edges.push({
        from,
        to,
        twin,
        wall,
        angle: Math.atan2(to.y - from.y, to.x - from.x),
      }) - 1;
    const incident = outgoing.get(from);
    if (incident) incident.push(index);
    else outgoing.set(from, [index]);
  };
  for (const wall of segments) {
    push(wall, wall.a, wall.b, edges.length + 1);
    push(wall, wall.b, wall.a, edges.length - 1);
  }

  const next: number[] = [];
  for (const incident of outgoing.values()) {
    incident.sort((a, b) => edges[a]!.angle - edges[b]!.angle || a - b);
    for (let i = 0; i < incident.length; i++)
      next[edges[incident[i]!]!.twin] =
        incident[(i + incident.length - 1) % incident.length]!;
  }

  const seen = new Set<number>();
  return edges.flatMap((_, index) => {
    if (seen.has(index)) return [];
    const ring: HalfEdge[] = [];
    for (let current = index; !seen.has(current); current = next[current]!) {
      seen.add(current);
      ring.push(edges[current]!);
    }
    return [ring];
  });
}

function offsetFace(edges: readonly HalfEdge[]): Point[] {
  const directions = edges.map(({ from, to }) => unit(from, to));
  const corners = edges.flatMap((edge, index) => {
    const previousIndex = (index + edges.length - 1) % edges.length;
    const incoming = directions[previousIndex]!;
    const outgoing = directions[index]!;
    const previousHalf = edges[previousIndex]!.wall.thicknessMm / 2;
    const currentHalf = edge.wall.thicknessMm / 2;
    const a = along(edge.from, left(incoming), previousHalf);
    const b = along(edge.from, left(outgoing), currentHalf);
    const parameters = lineParameters(a, incoming, b, outgoing);
    if (
      parameters &&
      Math.abs(parameters.t) <= 4 * Math.max(previousHalf, currentHalf)
    )
      return [along(a, incoming, parameters.t)];
    // Parallel thickness changes, bridge tips and acute corners use a bevel.
    return [a, b];
  });
  const ring = simplifyRing(corners);
  // Discard crossed outlines and fully pinched faces. A double inversion can have
  // positive area even when every nominal interior edge runs backwards.
  if (ring.length < 3 || !isSimpleRing(ring)) return [];
  const interior = signedArea(edges.map(({ from }) => from)) > EPSILON;
  if (interior) {
    const surviving = edges.some((edge, index) => {
      const direction = directions[index]!;
      const normal = left(direction);
      const faceOrigin = along(edge.from, normal, edge.wall.thicknessMm / 2);
      return ring.some((a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        return (
          Math.abs(
            dot({ x: a.x - faceOrigin.x, y: a.y - faceOrigin.y }, normal),
          ) <= EPSILON &&
          Math.abs(
            dot({ x: b.x - faceOrigin.x, y: b.y - faceOrigin.y }, normal),
          ) <= EPSILON &&
          dot({ x: b.x - a.x, y: b.y - a.y }, direction) > EPSILON
        );
      });
    });
    if (!surviving) return [];
  }
  const first = ring.reduce(
    (best, point, index) =>
      comparePoint(point, ring[best]!) < 0 ? index : best,
    0,
  );
  return [...ring.slice(first), ...ring.slice(0, first)];
}

function makeFace(edges: HalfEdge[]): Face {
  const centerArea = signedArea(edges.map(({ from }) => from));
  const polygon = offsetFace(edges);
  return {
    edges,
    centerArea,
    polygon,
    area: signedArea(polygon),
    wallIds: [...new Set(edges.flatMap(({ wall }) => wall.wallIds))].sort(
      compareId,
    ),
  };
}

function keepRoomIdentity(fresh: Room[], previous: readonly Room[]): Room[] {
  const past = previous.map((room) => ({
    room,
    overlap: prepareRoomOverlap(room),
  }));
  const matches = fresh
    .flatMap((room, index) => {
      const geometry = prepareRoomOverlap(room);
      return past.flatMap(({ room: old, overlap }) => {
        const intersection = roomOverlap(geometry, overlap);
        const union = geometry.area + overlap.area - intersection;
        const score = intersection / union;
        return score >= 0.25 ? [{ index, old, score, intersection }] : [];
      });
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.intersection - a.intersection ||
        a.index - b.index ||
        compareId(a.old.id, b.old.id),
    );
  const used = new Set<string>();
  const assigned = new Map<number, Room>();
  for (const { index, old } of matches) {
    if (assigned.has(index) || used.has(old.id)) continue;
    used.add(old.id);
    assigned.set(index, old);
  }

  // Reserve prior IDs even after a nonmatch so a moved room cannot inherit an
  // unrelated room's identity simply because its boundary walls kept their IDs.
  const reserved = new Set(previous.map(({ id }) => id));
  return fresh.map((room, index) => {
    const match = assigned.get(index);
    if (match)
      return {
        ...room,
        id: match.id,
        type: match.type,
        label: match.label,
        ...(match.labelPoint ? { labelPoint: match.labelPoint } : {}),
      };
    const base = room.id;
    let id = base;
    for (let suffix = 2; reserved.has(id); suffix++) id = base + "_" + suffix;
    reserved.add(id);
    return { ...room, id };
  });
}

export function analyzeRooms(level: Level, options?: GeometryOptions) {
  const segments = splitWallJunctions(roomWallSegments(columnJunctions(level,options).level, options), options);
  const faces = walkFaces(segments).map(makeFace);
  const interiors = faces.filter(
    ({ centerArea, area }) => centerArea > EPSILON && area > EPSILON,
  );
  const holes = new Map<Face, Face[]>();
  const insideOutlines = [...interiors].sort((a, b) => a.area - b.area);

  // The clockwise outer walk of a disconnected component can be a hole in
  // another component's bounded face. Its own positive walk remains a room.
  for (const face of faces) {
    if (face.centerArea > EPSILON || face.area >= -EPSILON) continue;
    const parent = insideOutlines.find(
      (outer) =>
        outer.area > -face.area &&
        face.polygon.every((point) => strictlyInside(point, outer.polygon)),
    );
    if (!parent) continue;
    const nested = holes.get(parent);
    if (nested) nested.push(face);
    else holes.set(parent, [face]);
  }

  const rooms = interiors
    .map((face): Room => {
      const nested = holes.get(face) ?? [];
      const boundaryWallIds = [
        ...new Set([
          ...face.wallIds,
          ...nested.flatMap((hole) => hole.wallIds),
        ]),
      ].sort(compareId);
      const areaSqMm =
        face.area + nested.reduce((area, hole) => area + hole.area, 0);
      const id = stableId("room_", [level.id, boundaryWallIds]);
      return {
        id,
        type: null,
        label: "",
        polygon: face.polygon,
        ...(nested.length
          ? { holes: nested.map(({ polygon }) => polygon) }
          : {}),
        areaSqMm,
        boundaryWallIds,
      };
    })
    .filter(({ areaSqMm }) => areaSqMm > EPSILON);
  const pinched = faces
    .filter(({ centerArea, area }) => centerArea > EPSILON && area <= EPSILON)
    .map(({ edges }) => edges[0]!.from);
  const closedOutlines = faces
    .filter(({ centerArea }) => centerArea > EPSILON)
    .map(({ edges, wallIds }) => ({
      polygon: edges.map(({ from }) => from),
      wallIds,
    }));
  return {
    segments,
    rooms: keepRoomIdentity(rooms, level.rooms),
    pinched,
    closedOutlines,
  };
}

export function detectRooms(level: Level, options?: GeometryOptions): Room[] {
  return analyzeRooms(level, options).rooms;
}
