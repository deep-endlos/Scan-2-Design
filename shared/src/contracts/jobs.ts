import { z } from "zod";
import {
  cadExtractionOverridesSchema,
  cadInspectionSchema,
  cadReviewCodeSchema,
} from "./cad-engine.js";
import {
  cadExtractionStrategySchema,
  cadV3ReviewEvidenceSchema,
} from "./cad-v3-publication.js";
import { errorBodySchema } from "./errors.js";
import {
  floorplanDocumentSchema,
  idSchema,
  structuralElementSchema,
} from "./floorplan.js";
import {
  dxfInfoSchema,
  layerPreviewSchema,
  normalizeSourceRequestSchema,
  pdfInfoSchema,
  pdfPageSchema,
  rasterInfoSchema,
  sourceValidationSchema,
} from "./source.js";
import {
  timestampSchema,
  validationStageSchema,
  versionNumberSchema,
  versionValidationSchema,
} from "./validation.js";

export const JOB_QUEUE_NAMES = {
  "source-validate": "sd:inspect",
  "dxf-inspect": "sd:inspect",
  "image-inspect": "sd:inspect",
  "pdf-rasterize": "sd:rasterize",
  "dxf-normalize": "sd:normalize",
  "cad-process": "sd:normalize",
  validate: "sd:validate",
} as const;
export const DEFAULT_QUEUE_PREFIX = "sd";
export const jobKindSchema = z.enum(
  Object.keys(JOB_QUEUE_NAMES) as (keyof typeof JOB_QUEUE_NAMES)[],
);
export const jobStatusSchema = z.enum(["queued", "running", "done", "failed"]);

const identity = { jobId: idSchema, projectId: idSchema, sourceId: idSchema };
const uncalibrated = { ...identity, baseVersion: z.null() };
export const jobPayloadSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...uncalibrated, kind: z.literal("source-validate") }),
  z.strictObject({ ...uncalibrated, kind: z.literal("dxf-inspect") }),
  z.strictObject({
    ...uncalibrated,
    kind: z.literal("cad-process"),
    engine: z.literal("v3").optional(),
    overrides: cadExtractionOverridesSchema.optional(),
    editableDraft: z.literal(true).optional(),
  }),
  z.strictObject({ ...uncalibrated, kind: z.literal("image-inspect") }),
  z.strictObject({
    ...uncalibrated,
    kind: z.literal("pdf-rasterize"),
    page: pdfPageSchema,
  }),
  z.strictObject({
    ...uncalibrated,
    kind: z.literal("dxf-normalize"),
    normalize: normalizeSourceRequestSchema,
  }),
  z.strictObject({
    ...identity,
    kind: z.literal("validate"),
    baseVersion: versionNumberSchema,
    stage: validationStageSchema,
  }),
]);

export const structuralHintSchema = structuralElementSchema
  .pick({
    kind: true,
    geometry: true,
    confidence: true,
    reason: true,
  })
  .extend({ ref: z.string().optional() });
export const normalizationWarningSchema = z.strictObject({
  code: z.enum([
    "CURVE_FLATTENED",
    "UNPAIRED_WALL_SEGMENT",
    "OPENING_UNATTACHED",
    "DEGENERATE_SEGMENT",
    "BLOCK_UNRESOLVED",
    "UNSUPPORTED_ENTITY",
    "DUPLICATE_WALL",
    "INVALID_STRUCTURAL_HINT",
  ]),
  message: z.string().min(1),
  layer: z.string().optional(),
  ref: z.string().optional(),
});
export const normalizationReportSchema = z.strictObject({
  counts: z.strictObject({
    walls: z.int().nonnegative(),
    openings: z.int().nonnegative(),
    structuralHints: z.int().nonnegative(),
  }),
  warnings: z.array(normalizationWarningSchema),
  droppedEntities: z.int().nonnegative(),
});

