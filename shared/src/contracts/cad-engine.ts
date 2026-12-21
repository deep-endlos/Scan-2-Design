import { z } from "zod";
import { cadEntityRefSchema } from "./cad.js";
import { floorplanDocumentSchema, pointSchema } from "./floorplan.js";
import { bounds2dSchema, dxfUnitsSchema, layerMapSchema } from "./source.js";

export const CAD_ENGINE_SCHEMA_VERSION = 1;
export const CAD_MM_PER_UNIT = {
  in: 25.4,
  ft: 304.8,
  mm: 1,
  cm: 10,
  m: 1000,
} as const;
export const CAD_DXF_MAX_BYTES = 100 * 1024 * 1024;
export const CAD_ENGINE_REQUEST_MAX_BYTES = 128 * 1024;
export const CAD_ENGINE_RESPONSE_MAX_BYTES = 8 * 1024 * 1024;
const id = z.string().min(1).max(128);
const digest = z.string().regex(/^[0-9a-f]{64}$/u);
const revision = z.string().regex(/^AC[0-9]{4}$/u);
const protocol = { schemaVersion: z.literal(CAD_ENGINE_SCHEMA_VERSION) };
const operation = z.enum(["inspect", "extract"]);
const wallMode = z.enum(["centerline", "double_line"]);
const region = bounds2dSchema.refine(
  ({ min, max }) => min.x < max.x && min.y < max.y,
);

export const cadArtifactIdentitySchema = z.discriminatedUnion("sourceKind", [
  z
    .strictObject({
      sourceKind: z.literal("dxf"),
      conversion: z
        .strictObject({
          provider: z.literal("ezdxf"),
          providerVersion: id,
          originalSha256: digest,
          originalRevision: revision,
        })
        .optional(),
      sha256: digest,
      sizeBytes: z.int().positive().max(CAD_DXF_MAX_BYTES),
      dxfRevision: revision,
    })
    .refine(({ sha256, conversion }) => sha256 !== conversion?.originalSha256),
  z
    .strictObject({
      sourceKind: z.literal("dwg"),
      sha256: digest,
      sizeBytes: z.int().positive().max(CAD_DXF_MAX_BYTES),
      dxfRevision: revision,
      conversion: z.strictObject({
        provider: z.enum(["libredwg", "libredwg-web", "acadsharp"]),
        providerVersion: id,
        originalSha256: digest,
        originalRevision: revision,
      }),
    })
    .refine(({ sha256, conversion }) => sha256 !== conversion.originalSha256),
]);

export const cadEngineContextSchema = z.strictObject({
  projectId: id,
  sourceId: id,
  jobId: id,
  attempt: z.int().positive(),
  baseVersion: z.int().positive().nullable(),
  artifact: cadArtifactIdentitySchema,
});
const context = cadEngineContextSchema;

export const cadExtractionOverridesSchema = z.strictObject({
  manualLayerReview: z.literal(true).optional(),
  unit: dxfUnitsSchema.optional(),
  wallMode: wallMode.optional(),
  regionWcs: region.optional(),
  layerRoles: layerMapSchema.optional(),
});

export const cadEngineRequestSchema = z.discriminatedUnion("operation", [
  z.strictObject({ ...protocol, operation: z.literal("inspect"), context }),
  z.strictObject({
    ...protocol,
    operation: z.literal("extract"),
    context,
    overrides: cadExtractionOverridesSchema,
  }),
]);

const measurement = z
  .strictObject({
    unit: dxfUnitsSchema,
    mmPerDrawingUnit: z.number().positive(),
  })
  .refine(
    ({ unit, mmPerDrawingUnit }) => mmPerDrawingUnit === CAD_MM_PER_UNIT[unit],
  );
