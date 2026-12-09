import { z } from "zod";

export const errorCodeSchema = z.enum([
  "INVALID_REQUEST",
  "PROJECT_NOT_FOUND",
  "SOURCE_NOT_FOUND",
  "JOB_NOT_FOUND",
  "FLOORPLAN_NOT_FOUND",
  "INVALID_TRANSITION",
  "VERSION_CONFLICT",
  "STALE_JOB",
  "SOURCE_NOT_READY",
  "SOURCE_ALREADY_ACTIVE",
  "JOB_NOT_RETRYABLE",
  "UPLOAD_NOT_FOUND",
  "UPLOAD_SIZE_MISMATCH",
  "UPLOAD_FAILED",
  "UNSUPPORTED_FORMAT",
  "FILE_TOO_LARGE",
  "DXF_BINARY_NOT_SUPPORTED",
  "DXF_PARSE_FAILED",
  "DXF_ENTITY_LIMIT_EXCEEDED",
  "PDF_ENCRYPTED",
  "PDF_TOO_MANY_PAGES",
  "PDF_PAGE_OUT_OF_RANGE",
  "PDF_RASTERIZE_FAILED",
  "IMAGE_TOO_SMALL",
  "IMAGE_DECODE_FAILED",
  "JOB_TIMEOUT",
  "JOB_MEMORY_LIMIT_EXCEEDED",
  "JOB_FAILED",
  "QUEUE_UNAVAILABLE",
  "STORAGE_UNAVAILABLE",
  "RATE_LIMITED",
  "INVALID_FLOORPLAN_SCHEMA",
  "INVALID_FLOORPLAN_INTEGRITY",
  "CAD_V3_INVALID_PUBLICATION",
  "CAD_V3_LINEAGE_MISMATCH",
  "CAD_V3_INVALID_DRAFT",
  "CAD_V3_3D_DEPENDENCIES",
  "VALIDATION_REQUIRED",
  "VALIDATION_FAILED",
  "NOT_IMPLEMENTED",
  "INTERNAL_ERROR",
]);
export const errorBodySchema = z.strictObject({
  code: errorCodeSchema,
  message: z.string().min(1),
  details: z.json().optional(),
});
export const apiErrorSchema = z.strictObject({ error: errorBodySchema });

export type ErrorCode = z.infer<typeof errorCodeSchema>;
export type ErrorBody = z.infer<typeof errorBodySchema>;
export type ApiError = z.infer<typeof apiErrorSchema>;
