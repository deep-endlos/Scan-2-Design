import type { Level } from "@scan-design/shared";

// Use even-odd scanlines so labels stay in concave rooms and outside holes.
export function roomLabelPosition(
  room: Pick<Level["rooms"][number], "polygon" | "holes">,
  min: number,
  max: number,
) {
  let best: { x: number; y: number; width: number } | undefined;
  for (const fraction of [0.5, 0.35, 0.65, 0.2, 0.8]) {
    const y = min + (max - min) * fraction;
    const hits: number[] = [];
    for (const ring of [room.polygon, ...(room.holes ?? [])]) {
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        if (a.y > y !== b.y > y)
          hits.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
      });
    }
    hits.sort((a, b) => a - b);
    for (let i = 1; i < hits.length; i += 2) {
      const left = hits[i - 1]!,
        right = hits[i]!;
      if (!best || right - left > best.width * 1.1)
        best = { x: (left + right) / 2, y, width: right - left };
    }
  }
  return best;
}
