export interface Category {
  id: string;
  name: string;
  parentId: string | null;
  /** Position in the navigation, across the whole tree. */
  order: number;
}
export interface AssetCollection {
  id: string;
  name: string;
  assetIds: string[];
}
export interface AssetFile {
  sha256: string;
  mime: string;
  widthPx?: number;
  heightPx?: number;
  colorSpace?: "srgb" | "linear";
}
export interface AssetRef {
  assetId: string;
  revision: number;
}
export interface CatalogueAsset extends AssetRef {
  name: string;
  categoryId: string;
  type: "pbr" | "furniture" | "architectural" | "lighting";
  source: {
    creator: string;
    url?: string;
    license: string;
    licenseUrl?: string;
  };
  dimensions: {
    widthMm: number;
    heightMm: number;
    depthMm?: number;
    estimated: boolean;
  };
  products?: { productId: string; sku?: string }[];
  thumbnail: AssetFile;
  model?: AssetFile;
  /** Solid finish as sRGB "#rrggbb". Used instead of a colour map. */
  color?: string;
  maps: Partial<
    Record<
      "color" | "normalGL" | "roughness" | "displacement" | "occlusion",
      AssetFile
    >
  >;
  targets: ("floor" | "wall")[];
}
export interface CataloguePage {
  categories: Category[];
  collections: AssetCollection[];
  items: CatalogueAsset[];
  /** Matching assets across all pages. */
  total: number;
  /** Assets filed directly under each category, ignoring the filter. */
  counts: Record<string, number>;
}
export interface FloorFinish extends AssetRef {
  levelId: string;
  roomId: string;
}
export interface WallFinish extends AssetRef {
  levelId: string;
  wallId: string;
  side: "A" | "B";
}
/** All sides of one column. The ID is a structural column or round fixture. */
export interface ColumnFinish extends AssetRef {
  levelId: string;
  columnId: string;
}
export type SurfaceFinish = FloorFinish | WallFinish | ColumnFinish;
/** Furniture standing on a level's floor. Its asset supplies the real size. */
export interface PlacedItem extends AssetRef {
  id: string;
  levelId: string;
  /** Centre of the footprint in plan millimetres. */
  x: number;
  y: number;
  /** Counter-clockwise on the plan. At 0 the front faces down the plan (-y). */
  rotationDeg: number;
}
export interface DesignState {
  versionId: string;
  revision: number;
  finishes: SurfaceFinish[];
  items: PlacedItem[];
  assets: CatalogueAsset[];
}
