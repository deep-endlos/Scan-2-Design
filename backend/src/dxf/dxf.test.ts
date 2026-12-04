import { readdir, readFile } from "node:fs/promises";
import {
  assertFloorplanIntegrity,
  layerPreviewSchema,
  type NormalizeSourceRequest,
} from "@scan-design/shared";
import { describe, expect, it } from "vitest";
import { inspectDrawing } from "./drawing.js";
import { normalizeDrawing } from "./normalize.js";

const fixtureDir = new URL("../../../shared/fixtures/dxf/", import.meta.url);
const goldenDir = new URL("./fixtures/", import.meta.url);
const limit = 500_000;
type Pair = [number, string | number];
const pairs = (records: Pair[]) =>
  Buffer.from(records.flat().join("\n") + "\n");

function drawing(entities: Pair[], blocks: Pair[] = [], units = 4) {
  return pairs([
    [0, "SECTION"],
    [2, "HEADER"],
    [9, "$INSUNITS"],
    [70, units],
    [0, "ENDSEC"],
    [0, "SECTION"],
    [2, "BLOCKS"],
    ...blocks,
    [0, "ENDSEC"],
    [0, "SECTION"],
    [2, "ENTITIES"],
    ...entities,
    [0, "ENDSEC"],
    [0, "EOF"],
  ]);
}

function line(
  layer: string,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): Pair[] {
  return [
    [0, "LINE"],
    [8, layer],
    [10, ax],
    [20, ay],
    [30, 0],
    [11, bx],
    [21, by],
    [31, 0],
  ];
}

function arc(
  layer: string,
  x: number,
  y: number,
  radius: number,
  start: number,
  end: number,
): Pair[] {
  return [
    [0, "ARC"],
    [8, layer],
    [10, x],
    [20, y],
    [30, 0],
    [40, radius],
    [50, start],
    [51, end],
  ];
}

function normalize(
  bytes: Uint8Array,
  layerMap: NormalizeSourceRequest["layerMap"],
  wallMode: "centerline" | "double_line" = "centerline",
) {
  return normalizeDrawing(
    bytes,
    "source_fixture",
    { units: "mm", layerMap, options: { wallMode } },
    limit,
  );
}

