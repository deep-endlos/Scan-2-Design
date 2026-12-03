import { describe, expect, it } from "vitest";
import { floorplanFixtures } from "../../fixtures/index.js";
import {
  assertFloorplanIntegrity,
  floorplanVersionSchema,
  FloorplanIntegrityError,
  getJobQueue,
  jobPayloadSchema,
  parseFloorplanDocument,
  sceneModelSchema,
  validationReportSchema,
} from "./index.js";

describe("floorplan contracts", () => {
  it.each(Object.entries(floorplanFixtures))(
    "parses %s and resolves its references",
    (_, document) => {
      expect(parseFloorplanDocument(document)).toEqual({
        success: true,
        data: document,
      });
      expect(() => assertFloorplanIntegrity(document)).not.toThrow();
    },
  );

  it("distinguishes bad shapes and units from unresolved IDs", () => {
    const original = floorplanFixtures["simple-1bhk"];
    expect(
      parseFloorplanDocument({ ...original, units: "inch" }),
    ).toMatchObject({
      success: false,
      error: { code: "INVALID_FLOORPLAN_SCHEMA" },
    });
    const document = structuredClone(original);
    const level = document.levels[0]!;
    level.nodes[0]!.id = level.walls[0]!.id;
    level.openings[0]!.wallId = "wall_missing";
    level.rooms[0]!.boundaryWallIds[0] = "wall_missing";
    const expected = [
      ["DUPLICATE_ID", ["levels", 0, "walls", 0, "id"]],
      ["MISSING_NODE", ["levels", 0, "walls", 0, "startNodeId"]],
      ["MISSING_WALL", ["levels", 0, "openings", 0, "wallId"]],
      ["MISSING_WALL", ["levels", 0, "rooms", 0, "boundaryWallIds", 0]],
    ];
    const result = parseFloorplanDocument(document);
    expect(result).toMatchObject({
      success: false,
      error: { code: "INVALID_FLOORPLAN_INTEGRITY" },
    });
    expect(
      !result.success &&
        result.error.issues.map(({ code, path }) => [code, path]),
    ).toEqual(expect.arrayContaining(expected));
    expect(() => assertFloorplanIntegrity(document)).toThrow(
      FloorplanIntegrityError,
    );
  });

  it("rejects references across levels and duplicate IDs across entity kinds", () => {
    const document = structuredClone(floorplanFixtures["simple-1bhk"]);
    const first = document.levels[0]!;
    const relocated = first.nodes.shift()!;
    document.levels.push({
      ...first,
      id: "level_upper",
      index: 1,
      nodes: [relocated],
      walls: [],
      openings: [],
      rooms: [],
      structural: [],
    });
    expect(parseFloorplanDocument(document)).toMatchObject({
      success: false,
      error: {
        issues: expect.arrayContaining([
          expect.objectContaining({ code: "MISSING_NODE" }),
        ]),
      },
    });
  });

  it("rejects non-finite dimensions and unknown fields", () => {
    const document = structuredClone(floorplanFixtures["simple-1bhk"]);
    document.levels[0]!.ceilingHeightMm = Infinity;
    expect(parseFloorplanDocument({ ...document, extra: true })).toMatchObject({
      success: false,
      error: { code: "INVALID_FLOORPLAN_SCHEMA" },
    });
  });
});

describe("worker and scene contracts", () => {
  it("requires the version for validation and the source for processing", () => {
    const common = {
      jobId: "job_1",
      projectId: "project_1",
      sourceId: "source_1",
    };
    expect(
      jobPayloadSchema.safeParse({
        ...common,
        kind: "validate",
        baseVersion: 2,
        stage: "final",
      }).success,
    ).toBe(true);
    expect(
      jobPayloadSchema.safeParse({
        ...common,
        kind: "validate",
        baseVersion: null,
        stage: "final",
      }).success,
    ).toBe(false);
    expect(
      jobPayloadSchema.safeParse({
        ...common,
        kind: "pdf-rasterize",
        baseVersion: 1,
        page: 1,
      }).success,
    ).toBe(false);
    expect(
      jobPayloadSchema.safeParse({
        ...common,
        kind: "pdf-rasterize",
        baseVersion: null,
        page: 1,
      }).success,
    ).toBe(true);
    expect(getJobQueue("pdf-rasterize", "sd:agent-test")).toEqual({
      name: "rasterize",
      prefix: "sd:agent-test",
    });
  });

  it("checks validation outcome, version identity and stage", () => {
    const createdAt = "2026-12-03T00:00:00.000Z";
    const report = { passed: true, issues: [] };
    const version = {
      id: "version_2",
      projectId: "project_1",
      sourceId: "source_1",
      version: 2,
      createdBy: "user",
      document: floorplanFixtures["simple-1bhk"],
      createdAt,
    };
    const review = {
      floorplanVersionId: version.id,
      version: 2,
      stage: "review",
      report,
      createdAt,
    };
    expect(
      validationReportSchema.safeParse({ passed: false, issues: [] }).success,
    ).toBe(false);
    expect(
      floorplanVersionSchema.safeParse({ ...version, validation: { review } })
        .success,
    ).toBe(true);
    expect(
      floorplanVersionSchema.safeParse({
        ...version,
        validation: { final: review },
      }).success,
    ).toBe(false);
    expect(
      floorplanVersionSchema.safeParse({
        ...version,
        validation: { review: { ...review, version: 1 } },
      }).success,
    ).toBe(false);
  });

  it("validates scene triangle indices across surface rings and distinct mesh identities", () => {
    const mesh = {
      meshId: "wall:wall_1:A:0",
      name: "wall:wall_1:A",
      geometry: "surface",
      material: "wall",
      metadata: {
        kind: "wall",
        id: "wall_1",
        levelId: "level_ground",
        side: "A",
      },
      outer: [
        { x: 0, y: 0, z: 0 },
        { x: 4000, y: 0, z: 0 },
        { x: 4000, y: 2700, z: 0 },
      ],
      triangles: [0, 1, 2],
    };
    const scene = {
      schemaVersion: 1,
      units: "mm",
      levels: [{ id: "level_ground", index: 0, elevationMm: 0 }],
      bounds: null,
      meshes: [mesh],
    };
    expect(sceneModelSchema.safeParse(scene).success).toBe(true);
    expect(
      sceneModelSchema.safeParse({ ...scene, meshes: [mesh, mesh] }).success,
    ).toBe(false);
    const invalid = { ...mesh, triangles: [0, 1, 3] };
    expect(
      sceneModelSchema.safeParse({ ...scene, meshes: [invalid] }).success,
    ).toBe(false);
  });
});
