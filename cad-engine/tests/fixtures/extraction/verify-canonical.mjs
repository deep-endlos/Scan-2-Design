import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadFloorplanDeriver } from "../../../../backend/dist/api/derive.js";
import { fixtureSchema, scoreFixture } from "../../../../backend/test/cad/score.mjs";
import { scanDxf } from "../../../../backend/test/cad/raw-dxf.mjs";
import { cadEngineResponseSchema, parseFloorplanDocument } from "../../../../shared/dist/src/contracts/index.js";
import { detectRooms, validateFloorplan } from "../../../../shared/dist/src/geometry/index.js";
import { prepareRoomOverlap, roomOverlap } from "../../../../shared/dist/src/geometry/room-overlap.js";

const [responsePath, fixturePath, sourcePath] = process.argv.slice(2);
const envelope = cadEngineResponseSchema.parse(JSON.parse(readFileSync(responsePath, "utf8")));
assert.equal(envelope.status, "ok");
assert.equal(envelope.operation, "extract");
const result = parseFloorplanDocument(envelope.document);
assert.equal(result.success, true, JSON.stringify(result));
const [level] = result.data.levels;
assert.equal(level.ceilingHeightMm, null);

const freshRooms = detectRooms({ ...level, rooms: [] });
assert.equal(freshRooms.length, level.rooms.length);
for (const room of freshRooms) {
  const imported = level.rooms.find(({ id }) => id === room.id);
  assert.ok(imported, `Canonical room ID absent in the extraction output ${room.id}`);
  assert.deepEqual(imported.boundaryWallIds, room.boundaryWallIds);
  const actual = prepareRoomOverlap(room);
  const expected = prepareRoomOverlap(imported);
  const intersection = roomOverlap(actual, expected);
  assert.ok(intersection / (actual.area + expected.area - intersection) > 0.999999);
}

const priorRooms = level.rooms.map((room, index) =>
  index === 0 ? { ...room, label: "Reviewed label", type: "other" } : room,
);
const reviewedStructure = level.structural.map((element, index) => ({
  ...element, status: index % 2 ? "dismissed" : "confirmed",
}));
const derive = loadFloorplanDeriver();
const decisions = derive({ ...result.data, levels: [{ ...level, rooms: priorRooms, structural: reviewedStructure }] }, result.data);
const movedNodes = level.nodes.map((node, index) =>
  index === 0 ? { ...node, x: node.x - 24 } : node,
);
const { levels: [edited] } = derive({ ...decisions, levels: [{ ...decisions.levels[0], nodes: movedNodes }] }, decisions);
for (const previous of priorRooms) {
  const room = edited.rooms.find(({ id }) => id === previous.id);
  assert.ok(room);
  assert.equal(room.label, previous.label);
  assert.equal(room.type, previous.type);
}
for (const previous of reviewedStructure) {
  const structure = edited.structural.find(({ id }) => id === previous.id);
  assert.ok(structure);
  assert.equal(structure.status, previous.status);
}

const withConfirmedCeiling = { ...result.data, levels: [{ ...level, ceilingHeightMm: 2700 }] };
const initial = validateFloorplan(result.data, { stage: "review" });
assert.equal(initial.passed, false);
assert.ok(initial.issues.some(({ code }) => code === "NO_CEILING_HEIGHT"));
const review = validateFloorplan(withConfirmedCeiling, { stage: "review" });
assert.equal(review.passed, true, JSON.stringify(review));
const final = validateFloorplan(withConfirmedCeiling, { stage: "final" });
assert.equal(final.passed, false);
assert.ok(final.issues.some(({ code }) => code === (level.structural.length ? "STRUCTURAL_UNRESOLVED" : "ROOM_UNTYPED")));

if (fixturePath && sourcePath) {
  const fixture = fixtureSchema.parse(JSON.parse(readFileSync(fixturePath, "utf8")));
  const dxf = readFileSync(sourcePath);
  assert.equal(createHash("sha256").update(dxf).digest("hex"), fixture.sha256);
  assert.equal(envelope.registration.dxfSha256, fixture.sha256);
  const nodes = new Map(level.nodes.map(({ id, x, y }) => [id, { x, y }]));
  const walls = level.walls.map((wall) => ({ ...wall, a: nodes.get(wall.startNodeId), b: nodes.get(wall.endNodeId) }));
  const { architecture } = scoreFixture(fixture, {
    observation: { level, walls }, parsed: { shapes: [] }, previewShapes: [], raw: scanDxf(dxf),
  });
  const groups = [architecture.walls, architecture.junctions, ...Object.values(architecture.apertures),
    architecture.structures, architecture.rooms];
  for (const group of groups) {
    assert.equal(group.matched, group.expected);
    assert.equal(group.actual, group.expected);
  }
  assert.equal(architecture.walls.outsideThicknessTolerance, 0);
  assert.equal(architecture.walls.withExcludedSource, 0);
  assert.equal(architecture.structures.duplicateCount, 0);
  assert.equal(architecture.rooms.exactLabels, architecture.rooms.expectedLabels);
  for (const aperture of Object.values(architecture.apertures)) {
    assert.equal(aperture.matchedWithReferenceWall, aperture.matched);
  }
  console.log(JSON.stringify({ fixture: path.basename(fixturePath), architecture,
    canonicalRoomParity: true, reviewPassed: review.passed, finalPassed: final.passed }));
}
