import { z } from "zod";
import {
  cadArtifactAccessSchema,
  cadExtractionOverridesSchema,
} from "./cad-engine.js";
import { floorplanDocumentSchema, idSchema, pointSchema } from "./floorplan.js";
import { cadEditableDraftSchema } from "./cad-v3-draft.js";
import { cadStoredEvidenceSchema } from "./cad-v3-publication.js";
import { jobSchema } from "./jobs.js";
import {
  floorplanVersionMetadataSchema,
  floorplanVersionSchema,
  projectDetailsSchema,
  projectSchema,
  propertyTypeSchema,
  projectEventSchema,
} from "./projects.js";
import {
  dxfUnitsSchema,
  layerPreviewSchema,
  normalizeSourceRequestSchema,
  pdfPageSchema,
  sourceDetailsSchema,
} from "./source.js";
import {
  timestampSchema,
  validationStageSchema,
  versionNumberSchema,
  versionValidationSchema,
} from "./validation.js";

export const API_BASE_PATH = "/api/v1/scan-design";
const nameSchema = z.string().trim().min(1).max(120);
export const drawStarterSchema = z.enum(["rectangle", "one-bedroom"]);
export const startDrawingRequestSchema = z.strictObject({
  starter: drawStarterSchema,
});
export const scannerPairingRequestSchema = z.strictObject({
  channel: z.enum(["qr", "universal_link"]),
});
export const scannerPairingResponseSchema = z
  .strictObject({
    code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    handoffUrl: z.url({ protocol: /^https$/ }),
    expiresAt: timestampSchema,
  })
  .refine(({ code, handoffUrl }) => {
    try {
      const url = new URL(handoffUrl);
      return (
        url.pathname === "/pair" &&
        !url.search &&
        !url.username &&
        !url.password &&
        url.hash === "#code=" + code
      );
    } catch {
      return false;
    }
  }, "Invalid scanner handoff URL.");
export const createProjectRequestSchema = z.strictObject({
  name: nameSchema,
  propertyType: propertyTypeSchema,
  starter: drawStarterSchema.optional(),
});
export const patchProjectRequestSchema = createProjectRequestSchema
  .omit({ starter: true })
  .partial()
  .refine(
    ({ name, propertyType }) =>
      name !== undefined || propertyType !== undefined,
    "Provide at least one change.",
  );

const pageNumber = z.int().positive();
export const listProjectsQuerySchema = z.strictObject({
  page: pageNumber.default(1),
  pageSize: pageNumber.max(100).default(20),
  /** "none" lists only projects that have no layout to replace. */
  layout: z.literal("none").optional(),
});
export const listProjectsResponseSchema = z.strictObject({
  items: z.array(projectSchema),
  page: pageNumber,
  pageSize: pageNumber,
  total: z.int().nonnegative(),
});

export const presignSourceRequestSchema = z.strictObject({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(/^[^/\\\u0000-\u001f\u007f]+$/),
  mimeType: z.string().min(1).max(255),
  sizeBytes: z.int().positive(),
});
export const presignSourceResponseSchema = z.strictObject({
  sourceId: idSchema,
  uploadUrl: z.url(),
  headers: z.record(z.string().min(1), z.string()),
  expiresAt: timestampSchema,
});
export const jobAcceptedResponseSchema = z.strictObject({ jobId: idSchema });
export const retryJobRequestSchema = z.strictObject({
  failedAttempt: z.int().positive(),
});
export const selectPdfPageRequestSchema = z.strictObject({
  page: pdfPageSchema,
});
export const calibrateSourceRequestSchema = z
  .strictObject({
    pointA: pointSchema,
    pointB: pointSchema,
    realDistanceMm: z.number().positive(),
  })
  .refine(
    ({ pointA, pointB }) =>
      Math.hypot(pointB.x - pointA.x, pointB.y - pointA.y) > 0,
    { path: ["pointB"], message: "Choose two distinct calibration points." },
  );

