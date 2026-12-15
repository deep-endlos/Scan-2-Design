import { z } from "zod";
import {
  CAD_ENGINE_SCHEMA_VERSION,
  CAD_MM_PER_UNIT,
  cadEngineContextSchema,
  cadEngineDiagnosticSchema,
  cadEngineResponseSchema,
  cadExtractionOverridesSchema,
  cadInspectionSchema,
  cadRegistrationSchema,
  cadReviewCodeSchema,
} from "./cad-engine.js";
import {
  CAD_DRAFT_MAX_COORDINATE_MM,
  CAD_DRAFT_MAX_EXTENT_MM,
  cadEditableDraftSchema,
  cadV3IdSchema,
  cadV3SourceRefSchema,
} from "./cad-v3-draft.js";
import { bounds2dSchema, dxfUnitsSchema } from "./source.js";

const id = cadV3IdSchema;
const sha256 = z.string().regex(/^[\da-f]{64}$/u);
const status = z.enum(["automatic", "user"]);
const wallMode = z.enum(["centerline", "double_line"]);
const unitEvidence = z.enum(["header", "dimension", "geometry", "user"]);
const regionWcs = bounds2dSchema.refine(
  ({ min, max }) => min.x < max.x && min.y < max.y,
  "Selected region must be ordered and nondegenerate.",
);
const sourceRefs = z.array(cadV3SourceRefSchema).max(512);
const candidateIds = z.array(id).max(512);
const coordinate = z
  .number()
  .min(-CAD_DRAFT_MAX_COORDINATE_MM)
  .max(CAD_DRAFT_MAX_COORDINATE_MM);
const xy = z.strictObject({ x: coordinate, y: coordinate });
const issue = z.strictObject({
  code: id,
  messageKey: id,
  state: z.enum(["warning", "unresolved", "unsupported"]),
  sourceRefs,
  candidateIds,
  pointMm: xy.optional(),
});
const unresolved = z.array(issue).max(2048);
const stage = z
  .strictObject({
    name: z.enum([
      "read",
      "unit_inference",
      "classification",
      "normalization",
      "region_selection",
      "wall_reconstruction",
      "opening_detection",
      "scoped_opening_detection",
      "opening_association",
      "structure_detection",
      "room_polygonization",
      "validation",
    ]),
    elapsedMs: z.int().nonnegative(),
    inputCount: z.int().nonnegative(),
    outputCount: z.int().nonnegative(),
    rejectedCount: z.int().nonnegative().optional(),
    issueCount: z.int().nonnegative().optional(),
    candidateCount: z.int().nonnegative().optional(),
    budgetUsed: z.int().nonnegative().optional(),
  })
  .refine((row) => (row.rejectedCount ?? 0) <= row.inputCount);
const element = z.strictObject({
  kind: z.enum(["wall", "opening", "structural", "room"]),
  id,
  sourceRefs,
  relation: z.enum(["direct", "derived_from", "supported_by"]),
  candidateIds,
  origin: z.literal("geometry").optional(),
  thicknessBasis: z
    .enum(["paired_faces", "footprint", "user_confirmed", "nominal"])
    .optional(),
});

const aperture = z
  .strictObject({ a: xy, b: xy })
  .refine(
    ({ a, b }) =>
      (a.x !== b.x || a.y !== b.y) &&
      Math.hypot(a.x - b.x, a.y - b.y) <= CAD_DRAFT_MAX_EXTENT_MM,
  );
const openingAssociation = z.discriminatedUnion("state", [
  z
    .strictObject({
      state: z.enum(["attached", "gap_supported"]),
      hypothesisId: id,
      openingId: id,
      wallId: id,
      wallCandidateId: id.optional(),
      gapId: id.optional(),
      selectedAxisMm: aperture,
      sourceRefs: sourceRefs.min(1),
    })
    .refine(({ state, wallCandidateId, gapId }) =>
      state === "attached" ? !!wallCandidateId : !!gapId,
    ),
  z.strictObject({
    state: z.enum(["unresolved", "unsupported"]),
    hypothesisId: id,
    reason: id,
    competingHostIds: candidateIds,
    sourceRefs,
  }),
]);

export const cadExtractionStrategySchema = z.enum([
  "step1",
  "geometry",
  "confirmed",
]);
const engineConfig = {
  configSha256: sha256,
  overrides: cadExtractionOverridesSchema,
  strategy: cadExtractionStrategySchema.optional(),
  // Present when plan-detector hints corroborated evidence: the exact model used.
  vision: z
    .strictObject({
      modelSha256: sha256,
      hintCount: z.number().int().positive().max(100_000),
    })
    .optional(),
};
export const cadExtractionTraceV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  sourceSha256: sha256,
  ...engineConfig,
  selected: z.strictObject({
    unit: dxfUnitsSchema,
    unitEvidence,
    wallMode,
    wallModeDecision: status,
    regionWcs,
    regionDecision: status,
  }),
  stages: z.array(stage).max(16),
  elements: z.array(element).max(24_576),
  unresolved,
  openingAssociations: z.array(openingAssociation).max(8192),
});

