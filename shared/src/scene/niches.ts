import {
  nicheError,
  type Level,
  type Opening,
  type Point,
  type Wall,
} from "../contracts/floorplan.js";
import type { SceneSurface } from "../contracts/scene.js";
import type { Pair, Polygon } from "./clipping.js";
import { triangulateSurface } from "./surfaces.js";

// CCW in the host's station/elevation plane. The arch rise is part of the height.
function profile(
  left: number,
  bottom: number,
  width: number,
  height: number,
  rise: number,
): Pair[] {
  const top = bottom + height,
    right = left + width;
  const ring: Pair[] = [
    [left, bottom],
    [right, bottom],
  ];
  if (!rise) return [...ring, [right, top], [left, top]];
  const half = width / 2;
  const radius = (half * half + rise * rise) / (2 * rise);
  const angle = 2 * Math.atan(rise / half);
  for (let i = 0; i <= 20; i++) {
    if (height === rise && (i === 0 || i === 20)) continue;
    const a = angle * (1 - i / 10);
    ring.push([
      left + half + radius * Math.sin(a),
      top - 2 * radius * Math.sin(a / 2) ** 2,
    ]);
  }
  return ring;
}

export function nicheGeometry(
  level: Level,
  frame: {
    wall: Wall;
    origin: Point;
    direction: Pair;
    halfWidth: number;
    height: number;
    length: number;
  },
  o: Opening,
) {
  const n = o.niche!;
  const holes: Polygon[] = [];
  const interior: Omit<SceneSurface, "meshId">[] = [];
  if (
    nicheError(o, frame.wall) ||
    o.offsetMm < 0 ||
    o.offsetMm + o.widthMm > frame.length + 1e-6 ||
    o.sillHeightMm + o.heightMm > frame.height + 1e-6
  )
    return { holes, interior };
  const [dx, dy] = frame.direction;
  const sign = n.side === "A" ? 1 : -1;
  const origin = frame.origin.x * dx + frame.origin.y * dy;
  const project = (x: number, y: number, depth: number) => ({
    x: frame.origin.x + dx * x - dy * sign * (frame.halfWidth - depth),
    y: level.elevationMm + y,
    z: frame.origin.y + dy * x + dx * sign * (frame.halfWidth - depth),
  });
  const fields = {
    name: "opening:" + o.id,
    metadata: { kind: "opening", id: o.id, levelId: level.id },
    material: "wall",
  } as const;
  const height = (o.heightMm - (n.count - 1) * n.spacingMm) / n.count;
  for (let i = 0; i < n.count; i++) {
    const ring = profile(
      o.offsetMm,
      o.sillHeightMm + i * (height + n.spacingMm),
      o.widthMm,
      height,
      n.archHeightMm,
    );
    // Wall side A runs opposite the centreline in the vertical clipping group.
    const mask = ring.map(([x, y]): Pair => [-sign * (origin + x), y]);
    holes.push([[...mask, mask[0]!]]);
    const back = triangulateSurface(
      fields,
      [ring],
      ([x, y]) => project(x, y, n.depthMm),
      { x: -sign * dy, y: 0, z: sign * dx },
    );
    if (back) interior.push(back);
    for (const [j, [x, y]] of ring.entries()) {
      const [u, v] = ring[(j + 1) % ring.length]!;
      const reveal = triangulateSurface(
        fields,
        [
          [
            [0, 0],
            [1, 0],
            [1, n.depthMm],
            [0, n.depthMm],
          ],
        ],
        ([t, depth]) => project(x + t * (u - x), y + t * (v - y), depth),
        { x: dx * (y - v), y: u - x, z: dy * (y - v) },
      );
      if (reveal) interior.push(reveal);
    }
  }
  return { holes, interior };
}
