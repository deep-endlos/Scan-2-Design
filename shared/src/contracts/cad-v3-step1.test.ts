import { describe, expect, it } from "vitest";
import {
  CAD_DESIGN_DEFAULTS,
  CAD_RESIDENTIAL_DEFAULTS_V1,
  cadDesignDefaultsPolicy,
  suggestedRange,
} from "./cad-design-defaults.js";
import {
  cadDraftDependencies,
  cadEditableDraftSchema,
  cadV3SourceRefSchema,
  cadVerticalEvidenceSchema,
  isDerivedSourceRef,
  matchesCadDesignDefault,
  projectCadDraft,
  type CadEditableDraft,
  type CadVerticalEvidence,
} from "./cad-v3-draft.js";
import { cadEntityRefSchema } from "./cad.js";
import { cadInspectionSchema } from "./cad-engine.js";
import { DEFAULT_CEILING_HEIGHT_MM } from "./source.js";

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
