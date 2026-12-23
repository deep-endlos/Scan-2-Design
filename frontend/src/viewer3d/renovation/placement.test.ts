import { expect, test } from "vitest";
import type { SceneMesh, SceneModel } from "@scan-design/shared/contracts";
import { placeWorker } from "./placement";
import type { Renovation } from "./config";

const levelId = "level_a";
const asset = {} as Renovation["asset"];
function surface(
  metadata: SceneMesh["metadata"],
  outer: [number, number, number][],
  material: SceneMesh["material"],
): SceneMesh {
  const meshId = metadata.id + outer.join();
  return {
    geometry: "surface",
    meshId,
    name: meshId,
    metadata,
    material,
    outer: outer.map(([x, y, z]) => ({ x, y, z })),
    triangles: outer.slice(2).flatMap((_, i) => [0, i + 1, i + 2]),
  };
}
const floor = (points: [number, number][], id = "room_a") =>
  surface(
    { kind: "floor", id, levelId },
    points.map(([x, z]) => [x, 0, z]),
    "floor",
  );
/** A wall face on z = 0 that looks towards +z. */
const wall = surface(
  { kind: "wall", id: "wall_a", side: "A", levelId },
  [
    [0, 0, 0],
    [3000, 0, 0],
    [3000, 2700, 0],
    [0, 2700, 0],
  ],
  "wall",
);
const model = (...meshes: SceneMesh[]): SceneModel => ({
  schemaVersion: 1,
  units: "mm",
  levels: [{ id: levelId, index: 0, elevationMm: 0 }],
  meshes,
  bounds: null,
});
const room = (w: number, d: number) =>
  floor([
    [0, 0],
    [w, 0],
    [w, d],
    [0, d],
  ]);
const onWall: Renovation = {
  levelId,
  asset,
  target: { wallId: "wall_a", side: "A" },
};
const onFloor: Renovation = { levelId, asset, target: { roomId: "room_a" } };
const column = (x: number, z: number, size: number): SceneMesh => ({
  geometry: "box",
  meshId: "column",
  name: "column",
  metadata: { kind: "column", id: "column_a", levelId },
  material: "column",
  center: { x, y: 1350, z },
  size: { x: size, y: 2700, z: size },
  yawDeg: 0,
});

test("stands inside the room, facing the wall", () => {
  const p = placeWorker(model(room(3000, 3000), wall), onWall, 0.44)!;
  expect(p.at[1]).toBeCloseTo(0.44);
  expect(p.at[0]).toBeCloseTo(1.5, 0);
  expect(p.facing[1]).toBeCloseTo(-1);
});
test("moves along the wall to avoid a column", () => {
  const p = placeWorker(
    model(room(3000, 3000), wall, column(1500, 400, 600)),
    onWall,
    0.44,
  )!;
  expect(Math.abs(p.at[0] - 1.5)).toBeGreaterThan(0.5);
});
test("skips faces outside every room and spaces that are too small", () => {
  expect(placeWorker(model(wall), onWall, 0.44)).toBeUndefined();
  expect(
    placeWorker(model(room(3000, 500), wall), onWall, 0.44),
  ).toBeUndefined();
  expect(placeWorker(model(room(500, 500)), onFloor, 0.44)).toBeUndefined();
});
test("stays inside an L-shaped room and ignores small threshold pieces", () => {
  const threshold = floor([
    [0, 5000],
    [900, 5000],
    [900, 5100],
    [0, 5100],
  ]);
  const shape = floor([
    [0, 0],
    [5000, 0],
    [5000, 900],
    [900, 900],
    [900, 5000],
    [0, 5000],
  ]);
  const { at } = placeWorker(model(threshold, shape), onFloor, 0.44)!;
  expect(at[0] < 0.9 || at[1] < 0.9).toBe(true);
  expect(Math.min(...at)).toBeGreaterThan(0.26);
});
test("keeps out of the viewer's face", () => {
  const p = placeWorker(model(room(3000, 3000), wall), onWall, 0.44, {
    x: 1.5,
    y: 1.6,
    z: 0.8,
  })!;
  expect(Math.hypot(p.at[0] - 1.5, p.at[1] - 0.8)).toBeGreaterThan(0.79);
});
test("stands where a walking viewer is looking", () => {
  const eye = { x: 0.5, y: 1.6, z: 2.5 };
  const at = (dx: number, dz: number) =>
    placeWorker(model(room(6000, 5000)), onFloor, 0.44, { ...eye, dx, dz })!.at;
  expect(at(1, 0)[0]).toBeGreaterThan(1.8);
  expect(at(0.3, -1)[1]).toBeLessThan(1.3);
});
test("keeps clear of placed furniture", () => {
  const table = [
    { x: 1100, y: 0 },
    { x: 1900, y: 0 },
    { x: 1900, y: 800 },
    { x: 1100, y: 800 },
  ];
  const p = placeWorker(
    model(room(3000, 3000), wall),
    onWall,
    0.44,
    undefined,
    [table],
  )!;
  expect(Math.abs(p.at[0] - 1.5)).toBeGreaterThan(0.65);
});
/** A wall that is almost all doorway, leaving a strip at its left end. */
const strip = (width: number) =>
  surface(
    { kind: "wall", id: "wall_a", side: "A", levelId },
    [
      [0, 0, 0],
      [width, 0, 0],
      [width, 2700, 0],
      [0, 2700, 0],
    ],
    "wall",
  );
test("turns towards a narrow strip between a column and a doorway", () => {
  const p = placeWorker(
    model(room(3000, 3000), strip(60), column(-300, 0, 600)),
    onWall,
    0.44,
  )!;
  // The tool still lands on the strip.
  expect(p.at[0] + p.facing[0] * 0.44).toBeCloseTo(0.03);
  expect(p.at[1] + p.facing[1] * 0.44).toBeCloseTo(0);
  expect(p.facing[0]).toBeLessThan(-0.3);
});
test("works on a free side of a column, also when it is turned", () => {
  const onColumn = { levelId, asset, target: { columnId: "column_a" } };
  // Its back and left are against the walls.
  const p = placeWorker(
    model(room(3000, 3000), column(300, 300, 600)),
    onColumn,
    0.44,
  )!;
  expect(Math.max(...p.at)).toBeCloseTo(1.04);
  const turned = { ...column(1500, 1500, 600), yawDeg: 45 } as SceneMesh;
  const q = placeWorker(model(room(3000, 3000), turned), onColumn, 0.44)!;
  expect(Math.hypot(q.at[0] - 1.5, q.at[1] - 1.5)).toBeCloseTo(0.74);
});
