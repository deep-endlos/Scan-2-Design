import type { CatalogueAsset } from "@scan-design/shared";

export type ToolId =
  "paint-roller" | "tiling-trowel" | "rubber-mallet" | "wallpaper-smoother";
export type Operation =
  | "paint"
  | "wallpaper"
  | "wall-tiles"
  | "floor-tiles"
  | "wood-floor"
  | "floor-finish";
type Axis = readonly [number, number, number];

/**
 * How a rigid tool sits in the hand. Tool axes and points are in the GLB's own
 * units. Hand axes follow the Mixamo right hand: +X thumb side, +Y fingers,
 * +Z out of the palm.
 */
export interface ToolConfig {
  /** Metres per GLB unit on the 1.75 m source character. */
  scale: number;
  /** Tool axis lying along the grip, towards the thumb. */
  along: Axis;
  /** Tool axis that faces the work, and where that points in the hand. */
  work: Axis;
  workInHand: Axis;
  grip: Axis;
  /** The point that touches the surface. */
  contact: Axis;
}

/** One mesh and skeleton. Its animation is made in code; see motion.ts. */
export const WORKER = {
  url: "/renovation/worker.glb",
  sourceHeight: 1.75,
  /** Miniature mascot height in metres. */
  height: 1.2,
  hand: "mixamorig:RightHand",
} as const;

export const BUCKET = {
  url: "/renovation/paint-bucket.glb",
  scale: 0.16,
  bottom: 0.951,
} as const;

const D = Math.SQRT1_2;
export const TOOLS: Record<ToolId, ToolConfig> = {
  "paint-roller": {
    scale: 0.21,
    along: [0, 1, 0],
    work: [0, 0, 1],
    workInHand: [0, 1, 0],
    grip: [0, -0.5, 0],
    contact: [0, 0.72, 0.2],
  },
  "tiling-trowel": {
    scale: 0.16,
    along: [1, 0, 0],
    work: [0, -1, 0],
    workInHand: [0, D, D],
    grip: [0, 0.2, 0],
    contact: [0, -0.32, 0],
  },
  "rubber-mallet": {
    scale: 0.17,
    along: [-1, 0, 0],
    work: [0, 0, 1],
    workInHand: [0, 1, 0],
    grip: [0.5, 0, 0],
    contact: [-0.65, 0, 0.46],
  },
  "wallpaper-smoother": {
    scale: 0.0024,
    along: [1, 0, 0],
    work: [0, 0, -1],
    workInHand: [0, D, D],
    grip: [0, 0, 42],
    contact: [0, 0, 0],
  },
};
export const toolUrl = (tool: ToolId) => "/renovation/" + tool + ".glb";

export interface OperationConfig {
  surface: "wall" | "floor";
  tool: ToolId;
  bucket?: boolean;
  motion: "roll" | "smooth" | "spread-wall" | "spread-floor" | "tap";
  reveal: "strokes" | "strips" | "rows" | "tiles" | "sweep";
}
export const OPERATIONS: Record<Operation, OperationConfig> = {
  paint: {
    surface: "wall",
    tool: "paint-roller",
    bucket: true,
    motion: "roll",
    reveal: "strokes",
  },
  wallpaper: {
    surface: "wall",
    tool: "wallpaper-smoother",
    motion: "smooth",
    reveal: "strips",
  },
  "wall-tiles": {
    surface: "wall",
    tool: "tiling-trowel",
    motion: "spread-wall",
    reveal: "rows",
  },
  "floor-tiles": {
    surface: "floor",
    tool: "tiling-trowel",
    motion: "spread-floor",
    reveal: "tiles",
  },
  "wood-floor": {
    surface: "floor",
    tool: "rubber-mallet",
    motion: "tap",
    reveal: "rows",
  },
  "floor-finish": {
    surface: "floor",
    tool: "tiling-trowel",
    motion: "spread-floor",
    reveal: "sweep",
  },
};

/** Seconds. The whole effect stays between 2 and 4. */
export const TIMING = {
  /** Longest wait for new textures. The old finish stays visible meanwhile. */
  prepare: 5,
  spawn: 0.25,
  work: 2.2,
  complete: 0.75,
  cleanup: 0.25,
} as const;

/** Tiles or boards per texture repeat, across and up. Other textures use 4 × 4. */
const CELLS: Record<string, readonly [number, number]> = {
  "ambientcg-tiles043": [8, 8],
  "ambientcg-woodfloor007": [2, 16],
};
/** Size in metres of one tile or board, so the reveal follows the texture grid. */
export function cellSize(asset: CatalogueAsset): [number, number] {
  const [across, up] = CELLS[asset.assetId] ?? [4, 4];
  const { widthMm, heightMm } = asset.dimensions;
  return [widthMm / 1000 / across, heightMm / 1000 / up];
}

export function operationFor(
  asset: CatalogueAsset,
  surface: "wall" | "floor",
): Operation {
  const id = asset.categoryId;
  if (surface === "wall")
    return asset.color || !asset.maps.color
      ? "paint"
      : /tile|stone|marble/.test(id)
        ? "wall-tiles"
        : "wallpaper";
  if (/wood|laminate|parquet/.test(id)) return "wood-floor";
  return /tile/.test(id) ? "floor-tiles" : "floor-finish";
}

export type FinishTarget =
  | { roomId: string }
  | { wallId: string; side: "A" | "B" }
  | { columnId: string };

/** A finish the user just picked. A new object each time; never stored. */
export interface Renovation {
  levelId: string;
  target: FinishTarget;
  asset: CatalogueAsset;
}

const KEY = "scan-design:renovation-animations";
export function animationsPreferred() {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    // Storage can be blocked; use the system preference.
  }
  return saved
    ? saved === "on"
    : !matchMedia("(prefers-reduced-motion: reduce)").matches;
}
export function preferAnimations(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    // The choice still applies until the page closes.
  }
}
