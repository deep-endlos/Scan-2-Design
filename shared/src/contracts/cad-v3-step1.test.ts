import { describe, expect, it } from "vitest";
import {
  CAD_DESIGN_DEFAULTS,
  CAD_RESIDENTIAL_DEFAULTS_V1,
  cadDesignDefaultsPolicy,
  isCeilingDependentDefault,
  suggestedRange,
} from "./cad-design-defaults.js";
import {
  cadDraftDependencies,
  cadEditableDraftSchema,
  cadV3SourceRefSchema,
  cadVerticalEvidenceSchema,
  isDerivedSourceRef,
  matchesCadDesignDefault,
  needsCadReconfirmation,
  projectCadDraft,
  type CadEditableDraft,
  type CadVerticalEvidence,
} from "./cad-v3-draft.js";
import { cadEntityRefSchema } from "./cad.js";
import { cadInspectionSchema } from "./cad-engine.js";
import { DEFAULT_CEILING_HEIGHT_MM } from "./source.js";
import {
  cadCeilingIssues,
  cadOpeningClearanceIssues,
  cadOpeningFit,
  cadSceneDependencies,
} from "../scene/index.js";

const authoredRef = {
  handle: "5E",
  insertPath: [{ handle: "A0", block: "DOOR", row: 1, column: 2 }],
};
const derivedRef = {
  handle: "~0123456789abcdef",
  provenance: "derived",
  ordinal: 17,
  insertPath: [
    {
      handle: "~fedcba9876543210",
      provenance: "derived",
      block: "DOOR",
      row: 0,
      column: 0,
    },
  ],
} as const;
const unknown: CadVerticalEvidence = {
  status: "unknown",
  reason: "source_is_planar",
  sourceRefs: [authoredRef],
};
const measured: CadVerticalEvidence = {
  status: "measured",
  datum: "level_floor",
  bottomMm: 0,
  topMm: 2200,
  sourceRefs: [authoredRef],
};
const confirmed: CadVerticalEvidence = {
  status: "user_confirmed",
  datum: "level_floor",
  bottomMm: 0,
  topMm: 2000,
  confirmationId: "c1",
  sourceRefs: [],
};
const assumed = (
  bottomMm: number,
  topMm: number,
  policyId = CAD_DESIGN_DEFAULTS.id,
): Extract<CadVerticalEvidence, { status: "assumed" }> => ({
  status: "assumed",
  policyId,
  datum: "level_floor",
  bottomMm,
  topMm,
  confirmationId: "batch-1",
  sourceRefs: [authoredRef],
});

function draft(
  door: CadVerticalEvidence,
  column: CadVerticalEvidence,
  ceilingHeightMm: number | null = 2700,
): CadEditableDraft {
  return cadEditableDraftSchema.parse({
    schemaVersion: 1,
    units: "mm",
    frame: "absolute_wcs_mm",
    level: {
      id: "level_1",
      name: "Ground Floor",
      index: 0,
      elevationMm: 0,
      ceilingHeightMm,
      nodes: [
        { id: "node_a", x: 0, y: 0 },
        { id: "node_b", x: 4000, y: 0 },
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
          id: "open_a",
          wallId: "wall_a",
          kind: "door",
          offsetMm: 300,
          widthMm: 900,
          vertical: door,
        },
      ],
      structural: [
        {
          id: "column_a",
          kind: "column",
          status: "suggested",
          detectedBy: "heuristic",
          confidence: 0.8,
          geometry: {
            shape: "rect",
            center: { x: 2000, y: 1000 },
            widthMm: 300,
            depthMm: 300,
            rotationDeg: 0,
          },
          vertical: column,
        },
      ],
      rooms: [],
    },
  });
}