export const CAD_V3_REVIEW_MAX_BYTES = 256 * 1024;
export const cadV3ReviewEvidenceSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    sourceSha256: sha256,
    ...engineConfig,
    selected: z
      .strictObject({
        unit: dxfUnitsSchema.optional(),
        unitEvidence: unitEvidence.optional(),
        wallMode: wallMode.optional(),
        wallModeDecision: status.optional(),
        regionWcs: regionWcs.optional(),
        regionDecision: status.optional(),
      })
      .refine(
        (selected) =>
          !!selected.unit === !!selected.unitEvidence &&
          !!selected.wallMode === !!selected.wallModeDecision &&
          !!selected.regionWcs === !!selected.regionDecision,
      ),
    unresolved,
  })
  .refine(
    (value) =>
      new TextEncoder().encode(JSON.stringify(value)).length <=
      CAD_V3_REVIEW_MAX_BYTES,
  );

const extractFields = {
  schemaVersion: z.literal(CAD_ENGINE_SCHEMA_VERSION),
  context: cadEngineContextSchema,
  operation: z.literal("extract"),
  engineVersion: id,
  diagnostics: z.array(cadEngineDiagnosticSchema).max(128),
};

function sameBounds(
  left: z.infer<typeof regionWcs>,
  right: z.infer<typeof regionWcs>,
) {
  return (
    left.min.x === right.min.x &&
    left.min.y === right.min.y &&
    left.max.x === right.max.x &&
    left.max.y === right.max.y
  );
}

type Trace = z.infer<typeof cadExtractionTraceV1Schema>;
type Selection = z.infer<typeof cadV3ReviewEvidenceSchema>["selected"];
function matchesOverrides(selected: Selection, overrides: Trace["overrides"]) {
  return (
    (overrides.unit === undefined
      ? selected.unitEvidence !== "user"
      : selected.unit === overrides.unit && selected.unitEvidence === "user") &&
    (overrides.wallMode === undefined
      ? selected.wallModeDecision !== "user"
      : selected.wallMode === overrides.wallMode &&
        selected.wallModeDecision === "user") &&
    (overrides.regionWcs === undefined
      ? selected.regionDecision !== "user"
      : !!selected.regionWcs &&
        sameBounds(selected.regionWcs, overrides.regionWcs) &&
        selected.regionDecision === "user")
  );
}

export const cadV3ExtractSuccessSchema = z
  .strictObject({
    ...extractFields,
    status: z.literal("ok"),
    registration: cadRegistrationSchema,
    draft: cadEditableDraftSchema,
    trace: cadExtractionTraceV1Schema,
  })
  .superRefine(({ context, registration, draft, trace }, ctx) => {
    const addIssue = (message: string) =>
      ctx.addIssue({ code: "custom", message });
    const { selected } = trace;
    const factor = CAD_MM_PER_UNIT[selected.unit];
    const { min, max } = selected.regionWcs;
    if (
      registration.sourceId !== context.sourceId ||
      registration.dxfSha256 !== context.artifact.sha256 ||
      trace.sourceSha256 !== context.artifact.sha256 ||
      registration.measurement.unit !== selected.unit ||
      !matchesOverrides(selected, trace.overrides) ||
      [min.x, min.y, max.x, max.y].some(
        (value) => Math.abs(value * factor) > CAD_DRAFT_MAX_COORDINATE_MM,
      ) ||
      (max.x - min.x) * factor > CAD_DRAFT_MAX_EXTENT_MM ||
      (max.y - min.y) * factor > CAD_DRAFT_MAX_EXTENT_MM
    )
      addIssue(
        "Registration and selected metric frame must match extraction lineage.",
      );

    const { walls, rooms, structural, openings } = draft.level;
    if (
      draft.level.ceilingHeightMm !== null ||
      walls.some(
        ({ heightMm, source }) =>
          heightMm !== undefined || source.kind !== "dxf",
      )
    )
      addIssue(
        "Initial extraction requires authored walls and explicit unresolved ceiling height.",
      );
    const kinds = new Map<string, Trace["elements"][number]["kind"]>();
    for (const wall of walls) kinds.set(wall.id, "wall");
    for (const room of rooms) kinds.set(room.id, "room");
    for (const opening of openings) kinds.set(opening.id, "opening");
    for (const structure of structural) kinds.set(structure.id, "structural");
    const lineage = new Map<string, Trace["elements"][number]>();
    const assisted =
      trace.strategy === "geometry" || trace.strategy === "confirmed";
    for (const row of trace.elements) {
      if (
        lineage.has(row.id) ||
        kinds.get(row.id) !== row.kind ||
        (row.kind !== "room" &&
          (!row.sourceRefs.length || !row.candidateIds.length)) ||
        (row.kind === "wall"
          ? !row.thicknessBasis || (row.origin === "geometry") !== assisted
          : row.thicknessBasis !== undefined || row.origin !== undefined)
      )
        addIssue(
          "Trace element must match draft geometry and retain its support.",
        );
      lineage.set(row.id, row);
    }
    if (lineage.size !== kinds.size)
      addIssue("Every draft feature requires a trace element.");
    for (const feature of [...openings, ...structural]) {
      const refs = new Set(
        lineage.get(feature.id)?.sourceRefs.map((ref) => JSON.stringify(ref)),
      );
      if (
        feature.vertical.status === "user_confirmed" ||
        feature.vertical.status === "assumed" ||
        feature.vertical.sourceRefs.some(
          (ref) => !refs.has(JSON.stringify(ref)),
        )
      )
        addIssue(
          "Extraction cannot assert user confirmation or unlinked vertical evidence.",
        );
    }
    const openingsById = new Map(
      openings.map((opening) => [opening.id, opening]),
    );
    const matchedOpenings = new Set<string>();
    const hypotheses = new Set<string>();
    for (const association of trace.openingAssociations) {
      if (hypotheses.has(association.hypothesisId))
        addIssue("Duplicate opening association.");
      hypotheses.add(association.hypothesisId);
      if (!("openingId" in association)) continue;
      const host = lineage.get(association.wallId);
      if (
        matchedOpenings.has(association.openingId) ||
        openingsById.get(association.openingId)?.wallId !==
          association.wallId ||
        !lineage
          .get(association.openingId)
          ?.candidateIds.includes(association.hypothesisId) ||
        (association.wallCandidateId &&
          !host?.candidateIds.includes(association.wallCandidateId))
      )
        addIssue(
          "Resolved opening association must match its canonical opening and host.",
        );
      matchedOpenings.add(association.openingId);
    }
    if (matchedOpenings.size !== openings.length)
      addIssue("Each opening requires a resolved association.");
    if (
      new Set(trace.stages.map(({ name }) => name)).size !== trace.stages.length
    )
      addIssue("Duplicate stage observation.");
  });

