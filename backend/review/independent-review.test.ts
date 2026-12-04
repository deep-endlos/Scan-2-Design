import { expect, it } from "vitest";
import { floorplanFixtures } from "@scan-design/shared/fixtures";
import { loadFloorplanDeriver, createFloorplanDeriver } from "../src/api/derive.js";
import { normalizeDrawing } from "../src/dxf/normalize.js";
import { inspectDrawing } from "../src/dxf/drawing.js";
import { applyEditorCommand } from "../../frontend/src/editor2d/commands.js";
import { detectRooms, suggestStructural, validateFloorplan } from "../../shared/src/geometry/index.js";
import { buildSceneModel } from "../../shared/src/scene/index.js";
import type { FloorplanDocument, Level, Point, Wall } from "@scan-design/shared";

function perimeter(points: Point[], closed = true): Level {
  const nodes = points.map((point, index) => ({ ...point, id: "node_" + index }));
  const walls: Wall[] = nodes.slice(0, closed ? nodes.length : -1).map((node, index) => ({
    id: "wall_" + index,
    startNodeId: node.id,
    endNodeId: nodes[(index + 1) % nodes.length]!.id,
    thicknessMm: 150,
    source: { kind: "trace" },
    loadBearing: null,
  }));
  return {
    id: "level_review",
    name: "Ground Floor",
    index: 0,
    elevationMm: 0,
    ceilingHeightMm: 2700,
    nodes,
    walls,
    openings: [],
    rooms: [],
    structural: [],
  };
}

const rectangle = [
  { x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 },
];
const documentOf = (level: Level): FloorplanDocument => ({ schemaVersion: 1, units: "mm", levels: [level] });

it("loads the production edit deriver from the merged package surface", async () => {
  const fixture = floorplanFixtures["simple-1bhk"];
  const derive = await loadFloorplanDeriver();
  expect(derive(fixture, fixture).levels[0]?.rooms.length).toBeGreaterThan(0);
});

it("keeps the room ID and type when its boundary wall ID is replaced without moving it", () => {
  const level = perimeter(rectangle);
  level.rooms = detectRooms(level).map((room) => ({ ...room, type: "kitchen", label: "Kitchen" }));
  const prior = documentOf(level);
  const proposed = structuredClone(prior);
  const changed = proposed.levels[0]!;
  const replaced = changed.walls[0]!;
  for (const room of changed.rooms)
    room.boundaryWallIds = room.boundaryWallIds.map((id) => id === replaced.id ? "wall_replacement" : id);
  replaced.id = "wall_replacement";
  expect(detectRooms(changed)[0]?.id).toBe(level.rooms[0]?.id);
  const saved = createFloorplanDeriver(detectRooms, suggestStructural)(proposed, prior);
  expect(saved.levels[0]?.rooms[0]).toMatchObject({
    id: level.rooms[0]?.id,
    type: "kitchen",
  });
});

it("filters paper-space LINE entities out of an otherwise model-space drawing", () => {
  const line = (space: number, y: number) =>
    [0, "LINE", 8, "A-WALL", 67, space, 10, 0, 20, y, 11, 4000, 21, y];
  const bytes = Buffer.from([
    0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC",
    0, "SECTION", 2, "ENTITIES", ...line(0, 0), ...line(1, 10000), 0, "ENDSEC",
    0, "EOF", "",
  ].join("\n"));
  const inspection = inspectDrawing(bytes, "source_review", 500_000);
  expect(inspection.dxfInfo.bbox?.max.y).toBe(0);
  const result = normalizeDrawing(bytes, "source_review", {
    layerMap: { "A-WALL": "wall" }, units: "mm", options: { wallMode: "centerline" },
  }, 500_000);
  expect(result.document.levels[0]?.walls).toHaveLength(1);
});

it("keeps a pending source-derived beam after setting ceiling height without transient hints", () => {
  const level = perimeter(rectangle);
  level.ceilingHeightMm = null;
  level.structural.push({
    id: "beam_source", kind: "beam", status: "suggested", detectedBy: "heuristic", confidence: 0.9,
    geometry: { shape: "segment", a: { x: 0, y: 1000 }, b: { x: 3000, y: 1000 }, widthMm: 200, depthMm: 300 },
    elevation: { bottomMm: 2400, topMm: 2700 }, reason: "DXF beam layer",
  });
  const result = applyEditorCommand(documentOf(level), level.id, { type: "ceiling-height", heightMm: 2700 }, {
    detectRooms, suggestStructural,
  });
  expect(result.document.levels[0]?.structural).toContainEqual(level.structural[0]);
});

it("carries a segment beam depth correction into the rendered vertical section", () => {
  const level = perimeter(rectangle);
  const [beam] = suggestStructural(level, [{
    kind: "beam",
    geometry: { shape: "segment", a: { x: 0, y: 1000 }, b: { x: 3000, y: 1000 }, widthMm: 200, depthMm: 300 },
    confidence: 0.9,
    ref: "beam-review",
  }]);
  if (!beam) throw new Error("Expected a beam suggestion");
  level.structural.push(beam);
  const corrected = applyEditorCommand(documentOf(level), level.id, {
    type: "structural-size", id: beam.id, widthMm: 200, depthMm: 450,
  }, { detectRooms, suggestStructural }).document;
  const rendered = buildSceneModel(corrected).meshes.find((mesh) => mesh.metadata.id === beam.id);
  expect(rendered).toMatchObject({ geometry: "box", size: { y: 450 } });
});

it("reports an incomplete disconnected wing alongside a closed, typed room", () => {
  const level = perimeter(rectangle);
  const wing = perimeter(rectangle.map(({ x, y }) => ({ x: x + 5000, y })), false);
  level.nodes.push(...wing.nodes.map((node) => ({ ...node, id: node.id + "_wing" })));
  level.walls.push(...wing.walls.map((wall) => ({
    ...wall, id: wall.id + "_wing",
    startNodeId: wall.startNodeId + "_wing", endNodeId: wall.endNodeId + "_wing",
  })));
  level.rooms = detectRooms(level).map((room) => ({ ...room, type: "living" }));
  expect(validateFloorplan(documentOf(level), { stage: "final" })).toMatchObject({
    passed: false,
    issues: expect.arrayContaining([expect.objectContaining({ code: "OPEN_ROOM_LOOP" })]),
  });
});

it("renders a continuous wall across a sub-tolerance seam accepted by review validation", () => {
  const level = perimeter(rectangle);
  level.nodes.push({ id: "node_split_left", x: 1996, y: 0 }, { id: "node_split_right", x: 2004, y: 0 });
  const first = level.walls[0]!;
  level.walls.push({ ...first, id: "wall_split_right", startNodeId: "node_split_right" });
  first.endNodeId = "node_split_left";
  level.rooms = detectRooms(level);
  const document = documentOf(level);
  expect(level.rooms).toHaveLength(1);
  expect(validateFloorplan(document, { stage: "review" }).passed).toBe(true);
  const scene = buildSceneModel(document);
  expect(scene.meshes.some((mesh) =>
    mesh.geometry === "surface" && mesh.metadata.kind === "wall" &&
    mesh.outer.every((point) => point.z === 75 || point.z === -75) &&
    mesh.outer[0] && mesh.outer.every((point) => point.z === mesh.outer[0]!.z) &&
    mesh.outer.some((point) => point.x <= 2000) &&
    mesh.outer.some((point) => point.x >= 2000)
  )).toBe(true);
});
