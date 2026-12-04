import { useState } from "react";
import type { KonvaEventObject } from "konva/lib/Node";
import { Circle, Image, Layer, Line, Stage, Text } from "./canvasPrimitives";
import {
  calibrateSourceRequestSchema,
  type CalibrateSourceRequest,
  type Point,
  type RasterInfo,
} from "@scan-design/shared";
import {
  calibrationScale,
  fitPlan,
  planToScreen,
  screenToPlan,
} from "./coordinates";
import { numberValue } from "./Inspector";
import { useRasterImage, useViewportWidth } from "./PlanCanvas";
import "./editor.css";

export interface RasterCalibrationProps {
  raster: Pick<RasterInfo, "widthPx" | "heightPx">;
  underlayUrl: string;
  onCalibrate: (request: CalibrateSourceRequest) => void;
  busy?: boolean;
  error?: string;
}

export function RasterCalibration({
  raster,
  underlayUrl,
  onCalibrate,
  busy,
  error,
}: RasterCalibrationProps) {
  const { container, width } = useViewportWidth();
  const { image, failed } = useRasterImage(underlayUrl);
  const { widthPx, heightPx } = raster;
  const height = 360;
  const camera = fitPlan(
    { width, height },
    { min: { x: 0, y: -heightPx }, max: { x: widthPx, y: 0 } },
  );
  const [points, setPoints] = useState<[Point | null, Point | null]>([
    null,
    null,
  ]);
  const [active, setActive] = useState<0 | 1>(0);
  const [distanceMm, setDistanceMm] = useState("");
  const [a, b] = points;
  const inBounds = (point: Point) =>
    point.x >= 0 && point.y >= 0 && point.x < widthPx && point.y < heightPx;
  const scale =
    a && b && inBounds(a) && inBounds(b)
      ? calibrationScale(a, b, numberValue(distanceMm))
      : undefined;
  const toScreen = (pixel: Point) =>
    planToScreen({ x: pixel.x, y: -pixel.y }, camera);
  const screenPoints = points.map((point) =>
    point && inBounds(point) ? toScreen(point) : null,
  );
  const [first, second] = screenPoints;

  function setPoint(index: 0 | 1, point: Point) {
    setPoints(([a, b]) => (index === 0 ? [point, b] : [a, point]));
  }

  return (
    <section className="sd2d-source" aria-label="Raster calibration">
      <p>
        Choose two points on the image and enter the real-world distance between
        them.
      </p>
      <div
        ref={container}
        className="sd2d-canvas"
        style={{ height }}
        aria-label="Calibration image"
      >
        {width > 0 && image && (
          <Stage
            width={width}
            height={height}
            onClick={pickFromCanvas}
            onTap={pickFromCanvas}
          >
            <Layer listening={false}>
              <Image
                image={image}
                x={camera.x}
                y={camera.y}
                width={widthPx * camera.scale}
                height={heightPx * camera.scale}
              />
              {first && second && (
                <Line
                  points={[first.x, first.y, second.x, second.y]}
                  stroke="#087e85"
                  strokeWidth={2}
                />
              )}
              {screenPoints.map(
                (point, index) =>
                  point && (
                    <Circle
                      key={index}
                      {...point}
                      radius={6}
                      stroke="white"
                      strokeWidth={2}
                      fill={index === 0 ? "#087e85" : "#b95530"}
                    />
                  ),
              )}
              {screenPoints.map(
                (point, index) =>
                  point && (
                    <Text
                      key={index}
                      x={point.x + 9}
                      y={point.y - 13}
                      text={index === 0 ? "A" : "B"}
                      fontSize={16}
                      fontStyle="bold"
                      fill="#182e3c"
                    />
                  ),
              )}
            </Layer>
          </Stage>
        )}
        {!image && !failed && <p role="status">Loading calibration image…</p>}
      </div>
      {failed && <p role="alert">The calibration image could not be loaded.</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!scale || !a || !b || busy) return;
          const result = calibrateSourceRequestSchema.safeParse({
            pointA: a,
            pointB: b,
            realDistanceMm: numberValue(distanceMm),
          });
          if (result.success) onCalibrate(result.data);
        }}
      >
        <fieldset disabled={busy}>
          <legend>Scale reference</legend>
          <div className="sd2d-calibration-points">
            {([0, 1] as const).map((index) => {
              const label = index === 0 ? "A" : "B";
              const point = points[index];
              return (
                <div key={index}>
                  <button
                    type="button"
                    aria-pressed={active === index}
                    onClick={() => setActive(index)}
                  >
                    Pick point {label}
                  </button>
                  <div className="sd2d-fields">
                    {(["x", "y"] as const).map((axis) => (
                      <label key={axis}>
                        {label} {axis.toUpperCase()} (px)
                        <input
                          type="number"
                          min="0"
                          max={axis === "x" ? widthPx : heightPx}
                          step="any"
                          value={
                            point && Number.isFinite(point[axis])
                              ? point[axis]
                              : ""
                          }
                          onChange={(event) =>
                            setPoint(index, {
                              ...(point ?? { x: NaN, y: NaN }),
                              [axis]: numberValue(event.currentTarget.value),
                            })
                          }
                        />
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          <label>
            Real distance (mm)
            <input
              type="number"
              min="0"
              step="any"
              value={distanceMm}
              onChange={(event) => setDistanceMm(event.currentTarget.value)}
              required
            />
          </label>
          <output
            className="sd2d-scale"
            aria-label="Scale preview"
            aria-live="polite"
          >
            {scale
              ? `1 px = ${Number(scale.toPrecision(6))} mm`
              : "A scale needs two distinct points and a positive distance."}
          </output>
          <button type="submit" disabled={!scale}>
            {busy ? "Saving scale…" : "Apply scale"}
          </button>
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
    </section>
  );

  function pickFromCanvas(event: KonvaEventObject<Event>) {
    if (busy) return;
    const pointer = event.target.getStage()?.getPointerPosition();
    if (!pointer) return;
    const position = screenToPlan(pointer, camera);
    const point = { x: Math.round(position.x), y: Math.round(-position.y) };
    if (!inBounds(point)) return;
    setPoint(active, point);
    setActive(active === 0 ? 1 : 0);
  }
}
