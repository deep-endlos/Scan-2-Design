import {
  dxfInfoSchema,
  layerPreviewSchema,
  type DxfNormalization,
  type JobPayload,
  type JobResultFor,
  type SourceKind,
} from "@scan-design/shared";
import { inspectDrawing } from "../../dxf/drawing.js";
import { normalizeDrawing } from "../../dxf/normalize.js";
import { inspectImage, rasterizePdf, sniffSource } from "./raster.js";
import { SourceProcessingError } from "./error.js";

export type SourcePayload = Exclude<
  JobPayload,
  { kind: "validate" | "cad-process" }
>;

export interface SourceTask {
  payload: SourcePayload;
  sourceKind: SourceKind;
  bytes: Uint8Array;
  maxDxfEntities: number;
  maxPdfPages: number;
}

export type SourceTaskResult =
  | JobResultFor<"source-validate" | "dxf-inspect">
  | { kind: "image-inspect"; widthPx: number; heightPx: number }
  | ({ kind: "pdf-rasterize" } & Awaited<ReturnType<typeof rasterizePdf>>)
  | { kind: "dxf-normalize"; normalized: DxfNormalization };

function expectKind(actual: SourceKind, ...allowed: SourceKind[]) {
  if (!allowed.includes(actual))
    throw new SourceProcessingError(
      "UNSUPPORTED_FORMAT",
      "Job type does not match the verified source.",
    );
}

export async function processSourceTask(
  task: SourceTask,
): Promise<SourceTaskResult> {
  const { payload, bytes, sourceKind, maxDxfEntities, maxPdfPages } = task;
  switch (payload.kind) {
    case "source-validate": {
      if (sourceKind === "dwg")
        throw new SourceProcessingError(
          "UNSUPPORTED_FORMAT",
          "DWG requires the CAD worker.",
        );
      sniffSource(bytes, sourceKind);
      if (sourceKind === "dxf")
        inspectDrawing(bytes, payload.sourceId, maxDxfEntities);
      if (sourceKind === "png" || sourceKind === "jpg")
        await inspectImage(bytes, sourceKind);
      if (sourceKind === "pdf") await rasterizePdf(bytes, maxPdfPages);
      return { kind: payload.kind, validation: { ok: true, errors: [] } };
    }
    case "dxf-inspect": {
      expectKind(sourceKind, "dxf");
      const { dxfInfo, layerPreview } = inspectDrawing(
        bytes,
        payload.sourceId,
        maxDxfEntities,
      );
      return {
        kind: payload.kind,
        dxfInfo: dxfInfoSchema.parse(dxfInfo),
        layerPreview: layerPreviewSchema.parse(layerPreview),
      };
    }
    case "image-inspect":
      if (sourceKind !== "png" && sourceKind !== "jpg")
        throw new SourceProcessingError(
          "UNSUPPORTED_FORMAT",
          "Job requires a PNG or JPEG source.",
        );
      return { kind: payload.kind, ...(await inspectImage(bytes, sourceKind)) };
    case "pdf-rasterize":
      expectKind(sourceKind, "pdf");
      return {
        kind: payload.kind,
        ...(await rasterizePdf(bytes, maxPdfPages, payload.page)),
      };
    case "dxf-normalize":
      expectKind(sourceKind, "dxf");
      return {
        kind: payload.kind,
        normalized: normalizeDrawing(
          bytes,
          payload.sourceId,
          payload.normalize,
          maxDxfEntities,
        ),
      };
  }
}
