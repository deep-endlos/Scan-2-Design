import type { Level, Point } from "@scan-design/shared";
import { distance } from "./coordinates";

export interface Gap {
  a: Point;
  b: Point;
  length: number;
}

export function repairOptions(level: Level, from: Point, to: Point): Gap[] {
  const inside = (p: Point) =>
    p.x >= Math.min(from.x, to.x) &&
    p.x <= Math.max(from.x, to.x) &&
    p.y >= Math.min(from.y, to.y) &&
    p.y <= Math.max(from.y, to.y);
  const nodes = new Map(level.nodes.map((n) => [n.id, n]));
  const neighbors = new Map<string, string[]>();
  for (const w of level.walls) {
    for (const [a, b] of [
      [w.startNodeId, w.endNodeId],
      [w.endNodeId, w.startNodeId],
    ] as const) {
      const list = neighbors.get(a) ?? [];
      list.push(b);
      neighbors.set(a, list);
    }
  }
  const ends = level.nodes.filter(
    (n) => inside(n) && neighbors.get(n.id)?.length === 1,
  );
  if (ends.length > 64) return [];
  const gaps: Gap[] = [];
  for (const [i, a] of ends.entries())
    for (const b of ends.slice(i + 1)) {
      const length = distance(a, b);
      if (length < 10 || length > 2000 || neighbors.get(a.id)?.includes(b.id))
        continue;
      // Both wall ends must point into the gap. Never bridge through another wall.
      const facing = (p: typeof a, q: typeof a) => {
        const n = nodes.get(neighbors.get(p.id)![0]!)!;
        const dx = p.x - n.x,
          dy = p.y - n.y;
        return (
          dx * (q.x - p.x) + dy * (q.y - p.y) > 0 &&
          Math.abs(dx * (q.y - p.y) - dy * (q.x - p.x)) <= 10 * distance(n, p)
        );
      };
      if (!facing(a, b) || !facing(b, a)) continue;
      const side = (p: Point, q: Point, r: Point) =>
        (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
      if (
        level.walls.some((w) => {
          const c = nodes.get(w.startNodeId)!,
            d = nodes.get(w.endNodeId)!;
          if (c === a || c === b || d === a || d === b) return false;
          return (
            Math.max(c.x, d.x) >= Math.min(a.x, b.x) &&
            Math.min(c.x, d.x) <= Math.max(a.x, b.x) &&
            Math.max(c.y, d.y) >= Math.min(a.y, b.y) &&
            Math.min(c.y, d.y) <= Math.max(a.y, b.y) &&
            side(a, b, c) * side(a, b, d) <= 0 &&
            side(c, d, a) * side(c, d, b) <= 0
          );
        })
      )
        continue;
      gaps.push({ a, b, length });
    }
  return gaps.sort((x, y) => x.length - y.length).slice(0, 3);
}
