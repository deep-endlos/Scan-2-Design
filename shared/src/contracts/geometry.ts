import type {
  FloorplanDocument,
  Level,
  Mm,
  Point,
  Room,
  StructuralElement,
} from "./floorplan.js";
import type { StructuralHint } from "./jobs.js";
import type { ValidationReport, ValidationStage } from "./validation.js";

export const DEFAULT_SNAP_TOLERANCE_MM = 10;
export const DEFAULT_WALL_THICKNESS_MM = 150;
export const DOUBLE_LINE_SPACING_MM = { min: 75, max: 450 } as const;

export interface GeometryOptions {
  snapToleranceMm?: Mm;
  cadStructures?: import("./cad-v3-draft.js").CadEditableDraft["level"]["structural"] | undefined;
}

export interface ValidateFloorplanOptions extends GeometryOptions {
  requireRoomAgreement?: boolean;
  stage: ValidationStage;
}

export interface WallFootprint {
  wallId: string;
  outer: Point[];
  holes?: Point[][];
}

export type DetectRooms = (level: Level, options?: GeometryOptions) => Room[];
export type BuildWallFootprints = (
  level: Level,
  options?: GeometryOptions,
) => WallFootprint[];
export type ValidateFloorplan = (
  document: FloorplanDocument,
  options: ValidateFloorplanOptions,
) => ValidationReport;
export type SuggestStructural = (
  level: Level,
  hints: readonly StructuralHint[],
  options?: GeometryOptions,
) => StructuralElement[];
