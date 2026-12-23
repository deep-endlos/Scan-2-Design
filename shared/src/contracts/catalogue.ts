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
/** Size of a placed item. Width runs along its front, depth from front to back. */
export interface ItemSize {
  widthMm: number;
  depthMm: number;
  heightMm: number;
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
  /** Where furniture belongs. It stands on the floor unless it hangs on a wall. */
  mount?: "wall";
  /** Height of a wall item's lower edge when it is first placed. */
  mountHeightMm?: number;
  /** Dimensions a customer may change, each with its smallest and largest value. */
  resize?: Partial<Record<keyof ItemSize, [number, number]>>;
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
/** Furniture on a level's floor or wall. Its asset supplies the usual size. */
export interface PlacedItem extends AssetRef {
  id: string;
  levelId: string;
  /** Centre of the footprint in plan millimetres. */
  x: number;
  y: number;
  /** Counter-clockwise on the plan. At 0 the front faces down the plan (-y). */
  rotationDeg: number;
  /** Lower edge above the floor. Only for items that hang on a wall. */
  elevationMm?: number;
  /** Only when it differs from the asset. The asset's `resize` sets the limits. */
  size?: ItemSize;
}
export interface DesignState {
  versionId: string;
  revision: number;
  finishes: SurfaceFinish[];
  items: PlacedItem[];
  assets: CatalogueAsset[];
}