export const createFloorplanVersionRequestSchema = z.strictObject({
  baseVersion: versionNumberSchema,
  document: floorplanDocumentSchema,
  changeNote: z.string().trim().min(1).max(500).optional(),
  confirmCadDimensions: z.literal(true).optional(),
});
export const listFloorplanVersionsResponseSchema = z.strictObject({
  items: z.array(floorplanVersionMetadataSchema),
});
const saveCadDraftRequestSchema = createFloorplanVersionRequestSchema
  .pick({ baseVersion: true, changeNote: true })
  .extend({ draft: cadEditableDraftSchema });
export const validateFloorplanRequestSchema = z.strictObject({
  baseVersion: versionNumberSchema,
  stage: validationStageSchema,
});
export const validateFloorplanResponseSchema = z.union([
  versionValidationSchema,
  jobAcceptedResponseSchema,
]);
export const transitionProjectRequestSchema = z.strictObject({
  to: z.enum(["model_review", "ready_for_design"]),
});

// Route paths are relative to API_BASE_PATH. Empty POST bodies are omitted.
export const apiRoutes = {
  createProject: {
    method: "POST",
    path: "/projects",
    body: createProjectRequestSchema,
    responses: { 201: projectSchema },
  },
  listProjects: {
    method: "GET",
    path: "/projects",
    query: listProjectsQuerySchema,
    responses: { 200: listProjectsResponseSchema },
  },
  getProject: {
    method: "GET",
    path: "/projects/:id",
    responses: { 200: projectDetailsSchema },
  },
  startDrawing: {
    method: "POST",
    path: "/projects/:id/draw/start",
    body: startDrawingRequestSchema,
    responses: { 200: projectSchema },
  },
  createScannerPairing: {
    method: "POST",
    path: "/projects/:id/scanner-pairing",
    body: scannerPairingRequestSchema,
    responses: { 201: scannerPairingResponseSchema },
  },
  patchProject: {
    method: "PATCH",
    path: "/projects/:id",
    body: patchProjectRequestSchema,
    responses: { 200: projectSchema },
  },
  presignSource: {
    method: "POST",
    path: "/projects/:id/sources/presign",
    body: presignSourceRequestSchema,
    responses: { 201: presignSourceResponseSchema },
  },
  completeSource: {
    method: "POST",
    path: "/projects/:id/sources/:sourceId/complete",
    responses: { 202: jobAcceptedResponseSchema },
  },
  getSource: {
    method: "GET",
    path: "/projects/:id/sources/:sourceId",
    responses: { 200: sourceDetailsSchema },
  },
  getLayerPreview: {
    method: "GET",
    path: "/projects/:id/sources/:sourceId/layer-preview",
    responses: { 200: layerPreviewSchema },
  },
  getCadArtifact: {
    method: "GET",
    path: "/projects/:id/sources/:sourceId/cad-artifact",
    responses: { 200: cadArtifactAccessSchema },
  },
  extractCad: {
    method: "POST",
    path: "/projects/:id/sources/:sourceId/cad-extract",
    body: cadExtractionOverridesSchema.extend({
      engine: z.enum(["v2", "v3"]).optional(),
      editableDraft: z.literal(true).optional(),
      rejectVersionId: idSchema.optional(),
    }),
    responses: { 202: jobAcceptedResponseSchema },
  },
  startCadTrace: {
    method: "POST",
    path: "/projects/:id/sources/:sourceId/trace",
    body: z.strictObject({ unit: dxfUnitsSchema, jobId: idSchema }),
    responses: { 201: floorplanVersionSchema },
  },
  calibrateSource: {
    method: "POST",
    path: "/projects/:id/sources/:sourceId/scale",
    body: calibrateSourceRequestSchema,
    responses: { 201: floorplanVersionSchema },
  },
  normalizeSource: {
    method: "POST",
    path: "/projects/:id/sources/:sourceId/normalize",
    body: normalizeSourceRequestSchema,
    responses: { 202: jobAcceptedResponseSchema },
  },
  selectPdfPage: {
    method: "POST",
    path: "/projects/:id/sources/:sourceId/page",
    body: selectPdfPageRequestSchema,
    responses: { 202: jobAcceptedResponseSchema },
  },
  resetSource: {
    method: "POST",
    path: "/projects/:id/sources/reset",
    responses: { 200: projectSchema },
  },
  getJob: {
    method: "GET",
    path: "/projects/:id/jobs/:jobId",
    responses: { 200: jobSchema },
  },
  retryJob: {
    method: "POST",
    path: "/projects/:id/jobs/:jobId/retry",
    body: retryJobRequestSchema,
    responses: { 202: jobAcceptedResponseSchema },
  },
  getFloorplan: {
    method: "GET",
    path: "/projects/:id/floorplan",
    responses: { 200: floorplanVersionSchema },
  },
  listFloorplanVersions: {
    method: "GET",
    path: "/projects/:id/floorplan/versions",
    responses: { 200: listFloorplanVersionsResponseSchema },
  },
  createFloorplanVersion: {
    method: "POST",
    path: "/projects/:id/floorplan/versions",
    body: createFloorplanVersionRequestSchema,
    responses: { 201: floorplanVersionSchema },
  },
  saveCadDraft: {
    method: "POST",
    path: "/projects/:id/sources/:sourceId/cad-draft/versions",
    body: saveCadDraftRequestSchema,
    responses: { 201: floorplanVersionSchema },
  },
  getCadExtractionTrace: {
    method: "GET",
    path: "/projects/:id/sources/:sourceId/cad-draft/versions/:floorplanVersionId/trace",
    responses: { 200: cadStoredEvidenceSchema },
  },
  validateFloorplan: {
    method: "POST",
    path: "/projects/:id/floorplan/validate",
    body: validateFloorplanRequestSchema,
    responses: { 200: versionValidationSchema, 202: jobAcceptedResponseSchema },
  },
  transitionProject: {
    method: "POST",
    path: "/projects/:id/transitions",
    body: transitionProjectRequestSchema,
    responses: { 200: projectSchema },
  },
  projectEvents: {
    method: "GET",
    path: "/projects/:id/events",
    event: projectEventSchema,
    contentType: "text/event-stream",
  },
} as const;