describe("CAD opening placement", () => {
  it("keeps width when moving and offers a smaller span only when necessary", () => {
    const level = draft(assumed(0, 2100), assumed(0, 2700)).level;
    const column = level.structural[0]!;
    if (column.geometry.shape !== "rect") throw new Error("Expected rect");
    column.geometry.center.y = 0;
    const door = level.openings[0]!;
    door.offsetMm = 1650;
    const placement = cadOpeningFit(level, door)!;
    expect(placement.conflicts.map((c) => c.id)).toEqual([column.id]);
    expect(placement.fix).toEqual({ offsetMm: 2150, widthMm: 900 });
    expect(placement.atOffset).toBe(200);
    expect(placement.maxWidth).toBe(1850);
    door.widthMm = 3200;
    Object.assign(door, cadOpeningFit(level, door)?.fix);
    expect(door.widthMm).toBe(1850);
    expect(cadOpeningClearanceIssues(level)).toEqual([]);
    column.status = "dismissed";
    expect(cadOpeningFit(level, door)?.maxWidth).toBe(4000);
  });
  it("handles reversed walls, neighbours, and a completely blocked span", () => {
    const level = draft(unknown, unknown).level;
    const wall = level.walls[0]!;
    [wall.startNodeId, wall.endNodeId] = [wall.endNodeId, wall.startNodeId];
    const column = level.structural[0]!;
    if (column.geometry.shape !== "rect") throw new Error("Expected rect");
    column.geometry.center = { x: 3900, y: 0 };
    const door = level.openings[0]!;
    level.openings.push({
      ...door,
      id: "open_other",
      offsetMm: 250,
      widthMm: 3750,
    });
    expect(cadOpeningFit(level, door)?.fix).toBeUndefined();
    level.openings.pop();
    expect(cadOpeningFit(level, door)?.maxWidth).toBe(3750);
  });
});

describe("CAD design defaults policy", () => {
  it("names a versioned policy holding the product-owner defaults", () => {
    expect(CAD_DESIGN_DEFAULTS).toBe(CAD_RESIDENTIAL_DEFAULTS_V1);
    expect(CAD_RESIDENTIAL_DEFAULTS_V1).toEqual({
      id: "residential_defaults_v1",
      ceilingHeightMm: DEFAULT_CEILING_HEIGHT_MM,
      doorHeightMm: 2100,
      windowSillMm: 900,
      windowHeightMm: 1200,
      beamDepthMm: 300,
    });
    expect(Object.isFrozen(CAD_RESIDENTIAL_DEFAULTS_V1)).toBe(true);
    expect(cadDesignDefaultsPolicy("residential_defaults_v1")).toBe(
      CAD_RESIDENTIAL_DEFAULTS_V1,
    );
    expect(cadDesignDefaultsPolicy("residential_defaults_v0")).toBeUndefined();
  });

  it.each([
    ["door", 2700, { bottomMm: 0, topMm: 2100 }],
    ["arch", 2700, { bottomMm: 0, topMm: 2100 }],
    ["opening", 2700, { bottomMm: 0, topMm: 2100 }],
    ["window", 2700, { bottomMm: 900, topMm: 2100 }],
    ["column", 2700, { bottomMm: 0, topMm: 2700 }],
    ["beam", 2700, { bottomMm: 2400, topMm: 2700 }],
  ] as const)("suggests the %s range", (kind, ceiling, range) => {
    expect(suggestedRange(kind, ceiling)).toEqual(range);
  });

  it("uses the suggested ceiling until the user sets one", () => {
    expect(suggestedRange("column", null)).toEqual({
      bottomMm: 0,
      topMm: DEFAULT_CEILING_HEIGHT_MM,
    });
    expect(suggestedRange("beam", null)).toEqual({
      bottomMm: DEFAULT_CEILING_HEIGHT_MM - 300,
      topMm: DEFAULT_CEILING_HEIGHT_MM,
    });
  });

  it("follows ceiling changes for columns and beams only", () => {
    for (const ceiling of [2400, 2800, 3600]) {
      expect(suggestedRange("column", ceiling)).toEqual({
        bottomMm: 0,
        topMm: ceiling,
      });
      expect(suggestedRange("beam", ceiling)).toEqual({
        bottomMm: ceiling - 300,
        topMm: ceiling,
      });
      expect(suggestedRange("door", ceiling)).toEqual({
        bottomMm: 0,
        topMm: 2100,
      });
      expect(suggestedRange("window", ceiling)).toEqual({
        bottomMm: 900,
        topMm: 2100,
      });
    }
  });

  it("offers no beam when the ceiling is not above the beam depth", () => {
    expect(suggestedRange("beam", 300)).toBeUndefined();
    expect(suggestedRange("beam", 250)).toBeUndefined();
    expect(suggestedRange("beam", 301)).toEqual({ bottomMm: 1, topMm: 301 });
    expect(suggestedRange("column", 250)).toEqual({ bottomMm: 0, topMm: 250 });
  });
});

