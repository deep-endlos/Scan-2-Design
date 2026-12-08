import { expect, it } from "vitest";
import { toCadPlanCamera, toCadSourceCamera } from "@scan-design/shared";
import {
  cadPlanForCamera,
  cameraForCadPlan,
  planToScreen,
  zoomAt,
} from "./coordinates";

it("registers an offset inch drawing in CSS pixels through pane resize and zoom", () => {
  const registration = {
    sourceId: "source",
    dxfSha256: "a".repeat(64),
    space: "model",
    measurement: { unit: "in", mmPerDrawingUnit: 25.4 },
  } as const;
  const source = { centerWcs: { x: -40, y: 100 }, drawingUnitsPerCssPixel: 2 };
  const metric = toCadPlanCamera(source, registration);
  const first = { width: 800, height: 500 };
  const resized = { width: 600, height: 900 };
  const marker = { x: -35 * 25.4, y: 92 * 25.4 };
  expect(
    planToScreen(metric.centerMm, cameraForCadPlan(metric, first)),
  ).toEqual({ x: 400, y: 250 });
  const placed = planToScreen(marker, cameraForCadPlan(metric, resized));
  expect(placed.x).toBeCloseTo(302.5);
  expect(placed.y).toBeCloseTo(454);
  const result = toCadSourceCamera(
    cadPlanForCamera(cameraForCadPlan(metric, resized), resized),
    registration,
  );
  expect(result.centerWcs.x).toBeCloseTo(source.centerWcs.x);
  expect(result.centerWcs.y).toBeCloseTo(source.centerWcs.y);
  expect(result.drawingUnitsPerCssPixel).toBeCloseTo(2);
  const zoomed = zoomAt(cameraForCadPlan(metric, resized), placed, 2);
  expect(planToScreen(marker, zoomed).x).toBeCloseTo(placed.x);
  expect(cadPlanForCamera(zoomed, resized).mmPerCssPixel).toBeCloseTo(25.4);
});