export type ApiRoutes = typeof apiRoutes;
export type ApiRouteName = keyof ApiRoutes;
export type ApiRequestBody<K extends ApiRouteName> = ApiRoutes[K] extends {
  body: infer S extends z.ZodType;
}
  ? z.input<S>
  : never;
export type ApiResponseBody<K extends ApiRouteName> = ApiRoutes[K] extends {
  responses: infer R;
}
  ? z.output<R[keyof R]>
  : never;
export type CreateProjectRequest = z.infer<typeof createProjectRequestSchema>;
export type PatchProjectRequest = z.infer<typeof patchProjectRequestSchema>;
export type ListProjectsQuery = z.input<typeof listProjectsQuerySchema>;
export type ListProjectsResponse = z.infer<typeof listProjectsResponseSchema>;
export type PresignSourceRequest = z.infer<typeof presignSourceRequestSchema>;
export type PresignSourceResponse = z.infer<typeof presignSourceResponseSchema>;
export type JobAcceptedResponse = z.infer<typeof jobAcceptedResponseSchema>;
export type RetryJobRequest = z.infer<typeof retryJobRequestSchema>;
export type SelectPdfPageRequest = z.infer<typeof selectPdfPageRequestSchema>;
export type CalibrateSourceRequest = z.infer<
  typeof calibrateSourceRequestSchema
>;
export type CreateFloorplanVersionRequest = z.infer<
  typeof createFloorplanVersionRequestSchema
>;
export type ListFloorplanVersionsResponse = z.infer<
  typeof listFloorplanVersionsResponseSchema
>;
export type ValidateFloorplanRequest = z.infer<
  typeof validateFloorplanRequestSchema
>;
export type ValidateFloorplanResponse = z.infer<
  typeof validateFloorplanResponseSchema
>;
export type TransitionProjectRequest = z.infer<
  typeof transitionProjectRequestSchema
>;
