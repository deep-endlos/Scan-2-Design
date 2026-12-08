import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { cadSourcePageSchema } from "@scan-design/shared";
import { scanDxf, value } from "./raw-dxf.mjs";
import { fixtureSchema, scoreFixture } from "./score.mjs";

const fixture = fixtureSchema.parse(
  JSON.parse(
    await readFile(
      new URL("./fixtures/sample_house_mm.json", import.meta.url),
      "utf8",
    ),
  ),
);

test("room, wall and opening metrics distinguish clean reference geometry from incomplete input", () => {
  const walls = fixture.walls.map((wall) => ({
    ...wall,
    source: { kind: "dxf" },
  }));
  const openings = fixture.openings.map((opening) => {
    const wall = walls.find(({ id }) => id === opening.wallId);
    return {
      ...opening,
      offsetMm: Math.hypot(opening.a.x - wall.a.x, opening.a.y - wall.a.y),
      widthMm: Math.hypot(opening.b.x - opening.a.x, opening.b.y - opening.a.y),
    };
  });
  const structural = fixture.structural.map(({ kind, ...geometry }) => ({
    kind,
    geometry: { ...geometry, shape: "rect" },
  }));
  const score = (level) =>
    scoreFixture(fixture, {
      observation: { walls, level },
      parsed: { shapes: [] },
      previewShapes: [],
      raw: { entities: [] },
    }).architecture;
  const level = { openings, rooms: fixture.rooms, structural };
  const exact = score(level);
  assert.equal(exact.walls.recall, 1);
  assert.equal(exact.apertures.window.attachmentAccuracy, 1);
  assert.equal(exact.rooms.exactLabels, 5);
  const incomplete = score({
    openings: openings.filter(({ kind }) => kind === "door"),
    rooms: [],
    structural: [...structural, structural[0]],
  });
  assert.equal(incomplete.apertures.window.precision, null);
  assert.equal(incomplete.apertures.window.recall, 0);
  assert.equal(incomplete.rooms.exactLabels, 0);
  assert.equal(incomplete.structures.duplicateCount, 1);
});

test("raw DXF ownership uses block ownership and paper flags, excluding reactor refs", () => {
  const pairs = [
    [0, "SECTION"],
    [2, "TABLES"],
    [0, "BLOCK_RECORD"],
    [5, "2"],
    [2, "*Model_Space"],
    [0, "BLOCK_RECORD"],
    [5, "4"],
    [2, "*Paper_Space"],
    [0, "ENDSEC"],
    [0, "SECTION"],
    [2, "ENTITIES"],
    [0, "LWPOLYLINE"],
    [5, "12"],
    [102, "{ACAD_REACTORS"],
    [330, "4"],
    [102, "}"],
    [330, "2"],
    [0, "VIEWPORT"],
    [5, "13"],
    [8, "WALL"],
    [67, "1"],
    [330, "2"],
    [0, "ENDSEC"],
    [0, "EOF"],
  ];
  const raw = scanDxf(Buffer.from(pairs.flat().join("\n") + "\n"));
  assert.deepEqual(
    raw.entities.map((record) => [value(record, 5), raw.space(record)]),
    [
      ["12", "model"],
      ["13", "paper"],
    ],
  );
});

test("source page schema admits annotation provenance and rejects invalid instance indexes", () => {
  const page = {
    schemaVersion: 1,
    sourceId: "source",
    sourceSha256: "a".repeat(64),
    space: { kind: "paper", layout: "Layout 1" },
    nextCursor: null,
    entities: [
      {
        kind: "annotation",
        type: "DIMENSION",
        id: "42",
        ref: {
          handle: "42",
          insertPath: [{ handle: "41", block: "dims", row: 0, column: 0 }],
        },
        space: { kind: "paper", layout: "Layout 1" },
        authoredLayer: "0",
        effectiveLayer: "DIM",
        style: { color: "byblock", resolvedRgb: "#ffffff", visible: true },
        graphicsBlock: "*D5",
        paths: [],
        texts: [],
      },
    ],
  };
  assert.deepEqual(cadSourcePageSchema.parse(page), page);
  page.entities[0].ref.insertPath[0].row = -1;
  assert.equal(cadSourcePageSchema.safeParse(page).success, false);
});
