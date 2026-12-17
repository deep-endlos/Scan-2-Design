import { z } from "zod";
import {
  FloorplanIntegrityError,
  assertFloorplanIntegrity,
  levelSchema,
  openingSchema,
  nicheError,
  pointSchema,
  roomSchema,
  structuralElementSchema,
  structuralGeometrySchema,
  wallNodeSchema,
  wallSchema,
} from "./floorplan.js";
import type { FloorplanDocument, Level } from "./floorplan.js";
import {
  cadDesignDefaultsPolicy,
  suggestedRange,
  type CadDefaultFeatureKind,
} from "./cad-design-defaults.js";
import {
  CAD_DERIVED_HANDLE_PATTERN,
  cadDerivedInsertStepSchema,
  cadEntityRefSchema,
} from "./cad.js";

export const CAD_DRAFT_MAX_BYTES = 2 * 1024 * 1024;
export const CAD_DRAFT_MAX_COORDINATE_MM = 1_000_000_000;
export const CAD_DRAFT_MAX_EXTENT_MM = 10_000_000;
export const CAD_V3_LEVEL_DATUM = "level_floor";
export const cadV3IdSchema = z.string().min(1).max(128);
const authoredHandle = z.string().regex(/^[1-9a-f][a-f0-9]{0,15}$/iu);
const block = z.string().min(1).max(1024);
const authoredInsertStep = z.strictObject({
  handle: authoredHandle,
  block,
  row: z.int().nonnegative(),
  column: z.int().nonnegative(),
});
// An INSERT without an authored handle (legacy and R12 files) carries a
// derived token. Authored steps keep their original strict shape.
const insertPath = z
  .array(
    z.union([authoredInsertStep, cadDerivedInsertStepSchema.extend({ block })]),
  )
  .max(32);
const authoredSourceRef = cadEntityRefSchema.options[0].extend({
  handle: authoredHandle,
  insertPath,
});
/**
 * Additive reference for an entity without an authored handle. The token is
 * derived from the verified source SHA-256, the entity's file-order ordinal
 * and its type, and never matches the authored handle grammar.
 */
const derivedSourceRef = cadEntityRefSchema.options[1].extend({
  handle: z.string().regex(CAD_DERIVED_HANDLE_PATTERN),
  insertPath,
});
export const cadV3SourceRefSchema = z.union([
  authoredSourceRef,
  derivedSourceRef,
]);
export type CadV3SourceRef = z.infer<typeof cadV3SourceRefSchema>;
export function isDerivedSourceRef(ref: CadV3SourceRef) {
  return (
    ("provenance" in ref && ref.provenance === "derived") ||
    ref.insertPath.some((step) => "provenance" in step)
  );
}
const sourceRefs = z.array(cadV3SourceRefSchema).max(512);
const datum = {
  datum: cadV3IdSchema,
  bottomMm: z
    .number()
    .min(-CAD_DRAFT_MAX_EXTENT_MM)
    .max(CAD_DRAFT_MAX_EXTENT_MM),
  topMm: z.number().min(-CAD_DRAFT_MAX_EXTENT_MM).max(CAD_DRAFT_MAX_EXTENT_MM),
};
export const cadVerticalEvidenceSchema = z
  .discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("unknown"),
      reason: z.enum(["source_is_planar", "no_elevation_data"]),
      sourceRefs,
    }),
    z.strictObject({
      status: z.literal("measured"),
      ...datum,
      sourceRefs: sourceRefs.min(1),
    }),
    z.strictObject({
      status: z.literal("user_confirmed"),
      ...datum,
      confirmationId: cadV3IdSchema,
      sourceRefs,
    }),
    /**
     * Additive: the user accepted a suggested design default. The range must
     * equal the named policy's value for the feature kind and current
     * ceiling, which the server checks. It satisfies 3D readiness like a
     * confirmed value but is never a measurement. confirmationId is shared
     * by every feature accepted in one batch.
     */
    z.strictObject({
      status: z.literal("assumed"),
      policyId: cadV3IdSchema,
      ...datum,
      confirmationId: cadV3IdSchema,
      sourceRefs,
    }),
  ])
  .refine(
    (value) => value.status === "unknown" || value.topMm > value.bottomMm,
    {
      message: "The vertical top must be above the bottom.",
    },
  );

const coordinate = z
  .number()
  .min(-CAD_DRAFT_MAX_COORDINATE_MM)
  .max(CAD_DRAFT_MAX_COORDINATE_MM);
const draftPoint = pointSchema.extend({ x: coordinate, y: coordinate });
const dimension = z.number().positive().max(CAD_DRAFT_MAX_EXTENT_MM);
const ring = z
  .array(draftPoint)
  .min(3)
  .max(4096)
  .refine((points) => {
    const origin = points[0]!;
    let twiceArea = 0;
    for (const [index, point] of points.entries()) {
      const next = points[(index + 1) % points.length]!;
      twiceArea +=
        (point.x - origin.x) * (next.y - origin.y) -
        (next.x - origin.x) * (point.y - origin.y);
    }
    return twiceArea !== 0;
  }, "A draft ring must enclose an area.");

