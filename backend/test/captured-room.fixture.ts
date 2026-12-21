// A made-up 4 x 3 m room in the shape Apple's CapturedRoom encodes to.
import { randomUUID } from "node:crypto";

const FLOOR = -1.4;

/** Flat column-major transform of an upright surface running along x/z. */
function transform(a: [number, number], b: [number, number], y: number) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const [dx, dz] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const centre = [(a[0] + b[0]) / 2, y, (a[1] + b[1]) / 2];
  return [dx, 0, dz, 0, 0, 1, 0, 0, -dz, 0, dx, 0, ...centre, 1];
}

function surface(
  category: object,
  a: [number, number],
  b: [number, number],
  height: number,
  bottom = 0,
) {
  return {
    identifier: randomUUID().toUpperCase(),
    category,
    confidence: { high: {} },
    completedEdges: [],
    curve: null as object | null,
    dimensions: [Math.hypot(b[0] - a[0], b[1] - a[1]), height, 0],
    parentIdentifier: null as string | null,
    polygonCorners: [] as number[][],
    story: 0,
    transform: transform(a, b, FLOOR + bottom + height / 2),
  };
}

export function capturedRoom() {
  const corners: [number, number][] = [
    [0, 0],
    [4, 0],
    [4, -3],
    [0, -3],
  ];
  const walls = corners.map((a, i) =>
    surface({ wall: {} }, a, corners[(i + 1) % 4]!, 2.8),
  );
  // A beam lowers the last metre of the first wall by 15 cm.
  walls[0]!.polygonCorners = [
    [-2, 1.4, 0],
    [1, 1.4, 0],
    [1, 1.25, 0],
    [2, 1.25, 0],
    [2, -1.4, 0],
    [-2, -1.4, 0],
  ];
  const door = surface({ door: { isOpen: false } }, [0.5, 0], [1.4, 0], 2.1);
  door.parentIdentifier = walls[0]!.identifier;
  const window = surface({ window: {} }, [4, -1], [4, -2.2], 1, 1);
  window.parentIdentifier = walls[1]!.identifier;
  return { walls, doors: [door], windows: [window], openings: [] };
}
