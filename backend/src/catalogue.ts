import type { Connection } from "mongoose";
import type {
  AssetCollection,
  CatalogueAsset,
  Category,
  PlacedItem,
  SurfaceFinish,
} from "@scan-design/shared";
export function catalogue(connection: Connection) {
  const db = connection.db!;
  return {
    assets: db.collection<CatalogueAsset>("sd_catalogue_assets"),
    categories: db.collection<Category>("sd_catalogue_categories"),
    collections: db.collection<AssetCollection>("sd_catalogue_collections"),
    designs: db.collection<{
      projectId: string;
      versionId: string;
      revision: number;
      finishes: SurfaceFinish[];
      /** Absent on designs saved before furniture placement. */
      items?: PlacedItem[];
      createdAt: Date;
    }>("sd_design_versions"),
  };
}
export const fileKey = (prefix: string, hash: string) =>
  prefix + "/catalogue/" + hash;