describe("DXF inspection and normalization", () => {
  it("matches an expected normalized document for every shared DXF fixture", async () => {
    const fixtures = (await readdir(fixtureDir)).filter((name) =>
      name.endsWith(".dxf"),
    );
    expect(fixtures.length).toBeGreaterThan(0);
    for (const fixture of fixtures) {
      const expected = JSON.parse(
        await readFile(
          new URL(fixture.replace(/\.dxf$/, ".json"), goldenDir),
          "utf8",
        ),
      );
      const bytes = await readFile(new URL(fixture, fixtureDir));
      const normalized = normalizeDrawing(
        bytes,
        "source_fixture",
        expected.request,
        limit,
      );
      expect(normalized).toEqual(expected.output);
      assertFloorplanIntegrity(normalized.document);
    }
  });

  it("pairs different wall thicknesses and preserves the centerlines at their junction", () => {
    const bytes = drawing([
      ...line("WALL", 0, 0, 4200, 0),
      ...line("WALL", 0, 100, 3900, 100),
      ...line("WALL", 3900, 100, 3900, 4000),
      ...line("WALL", 4200, 0, 4200, 4000),
    ]);
    const { document } = normalize(bytes, { WALL: "wall" }, "double_line");
    const [level] = document.levels;
    if (!level) throw new Error("Expected one normalized level");
    expect(level.walls.map(({ thicknessMm }) => thicknessMm).sort()).toEqual([
      100, 300,
    ]);
    expect(level.nodes).toEqual(
      expect.arrayContaining([expect.objectContaining({ x: 4050, y: 50 })]),
    );
    expect(level.nodes).toHaveLength(3);
  });

  it("pairs a continuous face with multiple shorter counterparts", () => {
    const bytes = drawing([
      ...line("WALL", 0, 0, 7000, 0),
      ...line("WALL", 0, 100, 3500, 100),
      ...line("WALL", 3500, 250, 7000, 250),
    ]);
    const normalized = normalize(bytes, { WALL: "wall" }, "double_line");
    expect(
      normalized.document.levels[0]?.walls
        .map(({ thicknessMm }) => thicknessMm)
        .sort(),
    ).toEqual([100, 250]);
    expect(normalized.normalizationReport.warnings).toEqual([]);
  });

  it("applies block base points, layer inheritance, scaling and rotation before attachment", () => {
    const blocks: Pair[] = [
      [0, "BLOCK"],
      [2, "Door"],
      [70, 0],
      [10, 50],
      [20, 0],
      [30, 0],
      ...line("0", 50, 0, 500, 0),
      [0, "ENDBLK"],
    ];
    const bytes = drawing(
      [
        ...line("WALL", 1000, 0, 1000, 4000),
        ...line("WALL", 1250, 0, 1250, 4000),
        [0, "INSERT"],
        [8, "A-DOOR"],
        [2, "Door"],
        [10, 1000],
        [20, 1000],
        [30, 0],
        [41, 2],
        [42, 0.5],
        [50, 90],
      ],
      blocks,
    );
    const inspected = inspectDrawing(bytes, "source_fixture", limit);
    expect(inspected.dxfInfo.layers).toContainEqual(
      expect.objectContaining({
        name: "A-DOOR",
        entityCounts: { INSERT: 1 },
        suggestedRole: "door",
      }),
    );
    const { document } = normalize(bytes, { WALL: "wall", "A-DOOR": "door" });
    const [level] = document.levels;
    if (!level) throw new Error("Expected one normalized level");
    expect(level.openings).toEqual([
      expect.objectContaining({
        kind: "door",
        wallId: level.walls[0]?.id,
        offsetMm: 1000,
        widthMm: 900,
      }),
    ]);
  });

  it("bridges a double-line gap using a door swing arc", () => {
    const bytes = drawing([
      ...line("WALL", 0, -75, 1200, -75),
      ...line("WALL", 0, 75, 1200, 75),
      ...line("WALL", 2100, -75, 4500, -75),
      ...line("WALL", 2100, 75, 4500, 75),
      ...arc("DOOR", 1200, 0, 900, 0, 90),
    ]);
    const { document, normalizationReport } = normalize(
      bytes,
      { WALL: "wall", DOOR: "door" },
      "double_line",
    );
    const [level] = document.levels;
    if (!level) throw new Error("Expected one normalized level");
    expect(level.walls).toHaveLength(1);
    expect(level.openings).toEqual([
      expect.objectContaining({ offsetMm: 1200, widthMm: 900 }),
    ]);
    expect(normalizationReport.warnings.map(({ code }) => code)).toEqual([
      "CURVE_FLATTENED",
    ]);
  });

  it("snaps T-junctions, removes duplicates, and warns when an opening cannot attach", () => {
    const bytes = drawing([
      ...line("WALL", 0, 0, 3000, 0),
      ...line("WALL", 3000, 0, 0, 0),
      ...line("WALL", 1500, 8, 1500, 2500),
      ...arc("DOOR", 7500, 5000, 900, 0, 90),
    ]);
    const { document, normalizationReport } = normalize(bytes, {
      WALL: "wall",
      DOOR: "door",
    });
    const [level] = document.levels;
    if (!level) throw new Error("Expected one normalized level");
    const tee = level.nodes.find(({ x, y }) => x === 1500 && y === 0);
    expect(tee).toBeDefined();
    expect(
      level.walls.filter(({ startNodeId, endNodeId }) =>
        [startNodeId, endNodeId].includes(tee!.id),
      ),
    ).toHaveLength(3);
    expect(level.openings).toEqual([]);
    expect(normalizationReport.warnings.map(({ code }) => code)).toEqual(
      expect.arrayContaining(["DUPLICATE_WALL", "OPENING_UNATTACHED"]),
    );
  });

  it("returns column hints for circles, solids and hatch boundaries", () => {
    const bytes = drawing([
      ...line("WALL", 0, 0, 3000, 0),
      [0, "CIRCLE"],
      [8, "COL"],
      [10, 400],
      [20, 400],
      [30, 0],
      [40, 200],
      [0, "SOLID"],
      [8, "COL"],
      [10, 800],
      [20, 0],
      [30, 0],
      [11, 1150],
      [21, 0],
      [31, 0],
      [12, 800],
      [22, 350],
      [32, 0],
      [13, 1150],
      [23, 350],
      [33, 0],
      [0, "HATCH"],
      [8, "COL"],
      [10, 0],
      [20, 0],
      [30, 0],
      [91, 1],
      [92, 3],
      [72, 0],
      [73, 1],
      [93, 4],
      [10, 1400],
      [20, 0],
      [10, 1850],
      [20, 0],
      [10, 1850],
      [20, 450],
      [10, 1400],
      [20, 450],
      [97, 0],
    ]);
    const inspected = inspectDrawing(bytes, "source_fixture", limit);
    expect(
      inspected.dxfInfo.layers.find(({ name }) => name === "COL")?.entityCounts,
    ).toEqual({ CIRCLE: 1, SOLID: 1, HATCH: 1 });
    const { structuralHints } = normalize(bytes, {
      WALL: "wall",
      COL: "column",
    });
    expect(
      structuralHints.map(({ kind, geometry }) => [
        kind,
        geometry.shape === "rect" ? geometry.widthMm : 0,
      ]),
    ).toEqual([
      ["column", 400],
      ["column", 350],
      ["column", 450],
    ]);
  });

  it("guesses unitless drawings and uses the user-selected unit for normalization", () => {
    const bytes = drawing(line("A-WALL", 0, 0, 8, 0), [], 0);
    expect(
      inspectDrawing(bytes, "source_fixture", limit).dxfInfo,
    ).toMatchObject({ units: "m", unitSource: "guess" });
    const result = normalizeDrawing(
      bytes,
      "source_fixture",
      {
        units: "ft",
        layerMap: { "A-WALL": "wall" },
        options: { wallMode: "centerline" },
      },
      limit,
    );
    expect(result.document.levels[0]?.nodes[1]?.x).toBeCloseTo(2438.4);
  });

  it("bounds previews while retaining bounds and entity counts for the complete drawing", () => {
    const bytes = drawing(
      Array.from({ length: 2010 }, (_, i) =>
        line("WALL", 0, i, 3000, i),
      ).flat(),
    );
    const inspected = inspectDrawing(bytes, "source_fixture", limit);
    expect(layerPreviewSchema.parse(inspected.layerPreview)).toMatchObject({
      bbox: { min: { x: 0, y: 0 }, max: { x: 3000, y: 2009 } },
      truncated: true,
    });
    expect(inspected.layerPreview.primitives).toHaveLength(2000);
    expect(inspected.dxfInfo.layers[0]?.entityCounts.LINE).toBe(2010);
  });

  it("rejects binary, malformed and over-limit inputs with stable codes", () => {
    expect(() =>
      inspectDrawing(Buffer.from("AutoCAD Binary DXF\r\n\u001a\0"), "s", limit),
    ).toThrow(expect.objectContaining({ code: "DXF_BINARY_NOT_SUPPORTED" }));
    expect(() =>
      inspectDrawing(
        Buffer.from("0\nSECTION\n2\nENTITIES\n0\nLINE"),
        "s",
        limit,
      ),
    ).toThrow(expect.objectContaining({ code: "DXF_PARSE_FAILED" }));
    const oversized = drawing(
      Array.from({ length: 501 }, () => line("WALL", 0, 0, 3000, 0)).flat(),
    );
    expect(() => inspectDrawing(oversized, "s", 500)).toThrow(
      expect.objectContaining({ code: "DXF_ENTITY_LIMIT_EXCEEDED" }),
    );
  });
});
