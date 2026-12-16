import { createElement, useLayoutEffect, useRef } from "react";
import type { Point } from "@scan-design/shared";
// Read-only upload previews are independent of the architectural editor.
export function PreviewCanvas({
  width,
  height,
  paint,
  onPick,
}: {
  width: number;
  height: number;
  paint: (ctx: CanvasRenderingContext2D) => void;
  onPick?: (p: Point) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    ctx.reset();
    ctx.scale(devicePixelRatio, devicePixelRatio);
    paint(ctx);
  });
  return createElement("canvas", {
    ref,
    width: width * devicePixelRatio,
    height: height * devicePixelRatio,
    style: { width, height },
    onClick: (e: React.MouseEvent<HTMLCanvasElement>) => {
      const r = e.currentTarget.getBoundingClientRect();
      onPick?.({ x: e.clientX - r.left, y: e.clientY - r.top });
    },
  });
}
