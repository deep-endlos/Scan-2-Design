import { expect, it } from "vitest";
import type { PlacedItem } from "../contracts/catalogue.js";
import {
  boundaryIssue,
  clearances,
  fitItem,
  itemFootprint,
  placementIssue,
  resizeItem,
  type ItemKind,
} from "./placement.js";
import { starterPlan } from "./studio.js";

const level = starterPlan("one-bedroom").levels[0]!;
const size: ItemKind = {
  dimensions: { widthMm: 400, depthMm: 800, heightMm: 600, estimated: false },
};
const mirror: ItemKind = {
  dimensions: { widthMm: 600, depthMm: 30, heightMm: 800, estimated: false },
  mount: "wall",
  mountHeightMm: 1000,
  resize: { widthMm: [300, 5000], heightMm: [300, 2400] },
};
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
    { item: { ...at(x, y), id: "item_2" }, kind: size },
  ];
  expect(
    placementIssue(level, a, size, [{ item: a, kind: size }]),
  ).toBeUndefined();
  expect(placementIssue(level, a, size, other(2400))).toBeUndefined();
  expect(placementIssue(level, a, size, other(2300))).toMatch("furniture");
  expect(placementIssue(level, a, size, other(2000))).toMatch("furniture");
});

const living = level.rooms.find((r) => r.type === "living")!.polygon;
const x0 = Math.min(...living.map((p) => p.x)),
  y0 = Math.min(...living.map((p) => p.y));

it("keeps furniture inside the walls wherever it is dragged", () => {
  // Past the lower left corner it ends up flush in that corner.
  const { item } = fitItem(level, at(x0 - 90, y0 - 60), size, [])!;
  expect([item.x, item.y]).toEqual([x0 + 200, y0 + 400]);
  // A legal place is left alone.
  const free = at(x0 + 1203, y0 + 1407);
  expect(fitItem(level, free, size, [])!.item).toEqual(free);
  const big = {
    dimensions: { ...size.dimensions, widthMm: 90000, depthMm: 90000 },
  };
  expect(fitItem(level, free, big, [])).toBeUndefined();
  for (let i = 0; i < 1500; i++) {
    const wanted = at(
      ((i * 7919) % 14000) - 2000,
      ((i * 6271) % 12000) - 2000,
      (i * 37) % 360,
    );
    const snapMm = i % 2 ? 120 : 0;
    const fit = fitItem(level, wanted, size, [], { snapMm })!;
    expect(boundaryIssue(level, fit.item, size)).toBeUndefined();
  }
});
it("snaps to walls and turns the back to them", () => {
  const near = at(x0 + 280, y0 + 1500, 180);
  expect(fitItem(level, near, size, [])!.item.x).toBe(near.x);
  const flush = fitItem(level, near, size, [], { snapMm: 120 })!;
  expect(flush.item.x).toBe(x0 + 200);
  expect(flush.guides[0]!.kind).toBe("wall");
  const placed = fitItem(level, near, size, [], { snapMm: 120, turn: "back" })!;
  // The left wall is behind it, so the front faces right.
  expect(placed.item).toMatchObject({ x: x0 + 400, rotationDeg: 90 });
  const tilted = { ...near, rotationDeg: 190 };
  expect(
    fitItem(level, tilted, size, [], { snapMm: 120, turn: "align" })!.item,
  ).toMatchObject({ x: x0 + 200, rotationDeg: 180 });
});
it("lines furniture up with its neighbours", () => {
  const others = [
    { item: { ...at(x0 + 1500, y0 + 1500), id: "item_2" }, kind: size },
  ];
  const beside = fitItem(level, at(x0 + 1960, y0 + 1530), size, others, {
    snapMm: 100,
  })!;
  expect(beside.item.x).toBe(x0 + 1900);
  expect(placementIssue(level, beside.item, size, others)).toBeUndefined();
});
it("moves along one axis without leaving the room", () => {
  const from = at(x0 + 600, y0 + 1500);
  const { item } = fitItem(level, { ...from, x: from.x - 9000 }, size, [], {
    axis: { dir: { x: 1, y: 0 }, from },
  })!;
  expect([item.x, item.y]).toEqual([x0 + 200, from.y]);
});
it("hangs wall items on the nearest free wall", () => {
  for (let i = 0; i < 300; i++) {
    const fit = fitItem(
      level,
      {
        ...at(((i * 7919) % 14000) - 2000, ((i * 6271) % 12000) - 2000),
        elevationMm: (i * 131) % 4000,
      },
      mirror,
      [],
      { snapMm: 100 },
    )!;
    expect(boundaryIssue(level, fit.item, mirror)).toBeUndefined();
  }
  expect(boundaryIssue(level, at(x0 + 1500, y0 + 1500), mirror)).toMatch(
    "hang on a wall",
  );
  // The front looks into the room.
  const left = fitItem(level, at(x0 + 50, y0 + 1500), mirror, [])!.item;
  expect(left).toMatchObject({
    x: x0 + 15,
    rotationDeg: 90,
    elevationMm: 1000,
  });
});
it("resizes only what the asset allows and stops at the limits", () => {
  const table = at(x0 + 200, y0 + 400);
  const wide = { axis: "widthMm", side: 1 } as const;
  expect(resizeItem(level, table, size, wide, 900)).toBe(table);
  const item = fitItem(level, at(x0 + 50, y0 + 1500), mirror, [])!.item;
  // Its right side already touches the window.
  expect(resizeItem(level, item, mirror, wide, 90000)).toBe(item);
  const grown = resizeItem(
    level,
    item,
    mirror,
    { axis: "widthMm", side: -1 },
    90000,
  );
  expect(grown.size!.widthMm).toBeGreaterThan(600);
  expect(boundaryIssue(level, grown, mirror)).toBeUndefined();
  // Pulling the lower edge keeps the top where it is.
  const taller = resizeItem(
    level,
    item,
    mirror,
    { axis: "heightMm", side: -1 },
    1000,
  );
  expect(taller).toMatchObject({ elevationMm: 800, size: { heightMm: 1000 } });
  const top = resizeItem(
    level,
    item,
    mirror,
    { axis: "heightMm", side: 1 },
    9e3,
  );
  expect(1000 + top.size!.heightMm).toBeLessThanOrEqual(level.ceilingHeightMm!);
});
it("measures the free space on every side", () => {
  const gaps = clearances(level, at(x0 + 700, y0 + 900), size);
  expect(gaps.map((g) => g.mm)).toContain(500);
  expect(gaps).toHaveLength(4);
});
it("stays in one room when asked to", () => {
  const from = at(x0 + 1000, y0 + 1000);
  const x1 = Math.max(...living.map((p) => p.x)),
    y1 = Math.max(...living.map((p) => p.y));
  for (const kind of [size, mirror])
    for (let i = 0; i < 400; i++) {
      const wanted = at(
        ((i * 7919) % 14000) - 2000,
        ((i * 6271) % 12000) - 2000,
        (i * 37) % 360,
      );
      const { item } = fitItem(level, wanted, kind, [], {
        snapMm: 120,
        turn: i % 2 ? "align" : "back",
        within: from,
      })!;
      expect(boundaryIssue(level, item, kind)).toBeUndefined();
      expect(item.x > x0 && item.x < x1 && item.y > y0 && item.y < y1).toBe(
        true,
      );
    }
  // Without it, the same drag reaches the next room.
  const away = at(x1 + 1500, y0 + 1000);
  expect(fitItem(level, away, size, [])!.item.x).toBeGreaterThan(x1);
  expect(fitItem(level, away, size, [], { within: from })!.item.x).toBeLessThan(
    x1,
  );
});