describe("assumed vertical evidence", () => {
  it("accepts every existing shape unchanged and the additive assumed state", () => {
    for (const value of [unknown, measured, confirmed, assumed(0, 2100)])
      expect(cadVerticalEvidenceSchema.parse(value)).toEqual(value);
  });

  it("requires a policy, a confirmation and an ordered range", () => {
    const omit = (key: string) =>
      Object.fromEntries(
        Object.entries(assumed(0, 2100)).filter(([name]) => name !== key),
      );
    const withoutPolicy = omit("policyId");
    const withoutBatch = omit("confirmationId");
    for (const value of [
      withoutPolicy,
      withoutBatch,
      assumed(2100, 0),
      { ...assumed(0, 2100), status: "measured" },
    ])
      expect(cadVerticalEvidenceSchema.safeParse(value).success).toBe(false);
  });

  it("matches only the named policy's value for the kind and ceiling", () => {
    expect(matchesCadDesignDefault("door", assumed(0, 2100), 2700)).toBe(true);
    expect(matchesCadDesignDefault("window", assumed(900, 2100), null)).toBe(
      true,
    );
    expect(matchesCadDesignDefault("column", assumed(0, 2800), 2800)).toBe(
      true,
    );
    expect(matchesCadDesignDefault("beam", assumed(2500, 2800), 2800)).toBe(
      true,
    );
    // Forged or stale values.
    expect(matchesCadDesignDefault("door", assumed(0, 2000), 2700)).toBe(false);
    expect(matchesCadDesignDefault("window", assumed(0, 2100), 2700)).toBe(
      false,
    );
    expect(matchesCadDesignDefault("column", assumed(0, 2700), 2800)).toBe(
      false,
    );
    expect(matchesCadDesignDefault("beam", assumed(0, 300), 300)).toBe(false);
    expect(
      matchesCadDesignDefault("door", assumed(0, 2100, "made_up"), 2700),
    ).toBe(false);
    expect(
      matchesCadDesignDefault(
        "door",
        { ...assumed(0, 2100), datum: "site_datum" },
        2700,
      ),
    ).toBe(false);
  });

  it("satisfies 3D readiness like a confirmed value and projects heights", () => {
    const pending = draft(unknown, unknown);
    expect(cadDraftDependencies(pending)).toEqual({
      openingElevationIds: ["open_a"],
      structuralElevationIds: ["column_a"],
      structuralProjectionIds: [],
    });
    for (const [door, column] of [
      [assumed(0, 2100), assumed(0, 2700)],
      [
        { ...confirmed, topMm: 2100 },
        { ...confirmed, topMm: 2700 },
      ],
    ] as const) {
      const ready = draft(door, column);
      expect(cadDraftDependencies(ready)).toEqual({
        openingElevationIds: [],
        structuralElevationIds: [],
        structuralProjectionIds: [],
      });
      const level = projectCadDraft(ready).levels[0]!;
      expect(level.openings[0]).toMatchObject({
        heightMm: 2100,
        sillHeightMm: 0,
      });
      expect(level.structural[0]?.elevation).toEqual({
        bottomMm: 0,
        topMm: 2700,
      });
    }
  });
});

