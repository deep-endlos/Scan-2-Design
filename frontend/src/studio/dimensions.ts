import type { Level, Point } from "@scan-design/shared";
import { strictlyInside } from "@scan-design/shared/geometry";

type Room = Level["rooms"][number];
export type Side = { a: Point; b: Point; lengthMm: number; inward: Point };

/**
 * A room's inside side lengths, as Coohom shows them: one dimension per
 * straight run of its interior face. Collinear edges split by a T-junction
 * merge into one run. `inward` is the unit normal pointing into the room.
 */
export function roomSides(room: Pick<Room, "polygon">): Side[] {
  const ring = room.polygon;
  if (ring.length < 3) return [];
  let twice = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    twice += a.x * b.y - b.x * a.y;
  }
  const ccw = twice >= 0;
  const dir = (a: Point, b: Point) => {
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.x - a.x) / d, y: (b.y - a.y) / d };
  };
  // Start at a corner so a run never wraps around the ring's first point.
  const turns = ring.map((p, i) => {
    const u = dir(ring[(i + ring.length - 1) % ring.length]!, p),
      v = dir(p, ring[(i + 1) % ring.length]!);
    return Math.abs(u.x * v.y - u.y * v.x) > 0.01 || u.x * v.x + u.y * v.y < 0;
  });
  const start = Math.max(0, turns.indexOf(true));
  const sides: Side[] = [];
  let from = ring[start]!;
  for (let k = 1; k <= ring.length; k++) {
    const i = (start + k) % ring.length;
    if (!turns[i] && k < ring.length) continue;
    const to = ring[i]!,
      d = dir(from, to),
      lengthMm = Math.hypot(to.x - from.x, to.y - from.y);
    if (lengthMm > 1)
      sides.push({
        a: from,
        b: to,
        lengthMm,
        inward: ccw ? { x: -d.y, y: d.x } : { x: d.y, y: -d.x },
      });
    from = to;
  }
  return sides;
}

/** True when `p` is inside the room's floor (not in a hole). */
export function insideRoom(room: Pick<Room, "polygon" | "holes">, p: Point) {
  return (
    strictlyInside(p, room.polygon) &&
    !room.holes?.some((h) => strictlyInside(p, h))
  );
}
