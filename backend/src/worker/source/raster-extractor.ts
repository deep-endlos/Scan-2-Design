import type {
  FloorplanDocument,
  RasterScale,
  SourceScope,
} from "@scan-design/shared";
import { SourceProcessingError } from "./error.js";

export interface RasterExtractionRequest extends SourceScope {
  schemaVersion: 1;
  rasterKey: string;
  scale?: RasterScale;
}

/** Phase 3A raster geometry comes from calibrated manual tracing. */
export interface RasterExtractor {
  extract(request: RasterExtractionRequest): Promise<FloorplanDocument>;
}

export class UnimplementedRasterExtractor implements RasterExtractor {
  async extract(request: RasterExtractionRequest): Promise<never> {
    void request;
    throw new SourceProcessingError(
      "NOT_IMPLEMENTED",
      "Automatic raster extraction is not implemented.",
    );
  }
}
