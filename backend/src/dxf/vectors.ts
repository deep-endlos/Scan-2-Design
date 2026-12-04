import type { Point } from "@scan-design/shared";

export const add = (a: Point, b: Point): Point => ({
  x: a.x + b.x,
  y: a.y + b.y,
});
export const subtract = (a: Point, b: Point): Point => ({
  x: a.x - b.x,
  y: a.y - b.y,
});
export const scale = (a: Point, factor: number): Point => ({
  x: a.x * factor,
  y: a.y * factor,
});
export const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;
export const cross = (a: Point, b: Point): number => a.x * b.y - a.y * b.x;
export const distance = (a: Point, b: Point): number =>
  Math.hypot(a.x - b.x, a.y - b.y);
export const normal = (a: Point): Point => ({ x: -a.y, y: a.x });
export const comparePoints = (a: Point, b: Point): number =>
  a.x - b.x || a.y - b.y;

export function axis(a: Point, b: Point) {
  const length = distance(a, b);
  const direction = scale(subtract(b, a), 1 / length);
  const perpendicular = normal(direction);
  return {
    length,
    direction,
    along: (point: Point) => dot(subtract(point, a), direction),
    across: (point: Point) => dot(subtract(point, a), perpendicular),
    at: (offset: number, lateral = 0) =>
      add(a, add(scale(direction, offset), scale(perpendicular, lateral))),
  };
}