describe("derived source references", () => {
  it("keeps authored references unchanged and accepts the derived variant", () => {
    expect(cadV3SourceRefSchema.parse(authoredRef)).toEqual(authoredRef);
    expect(cadEntityRefSchema.parse(authoredRef)).toEqual(authoredRef);
    expect(cadV3SourceRefSchema.parse(derivedRef)).toEqual(derivedRef);
    expect(cadEntityRefSchema.parse(derivedRef)).toEqual(derivedRef);
    expect(isDerivedSourceRef(cadV3SourceRefSchema.parse(authoredRef))).toBe(
      false,
    );
    expect(isDerivedSourceRef(cadV3SourceRefSchema.parse(derivedRef))).toBe(
      true,
    );
  });

  it("never lets a derived token pass as authored or the reverse", () => {
    for (const value of [
      { ...derivedRef, handle: "5E" },
      { ...derivedRef, provenance: undefined },
      { handle: derivedRef.handle, insertPath: [] },
      { ...derivedRef, ordinal: -1 },
      { ...derivedRef, handle: "~0123456789ABCDEF" },
      {
        ...authoredRef,
        insertPath: [{ ...authoredRef.insertPath[0], provenance: "derived" }],
      },
    ])
      expect(cadV3SourceRefSchema.safeParse(value).success).toBe(false);
  });

  it("allows derived evidence in vertical source references", () => {
    expect(
      cadVerticalEvidenceSchema.safeParse({
        ...unknown,
        sourceRefs: [derivedRef],
      }).success,
    ).toBe(true);
  });
});

describe("ranked candidate regions", () => {
  const inspection = {
    modelBoundsWcs: null,
    suggestedUnits: [],
    suggestedWallMode: null,
    suggestedRegionWcs: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } },
    layers: [],
  };
  it("is optional and additive", () => {
    expect(cadInspectionSchema.parse(inspection)).toEqual(inspection);
    const ranked = {
      ...inspection,
      candidateRegionsWcs: [
        inspection.suggestedRegionWcs,
        { min: { x: 20, y: 0 }, max: { x: 30, y: 10 } },
      ],
    };
    expect(cadInspectionSchema.parse(ranked)).toEqual(ranked);
    expect(
      cadInspectionSchema.safeParse({
        ...inspection,
        candidateRegionsWcs: [{ min: { x: 5, y: 0 }, max: { x: 1, y: 10 } }],
      }).success,
    ).toBe(false);
  });
});

/** The door draft with a beam whose footprint crosses the door's clear space. */
function withBeam(
  door: CadVerticalEvidence,
  beam: CadVerticalEvidence,
  ceilingHeightMm: number | null,
): CadEditableDraft {
  const base = draft(door, unknown, ceilingHeightMm);
  return cadEditableDraftSchema.parse({
    ...base,
    level: {
      ...base.level,
      structural: [
        {
          ...base.level.structural[0]!,
          id: "beam_a",
          kind: "beam",
          status: "confirmed",
          geometry: {
            shape: "rect",
            center: { x: 750, y: 0 },
            widthMm: 2000,
            depthMm: 300,
            rotationDeg: 0,
          },
          vertical: beam,
        },
      ],
    },
  });
}

