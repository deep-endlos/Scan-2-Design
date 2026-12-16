import { z } from "zod";
import { idSchema, pointSchema } from "./floorplan.js";

export const issueCodeSchema = z.enum([
  "NO_CEILING_HEIGHT",
  "INVALID_FLOOR_OPENING",
  "OPEN_ROOM_LOOP",
  "DANGLING_WALL",
  "OVERLAPPING_WALLS",
  "ZERO_LENGTH_WALL",
  "WALL_TOO_THIN",
  "WALL_TOO_THICK",
  "ROOM_TOO_SMALL",
  "ROOM_UNTYPED",
  "OPENING_OUT_OF_WALL",
  "OPENINGS_OVERLAP",
  "OPENING_TOO_LARGE",
  "OPENING_ABOVE_WALL",
  "OPENING_STRUCTURE_CLASH",
  "STRUCTURAL_CLEARANCE_LIMIT",
  // Additive: a column or beam whose effective range reaches above the ceiling.
  "STRUCTURE_ABOVE_CEILING",
  "STRUCTURAL_UNRESOLVED",
  "SCALE_SUSPICIOUS",
]);
export const validationStageSchema = z.enum(["review", "final"]);
export const validationIssueSchema = z.strictObject({
  code: issueCodeSchema,
  severity: z.enum(["error", "warning", "info"]),
  message: z.string().min(1),
  ref: z
    .strictObject({
      type: z.enum(["wall", "node", "room", "opening", "structural"]),
      id: idSchema,
    })
    .optional(),
  point: pointSchema.optional(),
});
export const validationReportSchema = z
  .strictObject({
    passed: z.boolean(),
    issues: z.array(validationIssueSchema),
  })
  .refine(
    ({ passed, issues }) =>
      passed === !issues.some(({ severity }) => severity === "error"),
    {
      path: ["passed"],
      message: "Passed must agree with the absence of errors.",
    },
  );

export const versionNumberSchema = z.int().positive();
export const timestampSchema = z.iso.datetime();
export const versionValidationSchema = z.strictObject({
  floorplanVersionId: idSchema,
  version: versionNumberSchema,
  stage: validationStageSchema,
  report: validationReportSchema,
  createdAt: timestampSchema,
});

export type IssueCode = z.infer<typeof issueCodeSchema>;
export type ValidationStage = z.infer<typeof validationStageSchema>;
export type ValidationIssue = z.infer<typeof validationIssueSchema>;
export type ValidationReport = z.infer<typeof validationReportSchema>;
export type VersionValidation = z.infer<typeof versionValidationSchema>;
