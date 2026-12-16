import { describe, expect, it, vi } from "vitest";
import {
  assertFloorplanIntegrity,
  floorplanDocumentSchema,
  type Level,
  type Room,
  type StructuralElement,
} from "@scan-design/shared";
import { floorplanFixtures } from "@scan-design/shared/fixtures";
import {
  applyEditorCommand,
  newOpening,
  wallEndpoint,
  type EditorCommand,
  type EditorGeometry,
} from "./commands";
import {
  calibrationScale,
  distance,
  fitPlan,
  pixelToPlan,
  planToScreen,
  screenToPlan,
  zoomAt,
} from "./coordinates";

function setup() {
  let document = structuredClone(floorplanFixtures["with-columns"]);
  const detectRooms = vi.fn((level: Level): Room[] =>
    level.rooms.filter((room) =>
      room.boundaryWallIds.every((id) =>
        level.walls.some((wall) => wall.id === id),
      ),
    ),
  );
  const geometry: EditorGeometry = { detectRooms };
  const level = () => document.levels[0]!;
  function execute(command: EditorCommand) {
    const base = document;
    const before = structuredClone(base);
    const result = applyEditorCommand(document, level().id, command, geometry);
    document = result.document;
    expect(base).toEqual(before);
    assertFloorplanIntegrity(document);
    expect(floorplanDocumentSchema.safeParse(document).success).toBe(true);
    return result;
  }
  return { level, execute, geometry, detectRooms };
}