const evidence = z.enum(["header", "dimension", "geometry", "user"]);
export const cadReviewCodeSchema = z.enum([
  "AMBIGUOUS_UNITS",
  "AMBIGUOUS_REGION",
  "AMBIGUOUS_WALL_MODE",
  "AMBIGUOUS_ROLE",
  "AMBIGUOUS_OPENING",
  "MISSING_DIMENSION",
  "AMBIGUOUS_ROOM_LABEL",
  "INCOMPLETE_TOPOLOGY",
]);
export const cadEngineDiagnosticSchema = z.strictObject({
  code: z.union([
    cadReviewCodeSchema,
    z.enum([
      "UNSUPPORTED_ENTITY",
      "UNSUPPORTED_COORDINATES",
      "UNRESOLVED_BLOCK",
      "DEGENERATE_GEOMETRY",
      "UNSUPPORTED_HATCH",
      "IGNORED_DECORATION",
    ]),
  ]),
  stage: z.enum(["ingestion", "classification", "extraction"]),
  severity: z.enum(["info", "warning", "error"]),
  count: z.int().positive(),
  examples: z.array(cadEntityRefSchema).max(20),
});
export const cadInspectionSchema = z.strictObject({
  modelBoundsWcs: bounds2dSchema.nullable(),
  suggestedUnits: z
    .array(
      z.strictObject({
        unit: dxfUnitsSchema,
        evidence: z.array(evidence).min(1).max(4),
      }),
    )
    .max(5),
  suggestedWallMode: wallMode.nullable(),
  suggestedRegionWcs: region.nullable(),
  /**
   * Additive: competing single-floor regions, best first, when the engine
   * finds more than one drawing on the sheet. The first entry equals
   * suggestedRegionWcs. Absent from older engine responses.
   */
  candidateRegionsWcs: z.array(region).max(8).optional(),
  layers: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(1024),
        modelEntityCount: z.int().nonnegative(),
        paperEntityCount: z.int().nonnegative(),
      }),
    )
    .max(4096),
});

export const cadRegistrationSchema = z.strictObject({
  sourceId: id,
  dxfSha256: digest,
  space: z.literal("model"),
  measurement,
});

const resultFields = {
  ...protocol,
  context,
  engineVersion: id,
  diagnostics: z.array(cadEngineDiagnosticSchema).max(128),
};
export const cadEngineResponseSchema = z.union([
  z.strictObject({
    ...resultFields,
    status: z.literal("ok"),
    operation: z.literal("inspect"),
    inspection: cadInspectionSchema,
  }),
  z
    .strictObject({
      ...resultFields,
      status: z.literal("ok"),
      operation: z.literal("extract"),
      registration: cadRegistrationSchema,
      document: floorplanDocumentSchema,
    })
    .refine(
      ({ registration, context, document }) =>
        registration.sourceId === context.sourceId &&
        registration.dxfSha256 === context.artifact.sha256 &&
        document.levels.length === 1 &&
        document.levels[0]!.index === 0 &&
        document.levels[0]!.elevationMm === 0 &&
        document.levels[0]!.ceilingHeightMm === null &&
        document.levels[0]!.underlay === undefined,
    ),
  z.strictObject({
    ...resultFields,
    status: z.literal("review_required"),
    operation,
    inspection: cadInspectionSchema,
    reasons: z.array(cadReviewCodeSchema).min(1).max(8),
  }),
  z.strictObject({
    ...protocol,
    status: z.literal("error"),
    operation,
    context: context.nullable(),
    engineVersion: id,
    error: z.strictObject({
      code: z.enum([
        "INVALID_REQUEST",
        "ARTIFACT_MISMATCH",
        "DXF_PARSE_FAILED",
        "UNSUPPORTED_FORMAT",
        "LIMIT_EXCEEDED",
        "CANCELLED",
        "ENGINE_FAILURE",
        "NOT_IMPLEMENTED",
      ]),
    }),
  }),
]);

export const cadArtifactAccessSchema = z.strictObject({
  ...protocol,
  sourceId: id,
  artifact: cadArtifactIdentitySchema,
  download: z.strictObject({
    url: z.url({ protocol: /^https?$/u }),
    expiresAt: z.iso.datetime(),
  }),
});

export type CadArtifactIdentity = z.infer<typeof cadArtifactIdentitySchema>;
export type CadArtifactAccess = z.infer<typeof cadArtifactAccessSchema>;
export type CadEngineRequest = z.infer<typeof cadEngineRequestSchema>;
export type CadEngineResponse = z.infer<typeof cadEngineResponseSchema>;
export type CadRegistration = z.infer<typeof cadRegistrationSchema>;
export type CadExtractionOverrides = z.infer<
  typeof cadExtractionOverridesSchema