export const cadV3ExtractReviewSchema = z
  .strictObject({
    ...extractFields,
    status: z.literal("review_required"),
    inspection: cadInspectionSchema,
    reasons: z.array(cadReviewCodeSchema).min(1).max(8),
    reviewEvidence: cadV3ReviewEvidenceSchema,
  })
  .refine(
    ({ context, reviewEvidence }) =>
      context.artifact.sha256 === reviewEvidence.sourceSha256 &&
      matchesOverrides(reviewEvidence.selected, reviewEvidence.overrides),
  );

/** Agent 21 parses this union at the existing byte-limited engine boundary. */
export const cadPublicationEngineResponseSchema = z.union([
  cadV3ExtractSuccessSchema,
  cadV3ExtractReviewSchema,
  cadEngineResponseSchema,
]);

export const cadTraceRefSchema = z.strictObject({
  schemaVersion: z.literal(1),
  projectId: id,
  sourceId: id,
  jobId: id,
  attempt: z.int().positive(),
  floorplanVersionId: id,
  version: z.int().positive(),
  sourceSha256: sha256,
});

export const cadStoredEvidenceSchema = z
  .strictObject({
    ref: cadTraceRefSchema,
    artifact: cadEngineContextSchema.shape.artifact,
    engineVersion: id,
    diagnostics: extractFields.diagnostics,
    trace: cadExtractionTraceV1Schema,
  })
  .refine(
    ({ ref, artifact, trace }) =>
      ref.sourceSha256 === trace.sourceSha256 &&
      artifact.sha256 === trace.sourceSha256,
  );

export const cadPublishedDraftSchema = z
  .strictObject({
    registration: cadRegistrationSchema,
    traceRef: cadTraceRefSchema,
    // Captured at publication. Later edits retain the original import findings.
    importChecks: z
      .array(
        z.enum([
          "scale",
          "faces",
          "thickness",
          "alignment",
          "closure",
          "rooms",
          "openings",
          "inferred",
        ]),
      )
      .max(8)
      .optional(),
    draft: cadEditableDraftSchema,
  })
  .refine(
    ({ registration, traceRef }) =>
      registration.sourceId === traceRef.sourceId &&
      registration.dxfSha256 === traceRef.sourceSha256,
  );

export type CadV3ExtractSuccess = z.infer<typeof cadV3ExtractSuccessSchema>;
export type CadV3ExtractReview = z.infer<typeof cadV3ExtractReviewSchema>;
export type CadTraceRef = z.infer<typeof cadTraceRefSchema>;
export type CadStoredEvidence = z.infer<typeof cadStoredEvidenceSchema>;
export type CadPublishedDraft = z.infer<typeof cadPublishedDraftSchema>;
