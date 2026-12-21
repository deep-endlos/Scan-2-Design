import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { createConnection } from "mongoose";
import type { CatalogueAsset, AssetFile } from "@scan-design/shared";
import { catalogue, fileKey } from "./catalogue.js";
import { readConfig } from "./config.js";
import { createS3Storage } from "./storage/s3.js";

const manifest = [
  {
    name: "Tiles043",
    category: "Floor Tiles",
    target: "floor",
    revision: 1,
    repeat: 2000,
  },
  {
    name: "WoodFloor007",
    category: "Wooden Flooring",
    target: "floor",
    revision: 1,
    repeat: 2000,
  },
  {
    name: "Wallpaper002C",
    category: "Wallpaper",
    target: "wall",
    revision: 1,
    repeat: 1000,
  },
] as const;
const config = readConfig();
const storage = createS3Storage(config);
const root = resolve(
  process.argv[2] ?? "../assets/sources/materials/ambientcg",
);
async function store(
  bytes: Buffer,
  widthPx: number,
  heightPx: number,
  colorSpace: NonNullable<AssetFile["colorSpace"]>,
) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const mime = "image/jpeg";
  await storage.writeVerifiedObject(
    fileKey(config.S3_OBJECT_PREFIX, sha256),
    bytes,
    mime,
  );
  return { sha256, mime, widthPx, heightPx, colorSpace };
}
const connection = await createConnection(config.MONGODB_URI).asPromise();
try {
  const { assets, categories, collections } = catalogue(connection);
  await assets.createIndex({ assetId: 1, revision: -1 }, { unique: true });
  await categories.createIndex({ id: 1 }, { unique: true });
  await collections.createIndex({ id: 1 }, { unique: true });
  await categories.updateOne(
    { id: "finishes" },
    { $set: { name: "Finishes", parentId: null } },
    { upsert: true },
  );
  for (const { name, category, target, revision, repeat } of manifest) {
    const categoryId = category.toLowerCase().replaceAll(" ", "-");
    const assetId = "ambientcg-" + name.toLowerCase();
    const maps: CatalogueAsset["maps"] = {};
    const pack = name + "_2K-JPG";
    let thumbnail: AssetFile | undefined;
    for (const [key, suffix] of [
      ["color", "Color"],
      ["roughness", "Roughness"],
      ["normalGL", "NormalGL"],
      ["displacement", "Displacement"],
      ["occlusion", "AmbientOcclusion"],
    ] as const) {
      const bytes = await readFile(
        resolve(root, pack, pack + "_" + suffix + ".jpg"),
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" && key !== "color") return null;
        throw error;
      });
      if (!bytes) continue;
      const image = await loadImage(bytes);
      maps[key] = await store(
        bytes,
        image.width,
        image.height,
        key === "color" ? "srgb" : "linear",
      );
      if (key === "color") {
        const canvas = createCanvas(256, 256);
        canvas.getContext("2d").drawImage(image, 0, 0, 256, 256);
        thumbnail = await store(
          canvas.toBuffer("image/jpeg", 88),
          256,
          256,
          "srgb",
        );
      }
    }
    if (!thumbnail) throw new Error("Missing color map");
    const record: CatalogueAsset = {
      assetId,
      revision,
      name,
      categoryId,
      type: "pbr",
      targets: [target],
      thumbnail,
      maps,
      dimensions: { widthMm: repeat, heightMm: repeat, estimated: true },
      source: {
        creator: "ambientCG",
        url: "https://ambientcg.com/view?id=" + name,
        license: "CC0-1.0",
        licenseUrl: "https://docs.ambientcg.com/license/",
      },
    };
    await categories.updateOne(
      { id: categoryId },
      { $set: { name: category, parentId: "finishes" } },
      { upsert: true },
    );
    await assets.updateOne(record, { $setOnInsert: record }, { upsert: true });
    await collections.updateOne(
      { id: "ambientcg" },
      { $set: { name: "ambientCG" }, $addToSet: { assetIds: assetId } },
      { upsert: true },
    );
    console.log(name, "revision", revision);
  }
} finally {
  await connection.close();
}
