import type { CadSourceCamera, CadSourceViewport } from "@scan-design/shared";

export type CadPoint = CadSourceCamera["centerWcs"];

export interface CadBounds {
  min: CadPoint;
  max: CadPoint;
}

export interface CadLayout {
  name: string;
  space: "model" | "paper";
}

export interface CadLayer {
  name: string;
  visible: boolean;
}

export interface CadSourceView {
  /** Null in paper space and after this drawing is disposed. */
  modelViewport: CadSourceViewport | null;
  getLayout(): CadLayout;
  getLayouts(): readonly CadLayout[];
  setLayout(name: string): boolean;
  onLayoutChange(listener: (layout: CadLayout) => void): () => void;
  getLayers(): readonly CadLayer[];
  onLayersChange(listener: (layers: readonly CadLayer[]) => void): () => void;
  setLayerVisible(name: string, visible: boolean): boolean;
  getSnapLines?(): readonly {
    a: { x: number; y: number };
    b: { x: number; y: number };
  }[];
  fitDrawing(): void;
  /** Bounds use WCS in Model and sheet coordinates in paper layouts. */
  fitRegion(bounds: CadBounds): void;
  zoom(factor: number): void;
  /** Moves the drawing by the given CSS-pixel delta, with screen Y down. */
  pan(deltaCss: CadPoint): void;
  drawingToCss(point: CadPoint): CadPoint;
  cssToDrawing(point: CadPoint): CadPoint;
  setHighContrast(enabled: boolean): void;
}

export interface CadFidelity {
  missingFonts: readonly string[];
  missingGlyphCount: number;
  unresolvedXrefs: number;
  unsupportedEntities: number;
}

export type CadSourceState =
  | { status: "loading"; stage: "verify" | "render" }
  | { status: "ready"; view: CadSourceView }
  | { status: "error"; stage: "verify" | "render" };

export interface CadFrame {
  open(
    bytes: ArrayBuffer,
    onFidelity: (fidelity: CadFidelity) => void,
  ): Promise<CadSourceView>;
  dispose(): void;
}

export type CadFrameWindow = Window & { cadSourceFrame?: CadFrame };

export function isFinitePoint(point: CadPoint): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}
