import { z } from "zod";
import { errorBodySchema } from "./errors.js";
import { idSchema } from "./floorplan.js";
import { timestampSchema, versionNumberSchema } from "./validation.js";

// Scanner lifecycle payloads. roomplan-api.openapi.yaml is the wire reference.

export const MAX_SCAN_ASSET_BYTES = 50 * 1024 * 1024;
export const MAX_SCAN_THUMBNAIL_BYTES = 5 * 1024 * 1024;

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const assetFields = (maximum: number) => ({
  byteLength: z.int().min(1).max(maximum),
  sha256: sha256Schema,
});

export const scanAssetRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("captured_structure_json"),
    mediaType: z.literal("application/json"),
    ...assetFields(MAX_SCAN_ASSET_BYTES),
  }),
  z.strictObject({
    kind: z.literal("usdz"),
    mediaType: z.literal("model/vnd.usdz+zip"),
    ...assetFields(MAX_SCAN_ASSET_BYTES),
  }),
  z.strictObject({
    kind: z.literal("thumbnail"),
    mediaType: z.enum(["image/png", "image/jpeg"]),
    ...assetFields(MAX_SCAN_THUMBNAIL_BYTES),
  }),
]);

export const scanIntentRequestSchema = z.strictObject({
  expectedRevision: z.string().min(1).max(200),
  confirmReplacement: z.boolean(),
});
/** Submits an uploaded CapturedRoom / CapturedStructure export as it is. */
export const scanNativeIngestRequestSchema = z.strictObject({
  assetId: idSchema,
  /** Publish without a review step, for a client that stops after upload. */
  autoPublish: z.boolean().optional(),
});
export const scanUploadSchema = z.strictObject({
  assetId: idSchema,
  uploadUrl: z.url(),
  headers: z.record(z.string(), z.string()),
  expiresAt: timestampSchema,
});
export const scanPublishRequestSchema = z.strictObject({
  candidateId: idSchema,
  expectedRevision: z.string().min(1).max(200),
  confirmAssumptions: z.literal(true),
});
export const scanRetryRequestSchema = z.strictObject({
  failedAttempt: z.int().positive(),
});
export const redeemPairingRequestSchema = z.strictObject({
  code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export const scanReadinessSchema = z.strictObject({
  expectedRevision: z.string().min(1),
  replacementRequired: z.boolean(),
  existingArchitecture: z.boolean(),
  existingDesign: z.boolean(),
  activeProcessing: z.boolean(),
});

export const scanStatusValueSchema = z.enum([
  "capturing",
  "queued",
  "processing",
  "candidate_ready",
  "published",
  "failed",
  "cancelled",
  "expired",
  "conflict",
]);
export const scanCandidateSchema = z.strictObject({
  candidateId: idSchema,
  ceilingHeightMm: z.number().positive(),
  defaultWallThicknessMm: z.number().positive(),
  roomCount: z.int().min(1),
  wallCount: z.int().min(1),
  warnings: z.array(z.string().min(1)),
});
export const scanPublicationSchema = z.strictObject({
  floorplanVersionId: idSchema,
  version: versionNumberSchema,
});
export const scanStatusSchema = z.strictObject({
  projectId: idSchema,
  scanId: z.uuid(),
  expectedRevision: z.string().min(1),
  status: scanStatusValueSchema,
  expiresAt: timestampSchema,
  sourceId: idSchema.optional(),
  jobId: idSchema.optional(),
  progress: z.int().min(0).max(100).optional(),
  candidate: scanCandidateSchema.optional(),
  error: errorBodySchema.optional(),
  retryable: z.boolean().optional(),
  publication: scanPublicationSchema.optional(),
});

/** BullMQ payload for the staged normalization job on the normalize queue. */
export const SCAN_JOB_NAME = "roomplan-ingest";
export const scanJobPayloadSchema = z.strictObject({
  kind: z.literal(SCAN_JOB_NAME),
  projectId: idSchema,
  scanId: z.uuid(),
  jobId: idSchema,
});

export type ScanAssetRequest = z.infer<typeof scanAssetRequestSchema>;
export type ScanAssetKind = ScanAssetRequest["kind"];
export type ScanIntentRequest = z.infer<typeof scanIntentRequestSchema>;
export type ScanPublishRequest = z.infer<typeof scanPublishRequestSchema>;
export type ScanReadiness = z.infer<typeof scanReadinessSchema>;
export type ScanStatusValue = z.infer<typeof scanStatusValueSchema>;
export type ScanCandidate = z.infer<typeof scanCandidateSchema>;
export type ScanStatus = z.infer<typeof scanStatusSchema>;
export type ScanJobPayload = z.infer<typeof scanJobPayloadSchema>;