describe("editor commands", () => {
  it("edits a whole arc from any chord and retains shared ends on delete", () => {
    const { level, execute, detectRooms } = setup();
    const points = Array.from({ length: 25 }, (_, i) => ({
      id: "arc_node_" + i,
      x: 30000 + 10000 * Math.cos((i * Math.PI) / 24),
      y: 30000 + 10000 * Math.sin((i * Math.PI) / 24),
    }));
    const straight = { id: "tail", x: 40000, y: 25000 };
    const walls = [straight, ...points.slice(0, -1)].map((node, i) => ({
      ...level().walls[0]!,
      id: "arc_wall_" + i,
      startNodeId: node.id,
      endNodeId: points[i]!.id,
    }));
    const original = structuredClone(level());
    level().nodes.push(straight, ...points);
    level().walls.push(...walls);
    level().openings.push({
      id: "arc_door", wallId: "arc_wall_17", kind: "door",
      offsetMm: 50, widthMm: 900, heightMm: 2000, sillHeightMm: 0,
    });
    execute({ type: "wall-thickness", id: "arc_wall_12", thicknessMm: 237 });
    expect(level().walls.slice(-24).every((w) => w.thicknessMm === 237)).toBe(true);
    execute({ type: "delete", selection: { type: "wall", id: "arc_wall_23" } });
    expect(level().walls).toEqual([...original.walls, walls[0]]);
    expect(level().nodes).toEqual([...original.nodes, straight, points[0]]);
    expect(level().openings).toEqual(original.openings);
    expect(detectRooms).toHaveBeenCalledTimes(2);
  });

  it("moves a group of nodes as one edit checked on the final shape", () => {
    const { level, execute, detectRooms } = setup();
    const wall = level().walls.find(({ id }) =>
      level().openings.some((opening) => opening.wallId === id),
    )!;
    const [a, b] = [wall.startNodeId, wall.endNodeId].map(
      (id) => level().nodes.find((node) => node.id === id)!,
    );
    const shift = { x: 37, y: -21 };
    const calls = detectRooms.mock.calls.length;
    expect(
      execute({
        type: "move-nodes",
        moves: [a!, b!].map(({ id, x, y }) => ({
          id,
          point: { x: x + shift.x, y: y + shift.y },
        })),
      }).error,
    ).toBeUndefined();
    for (const [before, id] of [
      [a!, a!.id],
      [b!, b!.id],
    ] as const) {
      const after = level().nodes.find((node) => node.id === id)!;
      expect(after.x).toBe(before.x + shift.x);
      expect(after.y).toBe(before.y + shift.y);
    }
    expect(detectRooms.mock.calls.length).toBe(calls + 1);
    // Collapsing the hosting wall is still refused as a whole.
    const result = execute({
      type: "move-nodes",
      moves: [{ id: b!.id, point: { x: a!.x + shift.x, y: a!.y + shift.y } }],
    });
    expect(result.error).toBeDefined();
  });
  it("snaps walls to existing nodes, follows node motion, changes thickness, and removes dependent geometry", () => {
    const { level, execute, detectRooms } = setup();
    const start = level().nodes[0]!;
    const room = level().rooms[0]!;
    const existingWall = level().walls.find((wall) =>
      room.boundaryWallIds.includes(wall.id),
    )!;
    const originalOpening = level().openings.find(
      ({ wallId }) => wallId === existingWall.id,
    );

    expect(
      execute({
        type: "add-wall",
        a: { x: start.x - 2, y: start.y },
        b: { x: start.x - 2000, y: start.y },
        source: "draw",
        id: "wall_added",
        endIds: ["node_unused", "node_added"],
      }).error,
    ).toBeUndefined();
    expect(level().walls.at(-1)?.startNodeId).toBe(start.id);
    expect(level().nodes.some(({ id }) => id === "node_unused")).toBe(false);
    expect(
      execute({
        type: "move-node",
        id: "node_added",
        point: { x: start.x - 1800, y: start.y + 300 },
      }).error,
    ).toBeUndefined();
    expect(level().nodes.at(-1)).toMatchObject({
      x: start.x - 1800,
      y: start.y + 300,
    });
    expect(level().walls.at(-1)?.endNodeId).toBe("node_added");
    expect(
      execute({ type: "wall-thickness", id: "wall_added", thicknessMm: 210 })
        .error,
    ).toBeUndefined();
    expect(level().walls.at(-1)?.thicknessMm).toBe(210);
    expect(
      execute({
        type: "delete",
        selection: { type: "wall", id: existingWall.id },
      }).error,
    ).toBeUndefined();
    expect(level().rooms.find(({ id }) => id === room.id)).toBeUndefined();
    if (originalOpening)
      expect(level().openings.some(({ id }) => id === originalOpening.id)).toBe(
        false,
      );
    expect(
      execute({ type: "delete", selection: { type: "node", id: "node_added" } })
        .error,
    ).toBeUndefined();
    expect(level().walls.some(({ id }) => id === "wall_added")).toBe(false);
    expect(detectRooms).toHaveBeenCalledTimes(5);
  });

  it("accepts opening corrections and rejects overlap, collapse, and invalid vertical extent", () => {
    const { level, execute } = setup();
    const wall = level().walls.find(
      ({ id }) => !level().openings.some((opening) => opening.wallId === id),
    )!;
    const opening = newOpening(level(), wall, "open_added")!;
    expect(execute({ type: "save-opening", opening }).error).toBeUndefined();
    const moved = { ...opening, offsetMm: 12, widthMm: 600 };
    expect(
      execute({ type: "save-opening", opening: moved }).error,
    ).toBeUndefined();
    expect(level().openings.at(-1)).toEqual(moved);
    expect(
      execute({
        type: "save-opening",
        opening: { ...moved, id: "open_overlap" },
      }).error,
    ).toMatch(/overlaps/);
    expect(
      execute({ type: "save-opening", opening: { ...moved, heightMm: 10000 } })
        .error,
    ).toMatch(/height/);
    expect(
      execute({ type: "save-opening", opening: { ...moved, offsetMm: -10 } })
        .error,
    ).toMatch(/within/);
    expect(execute({ type: "ceiling-height", heightMm: 100 }).error).toMatch(
      /below/,
    );
    const start = level().nodes.find(({ id }) => id === wall.startNodeId)!;
    expect(
      execute({ type: "move-node", id: wall.endNodeId, point: start }).error,
    ).toMatch(/collapse/);
    expect(
      execute({ type: "delete", selection: { type: "opening", id: moved.id } })
        .error,
    ).toBeUndefined();
    expect(level().openings.some(({ id }) => id === moved.id)).toBe(false);
    expect(execute({ type: "save-opening", opening }).error).toBeUndefined();
    expect(
      execute({ type: "delete", selection: { type: "wall", id: wall.id } })
        .error,
    ).toBeUndefined();
    expect(level().openings.some(({ id }) => id === opening.id)).toBe(false);
  });

  it("preserves room assignments and resolved structure across a geometry update", () => {
    const { level, execute, geometry } = setup();
    const room = level().rooms[0]!;
    const suggested = level().structural.find(
      ({ status }) => status === "suggested",
    )!;
    const confirm = vi.fn((level: Level): StructuralElement[] =>
      level.structural.map((item) =>
        item.id === suggested.id ? suggested : item,
      ),
    );
    geometry.suggestStructural = confirm;

    expect(
      execute({ type: "room-type", id: room.id, roomType: "study" }).error,
    ).toBeUndefined();
    expect(
      execute({
        type: "structural-size",
        id: suggested.id,
        widthMm: 375,
        depthMm: 425,
      }).error,
    ).toBeUndefined();
    expect(
      execute({
        type: "structural-status",
        id: suggested.id,
        status: "confirmed",
      }).error,
    ).toBeUndefined();
    expect(
      execute({ type: "ceiling-height", heightMm: 3000 }).error,
    ).toBeUndefined();
    expect(level().ceilingHeightMm).toBe(3000);
    expect(level().rooms.find(({ id }) => id === room.id)?.type).toBe("study");
    expect(
      level().structural.find(({ id }) => id === suggested.id),
    ).toMatchObject({
      status: "confirmed",
      geometry: { widthMm: 375, depthMm: 425 },
    });
    expect(
      execute({
        type: "structural-status",
        id: suggested.id,
        status: "dismissed",
      }).error,
    ).toBeUndefined();
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("keeps a numeric wall length exact while applying the orthogonal constraint", () => {
    const { level } = setup();
    const a = { x: 0, y: 0 };
    const b = wallEndpoint(level(), a, { x: 4580, y: 20 }, true, 4595, 30);
    expect(b).toEqual({ x: 4595, y: 0 });
    expect(
      wallEndpoint(level(), a, { x: 4580, y: 20 }, true, undefined, 30),
    ).toMatchObject({ x: 4600, y: 0 });
    expect(
      distance(a, wallEndpoint(level(), a, { x: 100, y: 100 }, false, 175, 30)),
    ).toBeCloseTo(175);
  });
});

describe("plan coordinates", () => {
  it("flips Y and keeps the plan position under the cursor when zooming", () => {
    const view = fitPlan(
      { width: 900, height: 480 },
      { min: { x: -120, y: -700 }, max: { x: 500, y: 900 } },
    );
    const point = { x: 220, y: 260 };
    const pixel = planToScreen(point, view);
    expect(pixel.y).toBeLessThan(planToScreen({ x: 220, y: 0 }, view).y);
    const roundtrip = screenToPlan(pixel, zoomAt(view, pixel, 1.6));
    expect(roundtrip.x).toBeCloseTo(point.x);
    expect(roundtrip.y).toBeCloseTo(point.y);
  });

  it("maps calibration pixels to mm with origin, rotation and positive plan Y", () => {
    const a = { x: 5, y: 10 };
    const b = { x: 35, y: 50 };
    const scale = calibrationScale(a, b, 2500)!;
    expect(scale).toBe(50);
    expect(calibrationScale(a, a, 2500)).toBeUndefined();
    expect(calibrationScale(a, b, 0)).toBeUndefined();
    const underlay = {
      assetKey: "raster",
      scale,
      origin: { x: 100, y: 200 },
      opacity: 1,
      rotationDeg: 0,
    };
    expect(pixelToPlan(a, underlay)).toEqual({ x: 350, y: -300 });
    expect(distance(pixelToPlan(a, underlay), pixelToPlan(b, underlay))).toBe(
      2500,
    );
    const rotated = pixelToPlan(a, { ...underlay, rotationDeg: 90 });
    expect(rotated.x).toBeCloseTo(600);
    expect(rotated.y).toBeCloseTo(450);
  });
});
