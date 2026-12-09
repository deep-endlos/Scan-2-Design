import { z } from "zod";
import { cadRegistrationSchema } from "./cad-engine.js";
import { isCadDraftProjection } from "./cad-v3-draft.js";
import { cadPublishedDraftSchema } from "./cad-v3-publication.js";
import { floorplanDocumentSchema, idSchema } from "./floorplan.js";
import { jobSchema } from "./jobs.js";
import { sourceSummarySchema } from "./source.js";
import {
  timestampSchema,
  versionNumberSchema,
  versionValidationSchema,
} from "./validation.js";

export const propertyTypeSchema = z.enum([
  "apartment",
  "villa",
  "bungalow",
  "office",
]);
export const projectSourceSchema = z.enum(["upload", "scan", "draw"]);
export const projectStatusSchema = z.enum([
  "draft",
  "source_uploaded",
  "processing",
  "source_review",
  "layout_review",
  "model_review",
  "validation_failed",
  "ready_for_design",
]);
export const projectSchema = z.strictObject({
  id: idSchema,
  name: z.string().min(1),
  propertyType: propertyTypeSchema,
  source: projectSourceSchema,
  status: projectStatusSchema,
  currentSourceId: idSchema.optional(),
  currentFloorplanVersionId: idSchema.optional(),
  currentJobId: idSchema.optional(),
  thumbnailKey: z.string().min(1).optional(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export const projectDetailsSchema = projectSchema.extend({
  currentSource: sourceSummarySchema.optional(),
  currentJob: jobSchema.optional(),
});

export const floorplanVersionMetadataSchema = z.strictObject({
  id: idSchema,
  projectId: idSchema,
  sourceId: idSchema,
  version: versionNumberSchema,
  parentVersionId: idSchema.optional(),
  createdBy: z.enum(["system", "user"]),
  changeNote: z.string().optional(),
  createdAt: timestampSchema,
});
export const floorplanVersionSchema = floorplanVersionMetadataSchema
  .extend({
    document: floorplanDocumentSchema,
    cad: z
      .strictObject({
        registration: cadRegistrationSchema,
        dimensionsConfirmed: z.boolean(),
        importedForRepair: z.literal(true).optional(),
      })
      .optional(),
    cadV3: cadPublishedDraftSchema.optional(),
    validation: z
      .strictObject({
        review: versionValidationSchema.optional(),
        final: versionValidationSchema.optional(),
      })
      .optional(),
  })
  .superRefine((version, ctx) => {
    if (version.cadV3) {
      const { traceRef, draft } = version.cadV3;
      if (
        version.cad ||
        traceRef.projectId !== version.projectId ||
        traceRef.sourceId !== version.sourceId ||
        (version.parentVersionId
          ? traceRef.version >= version.version
          : traceRef.version !== version.version ||
            traceRef.floorplanVersionId !== version.id) ||
        !isCadDraftProjection(draft, version.document)
      )
        ctx.addIssue({
          code: "custom",
          path: ["cadV3"],
          message:
            "Draft, compatibility document and immutable trace must match this version.",
        });
    }
    if (version.cad && version.cad.registration.sourceId !== version.sourceId)
      ctx.addIssue({
        code: "custom",
        path: ["cad"],
        message: "CAD registration must match the version source.",
      });
    for (const stage of ["review", "final"] as const) {
      const validation = version.validation?.[stage];
      if (
        validation &&
        (validation.stage !== stage ||
          validation.version !== version.version ||
          validation.floorplanVersionId !== version.id)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["validation", stage],
          message: "Report must match the version and stage.",
        });
      }
    }
  });

export const projectEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("job.progress"),
    projectId: idSchema,
    jobId: idSchema,
    progress: z.int().min(0).max(100),
  }),
  z.strictObject({
    type: z.literal("job.done"),
    projectId: idSchema,
    jobId: idSchema,
  }),
  z.strictObject({
    type: z.literal("job.failed"),
    projectId: idSchema,
    jobId: idSchema,
  }),
  z.strictObject({
    type: z.literal("status.changed"),
    projectId: idSchema,
    status: projectStatusSchema,
  }),
]);

export type PropertyType = z.infer<typeof propertyTypeSchema>;
export type ProjectSource = z.infer<typeof projectSourceSchema>;
export type ProjectStatus = z.infer<typeof projectStatusSchema>;
export type Project = z.infer<typeof projectSchema>;
export type ProjectDetails = z.infer<typeof projectDetailsSchema>;
export type FloorplanVersionMetadata = z.infer<
  typeof floorplanVersionMetadataSchema
>;
export type FloorplanVersion = z.infer<typeof floorplanVersionSchema>;
export type ProjectEvent = z.infer<typeof projectEventSchema>;
