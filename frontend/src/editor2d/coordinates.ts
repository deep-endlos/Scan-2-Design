import type {
  Bounds2d,
  CadPlanCamera,
  Point,
  Underlay,
} from "@scan-design/shared";

export interface Camera {
  x: number;
  y: number;
  scale: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export const distance = (a: Point, b: Point) =>
  Math.hypot(b.x - a.x, b.y - a.y);
export const positive = (value: number) => Number.isFinite(value) && value > 0;
export const flipY = ({ x, y }: Point): Point => ({ x, y: -y });

export function planToScreen(point: Point, camera: Camera): Point {
  const { x, y } = flipY(point);
  return { x: camera.x + x * camera.scale, y: camera.y + y * camera.scale };
}

export function screenToPlan(point: Point, camera: Camera): Point {
  return flipY({
    x: (point.x - camera.x) / camera.scale,
    y: (point.y - camera.y) / camera.scale,
  });
}

export function cameraForCadPlan(
  camera: CadPlanCamera,
  viewport: Viewport,
): Camera {
  const scale = 1 / camera.mmPerCssPixel;
  return {
    x: viewport.width / 2 - camera.centerMm.x * scale,
    y: viewport.height / 2 + camera.centerMm.y * scale,
    scale,
  };
}

export function cadPlanForCamera(
  camera: Camera,
  viewport: Viewport,
): CadPlanCamera {
  return {
    centerMm: screenToPlan(
      { x: viewport.width / 2, y: viewport.height / 2 },
      camera,
    ),
    mmPerCssPixel: 1 / camera.scale,
  };
}

export function boundsOf(points: readonly Point[]): Bounds2d | undefined {
  if (!points.length) return;
  const min = { x: Infinity, y: Infinity };
  const max = { x: -Infinity, y: -Infinity };
  for (const point of points) {
    min.x = Math.min(min.x, point.x);
    min.y = Math.min(min.y, point.y);
    max.x = Math.max(max.x, point.x);
    max.y = Math.max(max.y, point.y);
  }
  return { min, max };
}

export function fitPlan(
  { width, height }: Viewport,
  bounds?: Bounds2d,
  maxScale = 1,
): Camera {
  const { min, max } = bounds ?? {
    min: { x: -2500, y: -2500 },
    max: { x: 2500, y: 2500 },
  };
  const scale = Math.min(
    Math.max(1, width - 64) / (max.x - min.x || Number.EPSILON),
    Math.max(1, height - 64) / (max.y - min.y || Number.EPSILON),
    maxScale,
  );
  return {
    x: width / 2 - ((min.x + max.x) * scale) / 2,
    y: height / 2 + ((min.y + max.y) * scale) / 2,
    scale,
  };
}

export function zoomAt(camera: Camera, anchor: Point, factor: number): Camera {
  const scale = Math.max(0.000001, Math.min(8, camera.scale * factor));
  const point = screenToPlan(anchor, camera);
  return {
    x: anchor.x - point.x * scale,
    y: anchor.y + point.y * scale,
    scale,
  };
}

export function calibrationScale(
  a: Point,
  b: Point,
  realDistanceMm: number,
): number | undefined {
  const scale = realDistanceMm / distance(a, b);
  return positive(scale) ? scale : undefined;
}

/** Pixels are relative to the image's top-left and increase down the image. */
export function pixelToPlan(pixel: Point, underlay: Underlay): Point {
  const angle = (underlay.rotationDeg * Math.PI) / 180;
  const x = pixel.x * underlay.scale;
  const y = -pixel.y * underlay.scale;
  return {
    x: underlay.origin.x + x * Math.cos(angle) - y * Math.sin(angle),
    y: underlay.origin.y + x * Math.sin(angle) + y * Math.cos(angle),
  };
}

export function pointAlong(a: Point, b: Point, offset: number): Point {
  const ratio = offset / distance(a, b);
  return { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio };
}

const metres = new Intl.NumberFormat("en", { maximumFractionDigits: 3 });
const millimetres = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
export const dimensionLabel = (mm: number) =>
  mm >= 1000 ? `${metres.format(mm / 1000)} m` : `${millimetres.format(mm)} mm`;