>;

export type CadDwgFailureCode =
  | "DWG_PROVIDER_UNAVAILABLE"
  | "DWG_UNSUPPORTED_REVISION"
  | "DWG_CONVERSION_FAILED"
  | "DWG_INVALID_DXF"
  | "DWG_LIMIT_EXCEEDED"
  | "DWG_TIMEOUT"
  | "DWG_CANCELLED";

/** Converter stage of a worker attempt. Paths and signal exist outside the CLI wire protocol. */
export interface CadDwgConverter {
  convert(input: {
    inputPath: string;
    outputPath: string;
    original: { sha256: string; sizeBytes: number; revision: string };
    signal: AbortSignal;
  }): Promise<
    | {
        status: "ok";
        artifact: Extract<CadArtifactIdentity, { sourceKind: "dwg" }>;
      }
    | { status: "error"; code: CadDwgFailureCode }
  >;
}

const record = z.strictObject({
  id,
  entityType: id,
  ref: cadEntityRefSchema,
  space: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("model") }),
    z.strictObject({
      kind: z.literal("paper"),
      layout: z.string().min(1).max(1024),
    }),
    z.strictObject({ kind: z.literal("unknown") }),
  ]),
  authoredLayer: z.string().min(1).max(1024),
  effectiveLayer: z.string().min(1).max(1024),
});
const recordPath = z.strictObject({
  pointsWcs: z.array(pointSchema).min(2),
  closed: z.boolean(),
});
/** Internal mock compatibility schema. The record stream is never a viewer input. */
export const cadEngineRecordsSchema = z.strictObject({
  ...protocol,
  coordinateSystem: z.literal("wcs_drawing_units"),
  insunits: z.int().nonnegative().nullable(),
  modelBoundsWcs: bounds2dSchema.nullable(),
  entities: z
    .array(
      z.discriminatedUnion("kind", [
        record.extend({
          kind: z.literal("path"),
          path: recordPath,
          arcCenterWcs: pointSchema.optional(),
        }),
        record.extend({
          kind: z.literal("hatch"),
          rings: z
            .array(
              recordPath.extend({
                pointsWcs: z.array(pointSchema).min(3),
                closed: z.literal(true),
              }),
            )
            .min(1),
        }),
        record.extend({
          kind: z.literal("text"),
          anchorWcs: pointSchema,
          text: z.string().max(32_768),
        }),
        record.extend({
          kind: z.literal("dimension"),
          measuredDrawingUnits: z.number().nonnegative().nullable(),
          displayedText: z.string().max(32_768).nullable(),
        }),
        record.extend({
          kind: z.literal("ignored"),
          reason: z.enum(["decoration", "unsupported", "out_of_plane"]),
        }),
      ]),
    )
    .max(500_000),
});

export interface CadSourceCamera {
  centerWcs: z.infer<typeof pointSchema>;
  drawingUnitsPerCssPixel: number;
}

/** Values describe an orthographic model-space view after absorbing renderer-local offsets. */
export interface CadSourceViewport {
  getCamera(): CadSourceCamera;
  setCamera(camera: CadSourceCamera): void;
  onCameraChange(listener: (camera: CadSourceCamera) => void): () => void;
}

export interface CadPlanCamera {
  centerMm: z.infer<typeof pointSchema>;
  mmPerCssPixel: number;
}

export function toCadPlanCamera(
  camera: CadSourceCamera,
  registration: CadRegistration,
): CadPlanCamera {
  const { mmPerDrawingUnit: factor } = registration.measurement;
  return {
    centerMm: {
      x: camera.centerWcs.x * factor,
      y: camera.centerWcs.y * factor,
    },
    mmPerCssPixel: camera.drawingUnitsPerCssPixel * factor,
  };
}

export function toCadSourceCamera(
  camera: CadPlanCamera,
  registration: CadRegistration,
): CadSourceCamera {
  const { mmPerDrawingUnit: factor } = registration.measurement;
  return {
    centerWcs: { x: camera.centerMm.x / factor, y: camera.centerMm.y / factor },
    drawingUnitsPerCssPixel: camera.mmPerCssPixel / factor,
  };
}
