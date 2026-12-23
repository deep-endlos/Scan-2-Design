import { expect, it } from "vitest";
import type { PlacedItem } from "../contracts/catalogue.js";
import { itemFootprint, placementIssue } from "./placement.js";
import { starterPlan } from "./studio.js";

const level = starterPlan("one-bedroom").levels[0]!;
const size = { widthMm: 400, depthMm: 800, heightMm: 600 };
const at = (x: number, y: number, rotationDeg = 0): PlacedItem => ({
  id: "item_1",
  levelId: level.id,
  assetId: "table",
  revision: 1,
  x,
  y,
  rotationDeg,
});
const round = (points: { x: number; y: number }[]) =>
  points.map((p) => [Math.round(p.x), Math.round(p.y)]);

it("turns the footprint counter-clockwise about its centre", () => {
  expect(round(itemFootprint(at(1000, 1000), size))).toEqual([
    [800, 600],
    [1200, 600],
    [1200, 1400],
    [800, 1400],
  ]);
  // The front left corner moves to the front right after a quarter turn.
  expect(round(itemFootprint(at(1000, 1000, 90), size))[0]).toEqual([
    1400, 800,
  ]);
});
it("accepts a flush position and reports walls and the outside", () => {
  const inner = level.rooms.find((r) => r.type === "living")!.polygon;
  const x = Math.min(...inner.map((p) => p.x)),
    y = Math.min(...inner.map((p) => p.y));
  const flush = at(x + 200, y + 400);
  expect(placementIssue(level, flush, size, [])).toBeUndefined();
  expect(
    placementIssue(level, { ...flush, x: flush.x - 20 }, size, []),
  ).toMatch("wall");
  // Fits only while its long side runs along the wall.
  expect(
    placementIssue(level, { ...flush, rotationDeg: 90 }, size, []),
  ).toMatch("wall");
  expect(placementIssue(level, at(-5000, 0), size, [])).toMatch("outside");
});
it("reports overlapping furniture but not neighbours or itself", () => {
  const a = at(2000, 2000);
  const other = (x: number, y = 2000) => [
    { item: { ...at(x, y), id: "item_2" }, size },
  ];
  expect(placementIssue(level, a, size, [{ item: a, size }])).toBeUndefined();
  expect(placementIssue(level, a, size, other(2400))).toBeUndefined();
  expect(placementIssue(level, a, size, other(2300))).toMatch("furniture");
  expect(placementIssue(level, a, size, other(2000))).toMatch("furniture");
});