describe("ceiling changes", () => {
  it("offers no door or window default that would reach above the ceiling", () => {
    expect(suggestedRange("door", 2100)).toEqual({ bottomMm: 0, topMm: 2100 });
    expect(suggestedRange("door", 2000)).toBeUndefined();
    expect(suggestedRange("window", 2000)).toBeUndefined();
    expect(suggestedRange("column", 2000)).toEqual({
      bottomMm: 0,
      topMm: 2000,
    });
    expect(isCeilingDependentDefault("column")).toBe(true);
    expect(isCeilingDependentDefault("beam")).toBe(true);
    expect(isCeilingDependentDefault("door")).toBe(false);
    expect(isCeilingDependentDefault("window")).toBe(false);
  });

  it("asks to reconfirm accepted ceiling-dependent defaults only", () => {
    // Columns and beams follow every ceiling change.
    expect(needsCadReconfirmation("column", assumed(0, 2700), 2700)).toBe(
      false,
    );
    expect(needsCadReconfirmation("column", assumed(0, 2700), 2800)).toBe(true);
    expect(needsCadReconfirmation("beam", assumed(2400, 2700), 2500)).toBe(
      true,
    );
    // Doors and windows keep their default unless it no longer fits.
    expect(needsCadReconfirmation("door", assumed(0, 2100), 3000)).toBe(false);
    expect(needsCadReconfirmation("window", assumed(900, 2100), 2400)).toBe(
      false,
    );
    expect(needsCadReconfirmation("door", assumed(0, 2100), 2000)).toBe(true);
    expect(needsCadReconfirmation("window", assumed(900, 2100), 2000)).toBe(
      true,
    );
    // Measured and entered values are never treated as proposals.
    for (const ceiling of [2000, 2800])
      for (const vertical of [measured, confirmed, unknown])
        expect(needsCadReconfirmation("column", vertical, ceiling)).toBe(false);
  });

  it("blocks 3D on stale assumptions without changing stored evidence", () => {
    const before = draft(assumed(0, 2100), assumed(0, 2700), 2700);
    expect(cadDraftDependencies(before)).toEqual({
      openingElevationIds: [],
      structuralElevationIds: [],
      structuralProjectionIds: [],
    });
    const raised = {
      ...before,
      level: { ...before.level, ceilingHeightMm: 2800 },
    };
    const snapshot = structuredClone(raised);
    expect(cadDraftDependencies(raised)).toEqual({
      openingElevationIds: [],
      structuralElevationIds: ["column_a"],
      structuralProjectionIds: [],
    });
    expect(cadSceneDependencies(raised).structuralElevationIds).toEqual([
      "column_a",
    ]);
    expect(raised).toEqual(snapshot);
    const lowered = {
      ...before,
      level: { ...before.level, ceilingHeightMm: 2000 },
    };
    expect(cadDraftDependencies(lowered)).toEqual({
      openingElevationIds: ["open_a"],
      structuralElevationIds: ["column_a"],
      structuralProjectionIds: [],
    });
    // Reconfirming at the new ceiling clears the dependency.
    const reconfirmed = draft(assumed(0, 2100), assumed(0, 2800), 2800);
    expect(cadDraftDependencies(reconfirmed).structuralElevationIds).toEqual(
      [],
    );
  });

  it("reports columns and beams above the ceiling whatever their origin", () => {
    for (const vertical of [
      { ...measured, bottomMm: 2300, topMm: 2700 },
      { ...confirmed, bottomMm: 2300, topMm: 2700 },
      assumed(2400, 2700),
    ]) {
      const level = withBeam(unknown, vertical, 2500).level;
      expect(cadCeilingIssues(level)).toEqual([
        expect.objectContaining({
          code: "STRUCTURE_ABOVE_CEILING",
          severity: "error",
          ref: { type: "structural", id: "beam_a" },
        }),
      ]);
      // Nothing is moved.
      expect(level.structural[0]!.vertical).toEqual(vertical);
    }
    expect(
      cadCeilingIssues(withBeam(unknown, assumed(2400, 2700), 2700).level),
    ).toEqual([]);
    expect(
      cadCeilingIssues(withBeam(unknown, assumed(2400, 2700), null).level),
    ).toEqual([]);
    const dismissed = withBeam(unknown, assumed(2400, 2700), 2500).level;
    dismissed.structural[0]!.status = "dismissed";
    expect(cadCeilingIssues(dismissed)).toEqual([]);
  });

  it("finds genuine beam and door clearance conflicts after a ceiling change", () => {
    const door = assumed(0, 2100);
    // Beam reconfirmed for a 2400 mm ceiling touches the door head: no clash.
    expect(
      cadOpeningClearanceIssues(
        withBeam(door, assumed(2100, 2400), 2400).level,
      ),
    ).toEqual([]);
    // Beam reconfirmed for a 2300 mm ceiling hangs into the doorway.
    expect(
      cadOpeningClearanceIssues(
        withBeam(door, assumed(2000, 2300), 2300).level,
      ),
    ).toEqual([
      expect.objectContaining({
        code: "OPENING_STRUCTURE_CLASH",
        ref: { type: "opening", id: "open_a" },
      }),
    ]);
  });
});
