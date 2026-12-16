import { expect, it } from "vitest";
import { starterPlan, stairParts, floorHost } from "./studio.js";
import { validateFloorplan } from "./validation.js";
import { buildSceneModel } from "../scene/index.js";
import { sceneModelSchema } from "../contracts/scene.js";
import {
  parseFloorplanDocument,
  type PlanFixture,
} from "../contracts/floorplan.js";

it.each(["rectangle", "one-bedroom"] as const)(
  "publishes a valid %s starter",
  (starter) => {
    const doc = starterPlan(starter);
    expect(parseFloorplanDocument(doc).success).toBe(true);
    expect(
      validateFloorplan(doc, {
        stage: starter === "rectangle" ? "review" : "final",
      }).passed,
    ).toBe(true);
    expect(doc.levels[0]!.rooms.length).toBe(starter === "rectangle" ? 1 : 4);
  },
);
const fixture: PlanFixture = {
  id: "fixture_1",
  kind: "void",
  center: { x: 2500, y: 2800 },
  rotationDeg: 30,
  widthMm: 1200,
  depthMm: 2200,
  heightMm: 2500,
};
it("cuts only the floor and rejects overlaps and out-of-room cuts", () => {
  const doc = starterPlan("rectangle"),
    l = doc.levels[0]!;
  l.fixtures = [fixture];
  expect(floorHost(l, fixture)).toBe(l.rooms[0]);
  const scene = buildSceneModel(doc);
  const floor = scene.meshes.find((m) => m.material === "floor")!;
  expect(floor.geometry === "surface" && floor.holes?.length).toBe(1);
  expect(scene.meshes.find((m) => m.material === "ceiling")).not.toHaveProperty(
    "holes.0",
  );
  l.fixtures.push({ ...fixture, id: "fixture_2" });
  expect(validateFloorplan(doc, { stage: "review" }).passed).toBe(false);
  l.fixtures = [{ ...fixture, center: { x: 500, y: 700 } }];
  expect(validateFloorplan(doc, { stage: "review" }).issues[0]?.code).toBe(
    "INVALID_FLOOR_OPENING",
  );
});
it.each(["straight", "l-stair", "u-stair", "ramp", "steps", "round"] as const)(
  "renders pickable %s geometry",
  (kind) => {
    const doc = starterPlan("rectangle"),
      f = { ...fixture, kind };
    doc.levels[0]!.fixtures = [f];
    const scene = sceneModelSchema.parse(buildSceneModel(doc));
    const parts = scene.meshes.filter((m) => m.metadata.id === fixture.id);
    expect(parts.length).toBeGreaterThan(1);
    if (kind !== "round" && kind !== "ramp")
      expect(Math.max(...stairParts(f).map((s) => s.h))).toBe(f.heightMm);
  },
);
it("projects bay glazing beyond its wall", () => {
  const doc = starterPlan("one-bedroom");
  const o = doc.levels[0]!.openings.find((x) => x.kind === "window")!;
  o.windowStyle = "bay";
  const meshes = buildSceneModel(doc).meshes.filter(
    (m) => m.metadata.id === o.id,
  );
  expect(meshes.filter((m) => m.material === "glass")).toHaveLength(3);
});

it("keeps a dragged room name position when rooms are recalculated", async () => {
  const { detectRooms } = await import("./index.js");
  const doc = starterPlan("rectangle");
  const level = doc.levels[0]!;
  const room = level.rooms[0]!;
  const labelPoint = { x: 1200, y: 900 };
  const next = detectRooms({
    ...level,
    rooms: [{ ...room, labelPoint }],
  });
  expect(next[0]).toMatchObject({ id: room.id, labelPoint });
  expect(parseFloorplanDocument({ ...doc, levels: [{ ...level, rooms: next }] }).success).toBe(true);
});