// Raw processor output. The publication port persists this as an immutable version.
export const dxfNormalizationSchema = z.strictObject({
  document: floorplanDocumentSchema,
  normalizationReport: normalizationReportSchema,
  structuralHints: z.array(structuralHintSchema),
});
export const jobResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("source-validate"),
    validation: sourceValidationSchema,
  }),
  z.strictObject({
    kind: z.literal("dxf-inspect"),
    dxfInfo: dxfInfoSchema,
    layerPreview: layerPreviewSchema,
  }),
  z.strictObject({
    kind: z.literal("image-inspect"),
    raster: rasterInfoSchema,
  }),
  z.strictObject({
    kind: z.literal("pdf-rasterize"),
    pdf: pdfInfoSchema,
    raster: rasterInfoSchema,
  }),
  z.strictObject({
    kind: z.literal("dxf-normalize"),
    floorplanVersionId: idSchema,
    version: versionNumberSchema,
    normalizationReport: normalizationReportSchema,
  }),
  z.strictObject({
    kind: z.literal("cad-process"),
    outcome: z.discriminatedUnion("status", [
      z.strictObject({
        status: z.literal("review_required"),
        inspection: cadInspectionSchema,
        reasons: z.array(cadReviewCodeSchema).min(1).max(8),
        overrides: cadExtractionOverridesSchema.optional(),
        v3: z
          .strictObject({
            engineVersion: z.string().min(1).max(128),
            evidence: cadV3ReviewEvidenceSchema,
          })
          .optional(),
      }),
      z.strictObject({
        status: z.literal("extracted"),
        floorplanVersionId: idSchema,
        version: versionNumberSchema,
        strategy: cadExtractionStrategySchema.optional(),
      }),
    ]),
  }),
  z.strictObject({
    kind: z.literal("validate"),
    validation: versionValidationSchema,
  }),
]);

const jobFields = {
  id: idSchema,
  projectId: idSchema,
  sourceId: idSchema,
  kind: jobKindSchema,
  progress: z.int().min(0).max(100),
  attempts: z.int().nonnegative(),
  createdAt: timestampSchema,
  startedAt: timestampSchema.optional(),
};
export const jobSchema = z
  .discriminatedUnion("status", [
    z.strictObject({ ...jobFields, status: z.literal("queued") }),
    z.strictObject({ ...jobFields, status: z.literal("running") }),
    z.strictObject({
      ...jobFields,
      status: z.literal("done"),
      finishedAt: timestampSchema,
      result: jobResultSchema,
    }),
    z.strictObject({
      ...jobFields,
      status: z.literal("failed"),
      finishedAt: timestampSchema,
      error: errorBodySchema,
      retryable: z.boolean(),
    }),
  ])
  .refine(
    (job) =>
      job.status !== "done" ||
      (job.kind === job.result.kind && job.progress === 100),
    "Completed jobs must have matching results and 100% progress.",
  );

export type JobKind = z.infer<typeof jobKindSchema>;
export type JobStatus = z.infer<typeof jobStatusSchema>;
export type QueueName = (typeof JOB_QUEUE_NAMES)[JobKind];
export type JobPayload = z.infer<typeof jobPayloadSchema>;
export type JobPayloadFor<K extends JobKind> = Extract<JobPayload, { kind: K }>;
export type StructuralHint = z.infer<typeof structuralHintSchema>;
export type NormalizationWarning = z.infer<typeof normalizationWarningSchema>;
export type NormalizationReport = z.infer<typeof normalizationReportSchema>;
export type DxfNormalization = z.infer<typeof dxfNormalizationSchema>;
export type JobResult = z.infer<typeof jobResultSchema>;
export type JobResultFor<K extends JobKind> = Extract<JobResult, { kind: K }>;
export type Job = z.infer<typeof jobSchema>;

/** BullMQ uses the final segment as the queue name and the namespace as the Redis prefix. */
export function getJobQueue(kind: JobKind, prefix = DEFAULT_QUEUE_PREFIX) {
  const qualified = JOB_QUEUE_NAMES[kind];
  const name = qualified.slice(DEFAULT_QUEUE_PREFIX.length + 1);
  return { name, prefix };
}
