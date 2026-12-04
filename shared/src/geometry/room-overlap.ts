import type { Point, Room } from "../contracts/floorplan.js";
import { EPSILON, along, bounds, cross, signedArea, subtract } from "./math.js";

type Triangle = [Point, Point, Point];

/** A signed fan represents the winding of a concave ring, including clockwise holes. */
function signedTriangles(room: Room) {
  return [room.polygon, ...(room.holes ?? [])].flatMap((ring) => {
    const triangles: { points: Triangle; sign: number }[] = [];
    const origin = ring[0]!;
    for (let index = 1; index + 1 < ring.length; index++) {
      const a = ring[index]!;
      const b = ring[index + 1]!;
      const sign = Math.sign(cross(subtract(a, origin), subtract(b, origin)));
      if (sign)
        triangles.push({
          points: sign > 0 ? [origin, a, b] : [origin, b, a],
          sign,
        });
    }
    return triangles;
  });
}

function triangleOverlap(subject: Triangle, clip: Triangle): number {
  let polygon: Point[] = subject;
  for (let index = 0; index < 3 && polygon.length; index++) {
    const a = clip[index]!;
    const edge = subtract(clip[(index + 1) % 3]!, a);
    const clipped: Point[] = [];
    for (let j = 0; j < polygon.length; j++) {
      const p = polygon[j]!;
      const q = polygon[(j + 1) % polygon.length]!;
      const pSide = cross(edge, subtract(p, a));
      const qSide = cross(edge, subtract(q, a));
      const pInside = pSide >= -EPSILON;
      const qInside = qSide >= -EPSILON;
      if (pInside) clipped.push(p);
      if (pInside !== qInside)
        clipped.push(along(p, subtract(q, p), pSide / (pSide - qSide)));
    }
    polygon = clipped;
  }
  return Math.abs(signedArea(polygon));
}

export function prepareRoomOverlap(room: Room) {
  // Legacy clients can send clockwise outer polygons or counterclockwise holes.
  const polygon =
    signedArea(room.polygon) < 0 ? room.polygon.toReversed() : room.polygon;
  const holes = (room.holes ?? []).map((hole) =>
    signedArea(hole) > 0 ? hole.toReversed() : hole,
  );
  return {
    box: bounds(polygon),
    area:
      signedArea(polygon) +
      holes.reduce((area, hole) => area + signedArea(hole), 0),
    triangles: signedTriangles({ ...room, polygon, holes }),
  };
}

export function roomOverlap(
  a: ReturnType<typeof prepareRoomOverlap>,
  b: ReturnType<typeof prepareRoomOverlap>,
) {
  if (
    a.box.maxX <= b.box.minX ||
    b.box.maxX <= a.box.minX ||
    a.box.maxY <= b.box.minY ||
    b.box.maxY <= a.box.minY
  )
    return 0;
  let overlap = 0;
  for (const first of a.triangles) {
    for (const second of b.triangles)
      overlap +=
        first.sign * second.sign * triangleOverlap(first.points, second.points);
  }
  return Math.max(0, Math.min(overlap, a.area, b.area));
}