const draftStructure = structuralElementSchema
  .omit({ elevation: true })
  .extend({
    id: cadV3IdSchema,
    reason: z.string().max(512).optional(),
    confidence: structuralElementSchema.shape.confidence.optional(),
    geometry: z.union([
      structuralGeometrySchema.options[0].extend({
        center: draftPoint,
        widthMm: dimension,
        depthMm: dimension,
      }),
      structuralGeometrySchema.options[1]
        .extend({
          a: draftPoint,
          b: draftPoint,
          widthMm: dimension,
          depthMm: dimension,
        })
        .refine(({ a, b }) => a.x !== b.x || a.y !== b.y),
      z.strictObject({
        shape: z.literal("polygon"),
        outline: ring,
        holes: z.array(ring).max(64),
      }),
    ]),
    vertical: cadVerticalEvidenceSchema,
  });
const draftOpening = openingSchema
  .omit({ heightMm: true, sillHeightMm: true })
  .extend({
    id: cadV3IdSchema,
    wallId: cadV3IdSchema,
    offsetMm: z.number().min(0).max(CAD_DRAFT_MAX_EXTENT_MM),
    widthMm: dimension,
    vertical: cadVerticalEvidenceSchema,
  });
const draftLevel = levelSchema.omit({ underlay: true }).extend({
  id: cadV3IdSchema,
  name: z.string().min(1).max(256),
  index: z.literal(0),
  elevationMm: z.literal(0),
  ceilingHeightMm: dimension.nullable(),
  nodes: z
    .array(wallNodeSchema.extend({ ...draftPoint.shape, id: cadV3IdSchema }))
    .max(16_384),
  walls: z
    .array(
      wallSchema.extend({
        id: cadV3IdSchema,
        startNodeId: cadV3IdSchema,
        endNodeId: cadV3IdSchema,
        thicknessMm: dimension,
        heightMm: dimension.optional(),
        source: wallSchema.shape.source.extend({
          ref: cadV3IdSchema.optional(),
        }),
      }),
    )
    .min(1)
    .max(8192),
  openings: z.array(draftOpening).max(8192),
  structural: z.array(draftStructure).max(8192),
  rooms: z
    .array(
      roomSchema.extend({
        id: cadV3IdSchema,
        label: z.string().max(512),
        polygon: ring,
        holes: z.array(ring).max(64),
        boundaryWallIds: z.array(cadV3IdSchema).min(1).max(8192),
      }),
    )
    .max(4096),
});

export const cadEditableDraftSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    units: z.literal("mm"),
    frame: z.literal("absolute_wcs_mm"),
    level: draftLevel,
  })
  .superRefine((draft, ctx) => {
    const level = draft.level;
    const addReferenceIssue = (path: (string | number)[], message: string) =>
      ctx.addIssue({
        code: "custom",
        path: ["level", ...path],
        message,
        params: { rule: "references" },
      });
    const nodes = new Map(level.nodes.map((node) => [node.id, node]));
    const wallIds = new Map<string, number>();
    const ids = new Set([level.id]);
    for (const group of [
      "nodes",
      "walls",
      "openings",
      "rooms",
      "structural",
    ] as const) {
      for (const [index, { id }] of level[group].entries()) {
        if (ids.has(id))
          addReferenceIssue(
            [group, index, "id"],
            "Duplicate draft element ID.",
          );
        ids.add(id);
      }
    }
    for (const [index, wall] of level.walls.entries()) {
      const a = nodes.get(wall.startNodeId);
      const b = nodes.get(wall.endNodeId);
      const length = a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
      if (!length || length > CAD_DRAFT_MAX_EXTENT_MM)
        addReferenceIssue(
          ["walls", index, "endNodeId"],
          "Wall requires valid, distinct, bounded endpoints.",
        );
      wallIds.set(wall.id, length);
    }
    const hosts = new Map(level.walls.map((w) => [w.id, w]));
    for (const [index, opening] of level.openings.entries()) {
      const host = hosts.get(opening.wallId);
      if (opening.niche && host) {
        const v = opening.vertical;
        const error =
          v.status === "user_confirmed"
            ? nicheError(
                {
                  ...opening,
                  heightMm: v.topMm - v.bottomMm,
                  sillHeightMm: v.bottomMm,
                },
                host,
              )
            : "Confirm niche dimensions.";
        if (error) addReferenceIssue(["openings", index, "niche"], error);
      }
      const length = wallIds.get(opening.wallId) ?? 0;
      if (opening.offsetMm + opening.widthMm > length + 0.000001)
        addReferenceIssue(
          ["openings", index, "wallId"],
          "Opening must fit its draft host wall.",
        );
    }
    for (const [index, room] of level.rooms.entries()) {
      if (room.boundaryWallIds.some((id) => !wallIds.has(id)))
        addReferenceIssue(
          ["rooms", index, "boundaryWallIds"],
          "Room references an absent draft wall.",
        );
    }
    if (
      new TextEncoder().encode(JSON.stringify(draft)).length >
      CAD_DRAFT_MAX_BYTES
    )
      ctx.addIssue({
        code: "custom",
        path: ["level"],
        message: "Draft exceeds its byte budget.",
      });
  });

