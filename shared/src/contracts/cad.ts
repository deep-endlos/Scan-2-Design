import { z } from "zod";
import { pointSchema } from "./floorplan.js";
import {
  bounds2dSchema,
  dxfUnitsSchema,
  layerMapSchema,
  layerRoleSchema,
} from "./source.js";

const name = z.string().min(1);
const digest = z.string().regex(/^[\da-f]{64}$/u);
const millimetresPerUnit = z.number().positive();
const space = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("model") }),
  z.strictObject({ kind: z.literal("paper"), layout: name }),
  z.strictObject({ kind: z.literal("unknown") }),
]);

/**
 * A derived token names an entity or INSERT without an authored DXF handle
 * (legacy and R12 files). It is "~" plus 16 hex digits of
 * sha256(profile, source SHA-256, file-order ordinal, entity type), so it can
 * never be mistaken for an authored handle.
 */
export const CAD_DERIVED_HANDLE_PATTERN = /^~[0-9a-f]{16}$/u;
const derivedHandle = z.string().regex(CAD_DERIVED_HANDLE_PATTERN);
const insertStep = z.strictObject({
  handle: name,
  block: name,
  row: z.int().nonnegative(),
  column: z.int().nonnegative(),
});
export const cadDerivedInsertStepSchema = insertStep.extend({
  handle: derivedHandle,
  provenance: z.literal("derived"),
});
const insertPath = z
  .array(z.union([insertStep, cadDerivedInsertStepSchema]))
  .max(32);

// Existing authored references keep their strict shape. The derived variant
// is additive.
export const cadEntityRefSchema = z.union([
  z.strictObject({ handle: name, insertPath }),
  z.strictObject({
    handle: derivedHandle,
    provenance: z.literal("derived"),
    ordinal: z.int().nonnegative(),
    insertPath,
  }),
]);

export const cadDiagnosticSchema = z.strictObject({
  code: z.enum([
    "UNSUPPORTED_ENTITY",
    "UNSUPPORTED_COORDINATES",
    "UNRESOLVED_BLOCK",
    "DEGENERATE_GEOMETRY",
    "UNSUPPORTED_STYLE",
    "MISSING_FONT",
    "UNSUPPORTED_HATCH",
    "LIMIT_REACHED",
    "AMBIGUOUS_UNITS",
    "AMBIGUOUS_ROLE",
    "AMBIGUOUS_REGION",
    "AMBIGUOUS_OPENING",
    "AMBIGUOUS_ROOM_LABEL",
    "CONVERSION_WARNING",
  ]),
  stage: z.enum([
    "ingestion",
    "representation",
    "rendering",
    "classification",
    "extraction",
  ]),
  severity: z.enum(["info", "warning", "error"]),
  count: z.int().positive(),
  examples: z.array(cadEntityRefSchema).max(20),
});

const color = z.union([
  z.literal("bylayer"),
  z.literal("byblock"),
  z.string().regex(/^#[\da-f]{6}$/iu),
]);
const style = z.strictObject({
  color,
  resolvedRgb: z
    .string()
    .regex(/^#[\da-f]{6}$/iu)
    .nullable(),
  lineType: name.optional(),
  resolvedLineType: name.optional(),
  visible: z.boolean(),
});

const trace = z.strictObject({
  id: name,
  type: name,
  ref: cadEntityRefSchema,
  space,
  authoredLayer: name,
  effectiveLayer: name,
  style,
});
const path = z.strictObject({
  points: z.array(pointSchema).min(2),
  closed: z.boolean(),
});
const text = z.strictObject({
  // Basis vectors carry text size, rotation, scale and mirror in drawing units.
  anchor: pointSchema,
  baseline: pointSchema,
  up: pointSchema,
  value: z.string().max(32_768),
  horizontal: z.enum(["left", "center", "right"]),
  vertical: z.enum(["baseline", "bottom", "middle", "top"]),
  textStyle: name.optional(),
});
export const cadEntitySchema = z.discriminatedUnion("kind", [
  trace.extend({ kind: z.literal("path"), path }),
  trace.extend({
    kind: z.literal("hatch"),
    rings: z.array(path).min(1),
    pattern: name,
  }),
  trace.extend({ kind: z.literal("text"), text }),
  trace.extend({
    kind: z.literal("annotation"),
    paths: z.array(path),
    texts: z.array(text),
    graphicsBlock: name.optional(),
  }),
]);

export const cadConversionSchema = z.strictObject({
  provider: name,
  providerVersion: name,
  inputSha256: digest,
  outputSha256: digest,
  inputVersion: name,
  outputVersion: name,
  outputFormat: z.literal("ascii_dxf"),
});

export const cadSourceManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  sourceId: name,
  sourceSha256: digest,
  formatVersion: name,
  parserVersion: name,
  units: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("unresolved") }),
    z.strictObject({
      kind: z.enum(["declared", "suggested", "confirmed"]),
      unit: dxfUnitsSchema,
      mmPerUnit: millimetresPerUnit,
      evidence: z.array(name).min(1),
    }),
  ]),
  modelBounds: bounds2dSchema.nullable(),
  layouts: z.array(z.strictObject({ name, bounds: bounds2dSchema.nullable() })),
  diagnostics: z.array(cadDiagnosticSchema),
  conversion: cadConversionSchema.optional(),
});

/** Historical benchmark schema. CAD V2 serves verified DXF bytes via cadArtifactAccessSchema. */
export const cadSourcePageSchema = z.strictObject({
  schemaVersion: z.literal(1),
  sourceId: name,
  sourceSha256: digest,
  space,
  nextCursor: name.nullable(),
  entities: z.array(cadEntitySchema).max(2_000),
});

export const cadClassificationSchema = z.strictObject({
  roles: z.array(
    z.strictObject({
      layer: name,
      role: layerRoleSchema,
      confidence: z.enum(["high", "review"]),
      evidence: z.array(name).min(1),
    }),
  ),
  overrides: layerMapSchema,
  diagnostics: z.array(cadDiagnosticSchema),
});

export type CadEntity = z.infer<typeof cadEntitySchema>;
export type CadEntityRef = z.infer<typeof cadEntityRefSchema>;
export type CadDiagnostic = z.infer<typeof cadDiagnosticSchema>;
export type CadConversion = z.infer<typeof cadConversionSchema>;
export type CadSourceManifest = z.infer<typeof cadSourceManifestSchema>;
export type CadSourcePage = z.infer<typeof cadSourcePageSchema>;
export type CadClassification = z.infer<typeof cadClassificationSchema>;

/** Bytes cross the isolated provider boundary; original object ownership stays with the worker. */
export interface DwgIngestionAdapter {
  convert(
    original: Uint8Array,
    signal: AbortSignal,
  ): Promise<{
    asciiDxf: Uint8Array;
    provenance: CadConversion;
    diagnostics: CadDiagnostic[];
  }>;
}
