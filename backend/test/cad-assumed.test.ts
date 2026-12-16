import { describe, expect, it } from "vitest";
import {
  CAD_DESIGN_DEFAULTS,
  cadEditableDraftSchema,
  type CadEditableDraft,
  type CadPublishedDraft,
  type CadVerticalEvidence,
  type FloorplanVersion,
  type VersionValidation,
} from "@scan-design/shared";
import { ApiError } from "../src/api/errors.js";
import {
  assertCad3DDependencies,
  cadImportChecks,
  prepareCadDraftEdit,
} from "../src/repositories/cad-publication.js";
import { completeCadValidation } from "../src/repositories/cad-validation.js";

const ref = { handle: "5E", insertPath: [] };
const unknown: CadVerticalEvidence = {
  status: "unknown",
  reason: "source_is_planar",
  sourceRefs: [ref],
};
const assumed = (
  bottomMm: number,
  topMm: number,
  confirmationId = "batch-1",
  policyId = CAD_DESIGN_DEFAULTS.id,
): CadVerticalEvidence => ({
  status: "assumed",
  policyId,
  datum: "level_floor",
  bottomMm,
  topMm,
  confirmationId,
  sourceRefs: [ref],
});
const typed = (bottomMm: number, topMm: number): CadVerticalEvidence => ({
  status: "user_confirmed",
  datum: "level_floor",
  bottomMm,
  topMm,
  confirmationId: "typed-1",
  sourceRefs: [ref],
});

function draft({
  door = unknown,
  window = unknown,
  column = unknown,
  beam = unknown,
  ceiling = null as number | null,
}: Partial<
  Record<"door" | "window" | "column" | "beam", CadVerticalEvidence>
> & {
  ceiling?: number | null;
} = {}): CadEditableDraft {
  const rect = (x: number) => ({
    shape: "polygon" as const,
    outline: [
      { x, y: 1000 },
      { x: x + 300, y: 1000 },
      { x: x + 300, y: 1300 },
      { x, y: 1300 },
    ],
    holes: [],
  });
  return cadEditableDraftSchema.parse({
    schemaVersion: 1,
    units: "mm",
    frame: "absolute_wcs_mm",
    level: {
      id: "level_1",
      name: "Ground Floor",
      index: 0,
      elevationMm: 0,
      ceilingHeightMm: ceiling,
      nodes: [
        { id: "node_a", x: 0, y: 0 },
        { id: "node_b", x: 6000, y: 0 },
      ],
      walls: [
        {
          id: "wall_a",
          startNodeId: "node_a",
          endNodeId: "node_b",
          thicknessMm: 150,
          loadBearing: null,
          source: { kind: "dxf" },
        },
      ],
      openings: [
        {
          id: "door_a",
          wallId: "wall_a",
          kind: "door",
          offsetMm: 300,
          widthMm: 900,
          vertical: door,
        },
        {
          id: "window_a",
          wallId: "wall_a",
          kind: "window",
          offsetMm: 2000,
          widthMm: 1200,
          vertical: window,
        },
      ],
      structural: [
        {
          id: "column_a",
          kind: "column",
          status: "suggested",
          detectedBy: "heuristic",
          geometry: rect(3500),
          vertical: column,
        },
        {
          id: "beam_a",
          kind: "beam",
          status: "suggested",
          detectedBy: "heuristic",
          geometry: rect(4500),
          vertical: beam,
        },
      ],
      rooms: [],
    },
  });
}

describe("automatic CAD preview eligibility", () => {
  function sample(): Parameters<typeof cadImportChecks>[0] {
    return {
      draft: draft(),
      trace: {
        schemaVersion: 1,
        sourceSha256: "a".repeat(64),
        configSha256: "b".repeat(64),
        overrides: {},
        selected: {
          unit: "mm",
          unitEvidence: "header",
          wallMode: "double_line",
          wallModeDecision: "automatic",
          regionDecision: "automatic",
          regionWcs: { min: { x: 0, y: 0 }, max: { x: 6000, y: 4000 } },
        },
        elements: [],
        unresolved: [],
        stages: [],
        openingAssociations: [],
      },
    };
  }
  it("keeps geometry concerns separate from unknown vertical dimensions", () => {
    const input = sample();
    expect(cadImportChecks(input)).toEqual(["closure"]);
    input.trace.selected.unitEvidence = "geometry";
    input.trace.selected.wallMode = "centerline";
    input.draft.level.nodes[1]!.y = 100;
    input.draft.level.walls[0]!.thicknessMm = 401;
    expect(cadImportChecks(input)).toEqual([
      "scale",
      "faces",
      "thickness",
      "alignment",
      "closure",
    ]);
  });
  it("preserves room, opening and wall evidence for guided review", () => {
    const input = sample();
    input.trace.unresolved = [
      "REVIEW_ROOM_SIZE",
      "REVIEW_OPENING_TAG",
      "REVIEW_INFERRED_WALL",
    ].map((code) => ({
      code,
      messageKey: code,
      sourceRefs: [],
      candidateIds: [],
      state: "unresolved",
    }));
    expect(cadImportChecks(input)).toEqual([
      "closure",
      "rooms",
      "openings",
      "inferred",
    ]);
  });
});