export type CadEditableDraft = z.infer<typeof cadEditableDraftSchema>;
export type CadVerticalEvidence = z.infer<typeof cadVerticalEvidenceSchema>;
export type CadAssumedVertical = Extract<
  CadVerticalEvidence,
  { status: "assumed" }
>;
type DraftLevel = CadEditableDraft["level"];

/**
 * Whether an assumed range is exactly the named policy's default for the
 * feature kind at the given ceiling. Unknown policies never match.
 */
export function matchesCadDesignDefault(
  kind: CadDefaultFeatureKind,
  vertical: CadAssumedVertical,
  ceilingHeightMm: number | null,
) {
  const policy = cadDesignDefaultsPolicy(vertical.policyId);
  const range = policy && suggestedRange(kind, ceilingHeightMm, policy);
  return (
    !!range &&
    vertical.datum === CAD_V3_LEVEL_DATUM &&
    vertical.bottomMm === range.bottomMm &&
    vertical.topMm === range.topMm
  );
}
/**
 * An accepted default that no longer equals its policy's value at the current
 * ceiling. Its stored record, confirmation id and earlier versions are kept;
 * it blocks 3D until the user reconfirms or enters a value. Columns and beams
 * follow every ceiling change; doors and windows only when their default no
 * longer fits under the ceiling.
 */
export function needsCadReconfirmation(
  kind: CadDefaultFeatureKind,
  vertical: CadVerticalEvidence,
  ceilingHeightMm: number | null,
) {
  return (
    vertical.status === "assumed" &&
    !matchesCadDesignDefault(kind, vertical, ceilingHeightMm)
  );
}

type DependentElement =
  DraftLevel["openings"][number] | DraftLevel["structural"][number];

function levelRange(vertical: CadVerticalEvidence) {
  if (vertical.status === "unknown" || vertical.datum !== CAD_V3_LEVEL_DATUM)
    return null;
  return { bottomMm: vertical.bottomMm, topMm: vertical.topMm };
}

function representsStructure(element: DraftLevel["structural"][number]) {
  return (
    element.geometry.shape !== "polygon" && element.confidence !== undefined
  );
}

/** Readiness dependencies for the existing V1 validation/scene path. */
export function cadDraftDependencies(draft: CadEditableDraft) {
  const { openings, structural, ceilingHeightMm } = draft.level;
  const active = structural.filter(({ status }) => status !== "dismissed");
  const stale = ({ kind, vertical }: DependentElement) =>
    needsCadReconfirmation(kind, vertical, ceilingHeightMm);
  const hasRange = (element: DependentElement) =>
    levelRange(element.vertical) !== null && !stale(element);
  return {
    openingElevationIds: openings
      .filter((opening) => {
        const range = levelRange(opening.vertical);
        return !range || range.bottomMm < 0 || stale(opening);
      })
      .map(({ id }) => id),
    structuralElevationIds: active
      .filter((element) => !hasRange(element))
      .map(({ id }) => id),
    structuralProjectionIds: active
      .filter((element) => hasRange(element) && !representsStructure(element))
      .map(({ id }) => id),
  };
}

export function hasCadDraftDependencies(draft: CadEditableDraft) {
  return Object.values(cadDraftDependencies(draft)).some(
    (ids) => ids.length > 0,
  );
}

/** Compatibility geometry. The draft remains authoritative for V3 2D and readiness. */
export function projectCadDraft(draft: CadEditableDraft): FloorplanDocument {
  const { openings, structural, ...plan } = draft.level;
  const level: Level = {
    ...plan,
    openings: openings.flatMap(({ vertical, ...opening }) => {
      const range = levelRange(vertical);
      return range && range.bottomMm >= 0
        ? [
            {
              ...opening,
              heightMm: range.topMm - range.bottomMm,
              sillHeightMm: range.bottomMm,
            },
          ]
        : [];
    }),
    structural: structural.flatMap(
      ({ vertical, geometry, confidence, ...structure }) => {
        const elevation = levelRange(vertical);
        return structure.status !== "dismissed" &&
          elevation &&
          geometry.shape !== "polygon" &&
          confidence !== undefined
          ? [{ ...structure, geometry, confidence, elevation }]
          : [];
      },
    ),
  };
  return { schemaVersion: 1, units: "mm", levels: [level] };
}

export function isCadDraftProjection(
  draft: CadEditableDraft,
  document: FloorplanDocument,
) {
  try {
    assertFloorplanIntegrity(document);
    const parsed = levelSchema.array().parse(projectCadDraft(draft).levels);
    return (
      JSON.stringify(parsed) ===
      JSON.stringify(levelSchema.array().parse(document.levels))
    );
  } catch (error) {
    if (error instanceof FloorplanIntegrityError || error instanceof z.ZodError)
      return false;
    throw error;
  }
}
