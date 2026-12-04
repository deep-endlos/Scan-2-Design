import type { Point } from "../contracts/floorplan.js";

export const EPSILON = 1e-7;

export const subtract = (a: Point, b: Point): Point => ({
  x: a.x - b.x,
  y: a.y - b.y,
});
export const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;
export const cross = (a: Point, b: Point): number => a.x * b.y - a.y * b.x;
export const distance = (a: Point, b: Point): number =>
  Math.hypot(a.x - b.x, a.y - b.y);
export const along = (p: Point, direction: Point, t: number): Point => ({
  x: p.x + direction.x * t,
  y: p.y + direction.y * t,
});
export const unit = (a: Point, b: Point): Point => {
  const length = distance(a, b);
  return { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
};
export const left = (direction: Point): Point => ({
  x: -direction.y,
  y: direction.x,
});
export const comparePoint = (a: Point, b: Point): number =>
  a.x - b.x || a.y - b.y;
export const compareId = (a: string, b: string): number =>
  a < b ? -1 : Number(a > b);

export function lineParameters(a: Point, u: Point, b: Point, v: Point) {
  const determinant = cross(u, v);
  if (Math.abs(determinant) <= EPSILON) return undefined;
  const delta = subtract(b, a);
  return { t: cross(delta, v) / determinant, s: cross(delta, u) / determinant };
}

export function signedArea(ring: readonly Point[]): number {
  const origin = ring[0];
  if (!origin) return 0;
  let twiceArea = 0;
  for (let i = 1; i + 1 < ring.length; i++)
    twiceArea += cross(
      subtract(ring[i]!, origin),
      subtract(ring[i + 1]!, origin),
    );
  return twiceArea / 2;
}

export function strictlyInside(point: Point, ring: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const direction = unit(a, b);
    const delta = subtract(point, a);
    const t = dot(delta, direction);
    if (
      Math.abs(cross(direction, delta)) <= EPSILON &&
      t >= -EPSILON &&
      t <= distance(a, b) + EPSILON
    )
      return false;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < a.x + ((point.y - a.y) * (b.x - a.x)) / (b.y - a.y)
    )
      inside = !inside;
  }
  return inside;
}

export function bounds(points: readonly Point[]) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const { x, y } of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

export function simplifyRing(points: readonly Point[]): Point[] {
  const ring = points.filter(
    (point, index) =>
      distance(point, points[(index + 1) % points.length]!) > EPSILON,
  );
  return ring.filter((point, index) => {
    const incoming = unit(ring.at(index - 1)!, point);
    const outgoing = unit(point, ring[(index + 1) % ring.length]!);
    return (
      Math.abs(cross(incoming, outgoing)) > EPSILON ||
      dot(incoming, outgoing) < 0
    );
  });
}

export function isSimpleRing(ring: readonly Point[]): boolean {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const length = distance(a, b);
    const u = unit(a, b);
    for (let j = i + 2; j < ring.length; j++) {
      if (i === 0 && j === ring.length - 1) continue;
      const c = ring[j]!;
      const d = ring[(j + 1) % ring.length]!;
      const v = unit(c, d);
      const intersection = lineParameters(a, u, c, v);
      if (intersection) {
        const { t, s } = intersection;
        if (
          t >= -EPSILON &&
          t <= length + EPSILON &&
          s >= -EPSILON &&
          s <= distance(c, d) + EPSILON
        )
          return false;
      } else if (Math.abs(cross(u, subtract(c, a))) <= EPSILON) {
        const start = dot(subtract(c, a), u);
        const end = dot(subtract(d, a), u);
        if (
          Math.min(length, Math.max(start, end)) >=
          Math.max(0, Math.min(start, end)) - EPSILON
        )
          return false;
      }
    }
  }
  return true;
}

export function stableId(prefix: string, key: readonly unknown[]): string {
  // Two independently seeded 32-bit hashes keep generated IDs short and portable.
  const input = JSON.stringify(key);
  let first = 2166136261;
  let second = 0x9e3779b9;
  for (let index = 0; index < input.length; index++) {
    first = Math.imul(first ^ input.charCodeAt(index), 16777619);
    second = Math.imul(second ^ input.charCodeAt(index), 1597334677);
  }
  return (
    prefix +
    (first >>> 0).toString(36).padStart(7, "0") +
    (second >>> 0).toString(36).padStart(7, "0")
  );
}
