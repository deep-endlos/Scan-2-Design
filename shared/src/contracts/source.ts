import { z } from "zod";
import { idSchema, pointSchema } from "./floorplan.js";
import { errorCodeSchema } from "./errors.js";
import { timestampSchema } from "./validation.js";

export const DEFAULT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_DWG_BYTES = 50 * 1024 * 1024;
export const DEFAULT_MAX_PDF_PAGES = 20;
export const DEFAULT_MAX_DXF_ENTITIES = 500_000;
export const DEFAULT_CEILING_HEIGHT_MM = 2700;
export const MAX_LAYER_PREVIEW_PRIMITIVES = 2_000;

export const sourceKindSchema = z.enum(["pdf", "png", "jpg", "dxf", "dwg"]);
export const uploadMimeTypeSchema = z.enum([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "application/dxf",
  "image/vnd.dxf",
  "application/octet-stream",
]);
export const dxfUnitsSchema = z.enum(["in", "ft", "mm", "cm", "m"]);
export const dxfUnitSourceSchema = z.enum(["insunits", "user", "guess"]);
export const layerRoleSchema = z.enum([
  "wall",
  "door",
  "window",
  "column",
  "beam",
  "ignore",
]);
export const layerMapSchema = z.record(z.string().min(1), layerRoleSchema);
export const bounds2dSchema = z
  .strictObject({ min: pointSchema, max: pointSchema })
  .refine(
    ({ min, max }) => min.x <= max.x && min.y <= max.y,
    "Bounds must be ordered.",
  );
export const dxfLayerSchema = z.strictObject({
  name: z.string().min(1),
  entityCounts: z.record(z.string().min(1), z.int().nonnegative()),
  color: z
    .string()
    .regex(/^#[\da-f]{6}$/i)
    .nullable(),
  suggestedRole: layerRoleSchema,
});
export const dxfInfoSchema = z.strictObject({
  units: dxfUnitsSchema,
  unitSource: dxfUnitSourceSchema,
  layers: z.array(dxfLayerSchema),
  bbox: bounds2dSchema.nullable(),
});
const previewLayer = { layer: z.string().min(1) };
export const layerPreviewPrimitiveSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...previewLayer,
    kind: z.literal("segment"),
    a: pointSchema,
    b: pointSchema,
  }),
  z.strictObject({
    ...previewLayer,
    kind: z.literal("polyline"),
    points: z.array(pointSchema).min(2).max(128),
    closed: z.boolean(),
  }),
  z.strictObject({
    ...previewLayer,
    kind: z.literal("circle"),
    center: pointSchema,
    radius: z.number().positive(),
  }),
]);
export const layerPreviewSchema = z.strictObject({
  sourceId: idSchema,
  bbox: bounds2dSchema.nullable(),
  primitives: z
    .array(layerPreviewPrimitiveSchema)
    .max(MAX_LAYER_PREVIEW_PRIMITIVES),
  truncated: z.boolean(),
});

export const pdfPageSchema = z.int().positive();
export const pdfInfoSchema = z.strictObject({ pageCount: z.int().positive() });
export const rasterInfoSchema = z.strictObject({
  widthPx: z.int().positive(),
  heightPx: z.int().positive(),
  derivedFromPdfPage: pdfPageSchema.optional(),
  rasterKey: z.string().min(1),
});
export const rasterScaleSchema = z.strictObject({
  mmPerPx: z.number().positive(),
  method: z.literal("user_two_point"),
});
export const sourceValidationSchema = z
  .strictObject({
    ok: z.boolean(),
    errors: z.array(errorCodeSchema),
  })
  .refine(
    ({ ok, errors }) => ok === (errors.length === 0),
    "Source result must agree with its errors.",
  );
export const sourceSummarySchema = z.strictObject({
  id: idSchema,
  projectId: idSchema,
  kind: sourceKindSchema,
  originalName: z.string().min(1),
  mimeType: uploadMimeTypeSchema,
  sizeBytes: z.int().positive(),
  validation: sourceValidationSchema.optional(),
  createdAt: timestampSchema,
});
const signedGetUrlSchema = z.strictObject({
  url: z.url(),
  expiresAt: timestampSchema,
});
export const sourceDetailsSchema = sourceSummarySchema.extend({
  dxfInfo: dxfInfoSchema.optional(),
  pdf: pdfInfoSchema.optional(),
  raster: rasterInfoSchema.optional(),
  scale: rasterScaleSchema.optional(),
  download: signedGetUrlSchema.optional(),
  underlay: signedGetUrlSchema.optional(),
});

export const normalizeOptionsSchema = z.strictObject({
  wallMode: z.enum(["centerline", "double_line"]),
  defaultThicknessMm: z.number().positive().optional(),
});
export const normalizeSourceRequestSchema = z.strictObject({
  layerMap: layerMapSchema,
  units: dxfUnitsSchema,
  options: normalizeOptionsSchema,
});

export function inferSourceKind(
  fileName: string,
  mimeType: string,
): SourceKind | undefined {
  if (/\.dwg$/iu.test(fileName))
    return mimeType === "application/octet-stream" ? "dwg" : undefined;
  switch (mimeType) {
    case "application/pdf":
      return "pdf";
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "application/dxf":
    case "image/vnd.dxf":
      return "dxf";
    case "application/octet-stream":
      return /\.dxf$/i.test(fileName) ? "dxf" : undefined;
    default:
      return undefined;
  }
}

export type SourceKind = z.infer<typeof sourceKindSchema>;
export type UploadMimeType = z.infer<typeof uploadMimeTypeSchema>;
export type DxfUnits = z.infer<typeof dxfUnitsSchema>;
export type DxfUnitSource = z.infer<typeof dxfUnitSourceSchema>;
export type LayerRole = z.infer<typeof layerRoleSchema>;
export type LayerMap = z.infer<typeof layerMapSchema>;
export type Bounds2d = z.infer<typeof bounds2dSchema>;
export type DxfLayer = z.infer<typeof dxfLayerSchema>;
export type DxfInfo = z.infer<typeof dxfInfoSchema>;
export type LayerPreviewPrimitive = z.infer<typeof layerPreviewPrimitiveSchema>;
export type LayerPreview = z.infer<typeof layerPreviewSchema>;
export type PdfInfo = z.infer<typeof pdfInfoSchema>;
export type RasterInfo = z.infer<typeof rasterInfoSchema>;
export type RasterScale = z.infer<typeof rasterScaleSchema>;
export type SourceValidation = z.infer<typeof sourceValidationSchema>;
export type SourceSummary = z.infer<typeof sourceSummarySchema>;
export type SourceDetails = z.infer<typeof sourceDetailsSchema>;
export type NormalizeOptions = z.infer<typeof normalizeOptionsSchema>;
export type NormalizeSourceRequest = z.infer<
  typeof normalizeSourceRequestSchema
>;