const published = (value: CadEditableDraft) =>
  ({ draft: value }) as unknown as CadPublishedDraft;

function rejection(action: () => unknown) {
  try {
    action();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error("Expected the edit to be rejected.");
}

describe("accepted design defaults on save", () => {
  const origin = draft();

  it("accepts a batch of exact policy defaults sharing one confirmation", () => {
    const edited = prepareCadDraftEdit(
      published(origin),
      draft({
        door: assumed(0, 2100),
        window: assumed(900, 2100),
        column: assumed(0, 2700),
        beam: assumed(2400, 2700),
      }),
      origin,
    );
    const verticals = [
      ...edited.level.openings,
      ...edited.level.structural,
    ].map(({ vertical }) => vertical);
    expect(verticals.map(({ status }) => status)).toEqual(
      Array(4).fill("assumed"),
    );
    expect(
      new Set(
        verticals.map((v) => ("confirmationId" in v ? v.confirmationId : "")),
      ),
    ).toEqual(new Set(["batch-1"]));
  });

  it.each([
    ["door_a", "opening.vertical", { door: assumed(0, 2000) }],
    ["window_a", "opening.vertical", { window: assumed(0, 2100) }],
    ["column_a", "structural.vertical", { column: assumed(0, 2800) }],
    ["beam_a", "structural.vertical", { beam: assumed(2000, 2700) }],
    [
      "door_a",
      "opening.vertical",
      { door: assumed(0, 2100, "b", "made_up_policy") },
    ],
  ] as const)("rejects a forged assumption on %s", (featureId, field, edit) => {
    const error = rejection(() =>
      prepareCadDraftEdit(published(origin), draft(edit), origin),
    );
    expect(error.status).toBe(422);
    expect(error.body).toMatchObject({
      code: "CAD_V3_INVALID_DRAFT",
      details: { category: "protected_evidence", featureId, field },
    });
  });

  it("checks structure defaults against the current ceiling", () => {
    const edited = prepareCadDraftEdit(
      published(origin),
      draft({
        ceiling: 3000,
        column: assumed(0, 3000),
        beam: assumed(2700, 3000),
      }),
      origin,
    );
    expect(
      edited.level.structural.map(({ vertical }) => vertical.status),
    ).toEqual(["assumed", "assumed"]);
  });

  it("preserves accepted defaults across a later ceiling edit", () => {
    const accepted = draft({
      column: assumed(0, 2700),
      beam: assumed(2400, 2700),
    });
    const edited = prepareCadDraftEdit(
      published(accepted),
      draft({
        ceiling: 2800,
        column: assumed(0, 2700),
        beam: assumed(2400, 2700),
      }),
      origin,
    );
    expect(edited.level.structural[0]!.vertical).toEqual(assumed(0, 2700));
  });

  it("rejects changing a saved assumption under the same confirmation", () => {
    const accepted = draft({ door: assumed(0, 2100) });
    const error = rejection(() =>
      prepareCadDraftEdit(
        published(accepted),
        draft({ door: { ...assumed(0, 2100), sourceRefs: [] } }),
        origin,
      ),
    );
    expect(error.body.details).toMatchObject({ featureId: "door_a" });
  });

  it("keeps an individual override as a typed user confirmation", () => {
    const accepted = draft({ door: assumed(0, 2100) });
    const edited = prepareCadDraftEdit(
      published(accepted),
      draft({ door: typed(0, 2000) }),
      origin,
    );
    expect(edited.level.openings[0]!.vertical.status).toBe("user_confirmed");
  });

  it("never lets a default replace measured evidence", () => {
    const measured: CadVerticalEvidence = {
      status: "measured",
      datum: "level_floor",
      bottomMm: 0,
      topMm: 2200,
      sourceRefs: [ref],
    };
    const withMeasure = draft({ door: measured });
    const error = rejection(() =>
      prepareCadDraftEdit(
        published(withMeasure),
        draft({ door: assumed(0, 2100) }),
        withMeasure,
      ),
    );
    expect(error.body.details).toMatchObject({
      category: "protected_evidence",
      featureId: "door_a",
    });
  });
});

const asVersion = (value: CadEditableDraft) =>
  ({ cadV3: { draft: value } }) as unknown as FloorplanVersion;
const dependencies = (value: CadEditableDraft) => {
  try {
    assertCad3DDependencies(asVersion(value));
    return undefined;
  } catch (error) {
    if (error instanceof ApiError) return error.body.details;
    throw error;
  }
};

describe("ceiling changes after accepting defaults", () => {
  const origin = draft();
  const accepted = draft({
    ceiling: 2700,
    door: assumed(0, 2100),
    window: assumed(900, 2100),
    column: assumed(0, 2700),
    beam: assumed(2400, 2700),
  });

  it("keeps the stored assumptions and asks to reconfirm columns and beams", () => {
    const raised = prepareCadDraftEdit(
      published(accepted),
      draft({
        ceiling: 2800,
        door: assumed(0, 2100),
        window: assumed(900, 2100),
        column: assumed(0, 2700),
        beam: assumed(2400, 2700),
      }),
      origin,
    );
    // Historical confirmation kept, nothing moved silently.
    expect(raised.level.structural.map(({ vertical }) => vertical)).toEqual([
      assumed(0, 2700),
      assumed(2400, 2700),
    ]);
    expect(dependencies(raised)).toEqual({
      openingElevationIds: [],
      structuralElevationIds: ["column_a", "beam_a"],
      structuralProjectionIds: [],
    });
    // One bulk reconfirmation at the new ceiling clears it.
    const reconfirmed = prepareCadDraftEdit(
      published(raised),
      draft({
        ceiling: 2800,
        door: assumed(0, 2100),
        window: assumed(900, 2100),
        column: assumed(0, 2800, "batch-2"),
        beam: assumed(2500, 2800, "batch-2"),
      }),
      origin,
    );
    expect(dependencies(reconfirmed)).toBeUndefined();
  });

  it("rejects reconfirming the old value as a new default", () => {
    const raised = draft({ ceiling: 2800, column: assumed(0, 2700) });
    const error = rejection(() =>
      prepareCadDraftEdit(
        published(raised),
        draft({ ceiling: 2800, column: assumed(0, 2700, "batch-2") }),
        origin,
      ),
    );
    expect(error.body.details).toMatchObject({
      category: "protected_evidence",
      featureId: "column_a",
    });
  });

  it("keeps door and window defaults unless they no longer fit", () => {
    const lowered = (ceiling: number) =>
      draft({
        ceiling,
        door: assumed(0, 2100),
        window: assumed(900, 2100),
        column: assumed(0, ceiling, "batch-2"),
        beam: assumed(ceiling - 300, ceiling, "batch-2"),
      });
    expect(dependencies(lowered(2400))).toBeUndefined();
    expect(dependencies(lowered(2000))).toEqual({
      openingElevationIds: ["door_a", "window_a"],
      structuralElevationIds: [],
      structuralProjectionIds: [],
    });
  });

  it("never treats entered values as proposals and reports them above the ceiling", () => {
    const entered = draft({
      ceiling: 2700,
      door: typed(0, 2100),
      window: typed(900, 2100),
      column: typed(0, 2700),
      beam: typed(2400, 2700),
    });
    const lowered = prepareCadDraftEdit(
      published(entered),
      { ...entered, level: { ...entered.level, ceilingHeightMm: 2500 } },
      origin,
    );
    expect(lowered.level.structural[1]!.vertical).toEqual(typed(2400, 2700));
    expect(dependencies(lowered)).toBeUndefined();
    const validation = {
      report: { passed: false, issues: [] },
    } as unknown as VersionValidation;
    const report = completeCadValidation(asVersion(lowered), validation).report;
    expect(
      report.issues
        .filter(({ code }) => code === "STRUCTURE_ABOVE_CEILING")
        .map(({ ref }) => ref?.id),
    ).toEqual(["column_a", "beam_a"]);
    expect(report.passed).toBe(false);
  });
});

describe("reshaping a user-confirmed structure in the plan", () => {
  const before = draft({ column: typed(0, 2700) });
  const moved = (vertical: CadVerticalEvidence) => {
    const next = structuredClone(before);
    const column = next.level.structural[0]!;
    if (column.geometry.shape === "polygon")
      column.geometry.outline = column.geometry.outline.map(({ x, y }) => ({
        x: x + 250,
        y,
      }));
    column.vertical = vertical;
    return next;
  };
  it("rejects the old confirmation on a new footprint", () => {
    const error = rejection(() =>
      prepareCadDraftEdit(published(before), moved(typed(0, 2700))),
    );
    expect(error.body.details).toMatchObject({
      category: "protected_evidence",
      field: "structural.vertical",
    });
  });
  it("accepts a fresh confirmation of the same heights without source refs", () => {
    const fresh: CadVerticalEvidence = {
      status: "user_confirmed",
      datum: "level_floor",
      bottomMm: 0,
      topMm: 2700,
      confirmationId: "reshape-1",
      sourceRefs: [],
    };
    const saved = prepareCadDraftEdit(published(before), moved(fresh));
    expect(saved.level.structural[0]!.vertical).toEqual(fresh);
  });
});
