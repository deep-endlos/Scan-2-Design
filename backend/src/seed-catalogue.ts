import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createCanvas, loadImage, type SKRSContext2D } from "@napi-rs/canvas";
import { createConnection } from "mongoose";
import type { CatalogueAsset, AssetFile } from "@scan-design/shared";
import { catalogue, fileKey } from "./catalogue.js";
import {
  categoryRows,
  slugOf,
  solidColours,
  solidRevision,
} from "./catalogue-data.js";
import { readConfig } from "./config.js";
import { mirrorModel } from "./mirror-model.js";
import { createS3Storage } from "./storage/s3.js";

const manifest = [
  {
    name: "Tiles043",
    category: "Floor tiles",
    target: "floor",
    revision: 1,
    repeat: 2000,
  },
  {
    name: "WoodFloor007",
    category: "Wooden flooring",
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
// Sizes come from scripts/catalogue-preview.mjs, which also makes the thumbnail.
const models = [
  {
    file: "lv-ct-001-02",
    name: "Round Coffee Table",
    category: "Coffee tables",
    revision: 1,
    size: { widthMm: 600, heightMm: 400, depthMm: 600 },
  },
  {
    file: "lv-st-001",
    name: "Side Table with Shelves",
    category: "Side tables",
    revision: 1,
    size: { widthMm: 450, heightMm: 600, depthMm: 600 },
  },
] as const;
const config = readConfig();
const storage = createS3Storage(config);
const root = resolve(
  process.argv[2] ?? "../assets/sources/materials/ambientcg",
);
const modelRoot = resolve(
  process.argv[3] ?? "../assets/sources/models/nestlike",
);
async function storeFile(bytes: Buffer, mime: string) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await storage.writeVerifiedObject(
    fileKey(config.S3_OBJECT_PREFIX, sha256),
    bytes,
    mime,
  );
  return { sha256, mime };
}
async function store(
  bytes: Buffer,
  widthPx: number,
  heightPx: number,
  colorSpace: NonNullable<AssetFile["colorSpace"]>,
) {
  return {
    ...(await storeFile(bytes, "image/jpeg")),
    widthPx,
    heightPx,
    colorSpace,
  };
}
async function thumbnailOf(
  paint: (context: SKRSContext2D, size: number) => void,
) {
  const canvas = createCanvas(256, 256);
  paint(canvas.getContext("2d"), 256);
  return store(canvas.toBuffer("image/jpeg", 88), 256, 256, "srgb");
}
const connection = await createConnection(config.MONGODB_URI).asPromise();
try {
  const { assets, categories, collections } = catalogue(connection);
  await assets.createIndex({ assetId: 1, revision: -1 }, { unique: true });
  await categories.createIndex({ id: 1 }, { unique: true });
  await collections.createIndex({ id: 1 }, { unique: true });
  const publish = async (
    record: CatalogueAsset,
    collection: { id: string; name: string },
  ) => {
    if (!tree.some((c) => c.id === record.categoryId))
      throw new Error("Unknown category " + record.categoryId);
    await assets.updateOne(record, { $setOnInsert: record }, { upsert: true });
    await collections.updateOne(
      { id: collection.id },
      {
        $set: { name: collection.name },
        $addToSet: { assetIds: record.assetId },
      },
      { upsert: true },
    );
    console.log(record.name, "revision", record.revision);
  };
  const tree = categoryRows();
  for (const { id, ...category } of tree)
    await categories.updateOne({ id }, { $set: category }, { upsert: true });

  for (const [family, colours] of Object.entries(solidColours))
    for (const [name, color] of Object.entries(colours))
      await publish(
        {
          assetId: "solid-" + slugOf(name),
          revision: solidRevision,
          name,
          categoryId: slugOf(family),
          type: "pbr",
          targets: ["floor", "wall"],
          thumbnail: await thumbnailOf((context, size) => {
            context.fillStyle = color;
            context.fillRect(0, 0, size, size);
          }),
          color,
          maps: {},
          // Nominal. A solid colour has no repeat.
          dimensions: { widthMm: 1000, heightMm: 1000, estimated: true },
          source: { creator: "Scan To Design", license: "Generated colour" },
        },
        { id: "pastel-colours", name: "Pastel colours" },
      );

  for (const { file, name, category, revision, size } of models) {
    const image = await loadImage(
      await readFile(resolve(modelRoot, file + ".jpg")),
    );
    await publish(
      {
        assetId: file,
        revision,
        name,
        categoryId: slugOf(category),
        type: "furniture",
        targets: [],
        thumbnail: await thumbnailOf((context, edge) =>
          context.drawImage(image, 0, 0, edge, edge),
        ),
        model: await storeFile(
          await readFile(resolve(modelRoot, file + ".glb")),
          "model/gltf-binary",
        ),
        maps: {},
        dimensions: { ...size, estimated: false },
        source: { creator: "Supplied model", license: "Rights not recorded" },
      },
      { id: "furniture-models", name: "Furniture models" },
    );
  }

  const mirror = { widthMm: 600, heightMm: 800, depthMm: 30 };
  await publish(
    {
      assetId: "wall-mirror",
      revision: 1,
      name: "Wall Mirror",
      categoryId: slugOf("Mirrors"),
      type: "furniture",
      targets: [],
      mount: "wall",
      // Above a basin or a vanity.
      mountHeightMm: 1000,
      resize: { widthMm: [300, 2400], heightMm: [300, 2200] },
      thumbnail: await thumbnailOf((context, size) => {
        context.fillStyle = "#f1f2f4";
        context.fillRect(0, 0, size, size);
        context.fillStyle = "#303136";
        context.fillRect(size * 0.2, size * 0.1, size * 0.6, size * 0.8);
        const shine = context.createLinearGradient(0, 0, size, size);
        shine.addColorStop(0.2, "#dfe9ef");
        shine.addColorStop(0.5, "#f8fbfc");
        shine.addColorStop(0.8, "#bccad3");
        context.fillStyle = shine;
        context.fillRect(size * 0.22, size * 0.12, size * 0.56, size * 0.76);
      }),
      model: await storeFile(
        mirrorModel(mirror.widthMm, mirror.heightMm, mirror.depthMm),
        "model/gltf-binary",
      ),
      maps: {},
      dimensions: { ...mirror, estimated: false },
      source: { creator: "Scan To Design", license: "Generated model" },
    },
    { id: "furniture-models", name: "Furniture models" },
  );

  for (const { name, category, target, revision, repeat } of manifest) {
    const categoryId = slugOf(category);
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
        thumbnail = await thumbnailOf((context, size) =>
          context.drawImage(image, 0, 0, size, size),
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
    await publish(record, { id: "ambientcg", name: "ambientCG" });
  }
} finally {
  await connection.close();
}
