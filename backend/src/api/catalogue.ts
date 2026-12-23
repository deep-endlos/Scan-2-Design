import { pipeline } from "node:stream/promises";
import { Router } from "express";
import { z } from "zod";
import {
  idSchema,
  type CatalogueAsset,
  type ItemSize,
  type PlacedItem,
} from "@scan-design/shared";
import { boundaryIssue, itemSize } from "@scan-design/shared/geometry";
import { ApiError, parse } from "./errors.js";
import { fileKey, type catalogue } from "../catalogue.js";
import type { ScanRepository } from "../repositories/scan-repository.js";

export interface CatalogueServices {
  db: ReturnType<typeof catalogue>;
  read: (key: string) => Promise<ReadableStream<Uint8Array>>;
}
const slug = z.string().regex(/^[a-z0-9-]{1,100}$/);
const slugId = z.string().regex(/^[\w-]{1,100}$/);
const positive = z.number().int().positive();
const ref = z.object({ assetId: slug, revision: positive });
const maxItems = 500;
const length = z.number().positive().max(50000);
const coordinate = z.number().min(-1e6).max(1e6);
const base = {
  versionId: idSchema,
  baseRevision: z.number().int().nonnegative(),
  levelId: idSchema,
};
const common = { ...base, asset: ref.nullable() };
const change = z.union([
  z.strictObject({ ...common, roomId: idSchema }),
  z.strictObject({ ...common, wallId: idSchema, side: z.enum(["A", "B"]) }),
  z.strictObject({ ...common, columnId: idSchema }),
  // Adds, replaces or (with null) removes one piece of furniture.
  z.strictObject({
    ...base,
    itemId: slugId,
    item: z
      .strictObject({
        ...ref.shape,
        x: coordinate,
        y: coordinate,
        rotationDeg: z.number().min(0).lt(360),
        elevationMm: z.number().min(0).max(50000).optional(),
        size: z
          .strictObject({
            widthMm: length,
            depthMm: length,
            heightMm: length,
          })
          .optional(),
      })
      .nullable(),
  }),
]);
/** Why an item may not have the height or size it asks for. */
function adjustmentIssue(
  asset: CatalogueAsset,
  { elevationMm, size }: Pick<PlacedItem, "elevationMm" | "size">,
) {
  if (elevationMm !== undefined && asset.mount !== "wall")
    return "This item stands on the floor.";
  if (!size) return undefined;
  const usual = itemSize({}, asset);
  for (const key of Object.keys(usual) as (keyof ItemSize)[]) {
    const [low, high] = asset.resize?.[key] ?? [usual[key], usual[key]];
    if (size[key] < low || size[key] > high)
      return "This item is not made in that size.";
  }
  return undefined;
}
const projection = { _id: 0 };
const latest = [
  { $sort: { assetId: 1, revision: -1 } },
  { $group: { _id: "$assetId", latest: { $first: "$$ROOT" } } },
  { $replaceWith: "$latest" },
];
export function catalogueRoutes(
  { db, read }: CatalogueServices,
  repository: ScanRepository,
  prefix: string,
) {
  const router = Router();
  const { assets, categories, collections, designs } = db;
  router.get("/catalogue", async (req, res) => {
    const { q, category, collection, offset } = parse(
      z.strictObject({
        q: z.string().trim().max(80).default(""),
        category: slug.optional(),
        collection: slug.optional(),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      req.query,
    );
    const tree = await categories
      .find({}, { projection })
      .sort({ order: 1, name: 1 })
      .toArray();
    const groups = await collections.find({}, { projection }).toArray();
    const ids = new Set([category]);
    if (category)
      for (const parent of ids)
        for (const node of tree) if (node.parentId === parent) ids.add(node.id);
    const counts = await assets
      .aggregate<{ _id: string; count: number }>([
        ...latest,
        { $group: { _id: "$categoryId", count: { $sum: 1 } } },
      ])
      .toArray();
    const [page] = await assets
      .aggregate<{ items: CatalogueAsset[]; total: { count: number }[] }>([
        ...latest,
        {
          $match: {
            ...(category ? { categoryId: { $in: [...ids] } } : {}),
            ...(collection
              ? {
                  assetId: {
                    $in:
                      groups.find((g) => g.id === collection)?.assetIds ?? [],
                  },
                }
              : {}),
            ...(q
              ? {
                  name: {
                    $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
                    $options: "i",
                  },
                }
              : {}),
          },
        },
        {
          $facet: {
            items: [
              {
                $set: {
                  order: {
                    $indexOfArray: [tree.map((c) => c.id), "$categoryId"],
                  },
                },
              },
              { $sort: { order: 1, name: 1, assetId: 1 } },
              { $skip: offset },
              { $limit: 24 },
              { $project: { ...projection, order: 0 } },
            ],
            total: [{ $count: "count" }],
          },
        },
      ])
      .toArray();
    res.json({
      categories: tree,
      collections: groups,
      items: page?.items ?? [],
      total: page?.total[0]?.count ?? 0,
      counts: Object.fromEntries(counts.map((c) => [c._id, c.count])),
    });
  });
  router.get("/catalogue/:assetId/:revision/:file", async (req, res) => {
    const { assetId, revision, file } = parse(
      z.object({
        assetId: slug,
        revision: z.coerce.number().int().positive(),
        file: z.enum([
          "thumbnail",
          "model",
          "color",
          "normalGL",
          "roughness",
          "displacement",
          "occlusion",
        ]),
      }),
      req.params,
    );
    const asset = await assets.findOne({ assetId, revision });
    const blob =
      file === "thumbnail" || file === "model"
        ? asset?.[file]
        : asset?.maps[file];
    if (!blob)
      throw new ApiError(404, "INVALID_REQUEST", "Catalogue file unavailable.");
    const stream = await read(fileKey(prefix, blob.sha256));
    res
      .set("Cache-Control", "private, max-age=31536000, immutable")
      .type(blob.mime);

    await pipeline(stream, res);
  });
  router.route("/projects/:id/design").get(design).post(design);
  async function design(
    req: import("express").Request,
    res: import("express").Response,
  ) {
    const projectId = parse(idSchema, req.params.id);
    const project = await repository.getProject({ projectId });
    const plan = await repository.getCurrentFloorplan({ projectId });
    if (
      !plan ||
      project?.status !== "ready_for_design" ||
      !plan.validation?.final?.report.passed
    )
      throw new ApiError(
        409,
        "VERSION_CONFLICT",
        "Open an approved floor plan.",
      );
    const scope = { projectId, versionId: plan.id };
    const previous = await designs.findOne(scope, { sort: { revision: -1 } });
    let revision = previous?.revision ?? 0;
    let finishes = previous?.finishes ?? [];
    let items = previous?.items ?? [];
    if (req.method === "POST") {
      const input = parse(change, req.body);
      const { levelId } = input;
      if (input.versionId !== plan.id || input.baseRevision !== revision)
        throw new ApiError(
          409,
          "VERSION_CONFLICT",
          "Design changed. Reload before editing.",
        );
      const level = plan.document.levels.find((l) => l.id === levelId);
      // CAD plans keep their structure in the draft.
      const draft = plan.cadV3?.draft.level;
      const structural =
        draft?.id === levelId ? draft.structural : (level?.structural ?? []);
      if (
        !level ||
        ("columnId" in input &&
          !structural.some(
            (s) =>
              s.id === input.columnId &&
              s.kind === "column" &&
              s.status !== "dismissed",
          ) &&
          !level.fixtures?.some(
            (f) => f.id === input.columnId && f.kind === "round",
          )) ||
        ("roomId" in input &&
          !level.rooms.some((r) => r.id === input.roomId)) ||
        ("wallId" in input && !level.walls.some((w) => w.id === input.wallId))
      )
        throw new ApiError(400, "INVALID_REQUEST", "Unknown surface.");
      if ("itemId" in input) {
        const { itemId: id, item } = input;
        const model =
          item &&
          (await assets.findOne({
            assetId: item.assetId,
            revision: item.revision,
            type: "furniture",
            model: { $exists: true },
          }));
        if (item && !model)
          throw new ApiError(
            400,
            "INVALID_REQUEST",
            "Choose a furniture item.",
          );
        const known = items.some((i) => i.id === id);
        if (!item && !known)
          throw new ApiError(400, "INVALID_REQUEST", "Unknown furniture item.");
        if (item && !known && items.length >= maxItems)
          throw new ApiError(
            400,
            "INVALID_REQUEST",
            "This design has reached its furniture limit.",
          );
        const { elevationMm, size, ...rest } = item ?? {};
        const placed = item && {
          id,
          levelId,
          ...(rest as Omit<typeof item, "elevationMm" | "size">),
          ...(elevationMm === undefined ? {} : { elevationMm }),
          ...(size ? { size } : {}),
        };
        const problem =
          placed &&
          model &&
          (adjustmentIssue(model, placed) ??
            boundaryIssue({ ...level, structural }, placed, model));
        if (problem) throw new ApiError(400, "INVALID_REQUEST", problem);
        items = known
          ? items.flatMap((i) => (i.id === id ? (placed ?? []) : i))
          : [...items, placed!];
      }
      const asset = "asset" in input ? input.asset : null;
      const target = "roomId" in input ? "floor" : "wall";
      if (
        asset &&
        !(await assets.findOne({
          ...asset,
          type: "pbr",
          targets: target,
          $or: [
            { "maps.color": { $exists: true } },
            { color: { $exists: true } },
          ],
        }))
      )
        throw new ApiError(
          400,
          "INVALID_REQUEST",
          "Choose a compatible surface finish.",
        );
      if ("roomId" in input) {
        finishes = finishes.filter(
          (f) =>
            f.levelId !== levelId ||
            !("roomId" in f) ||
            f.roomId !== input.roomId,
        );
        if (asset) finishes.push({ levelId, roomId: input.roomId, ...asset });
      } else if ("wallId" in input) {
        finishes = finishes.filter(
          (f) =>
            f.levelId !== levelId ||
            !("wallId" in f) ||
            f.wallId !== input.wallId ||
            f.side !== input.side,
        );
        if (asset)
          finishes.push({
            levelId,
            wallId: input.wallId,
            side: input.side,
            ...asset,
          });
      } else if ("columnId" in input) {
        const { columnId } = input;
        finishes = finishes.filter(
          (f) =>
            f.levelId !== levelId ||
            !("columnId" in f) ||
            f.columnId !== columnId,
        );
        if (asset) finishes.push({ levelId, columnId, ...asset });
      }
      revision++;
      const changed = () =>
        new ApiError(
          409,
          "VERSION_CONFLICT",
          "Design changed. Reload before editing.",
        );
      // Under the project lock a design save cannot interleave with a layout
      // replacement such as publishing a house scan.
      await repository.withProjectLock(projectId, async (_db, record) => {
        if (record.project.currentFloorplanVersionId !== plan.id)
          throw changed();
        try {
          await designs.insertOne({
            ...scope,
            finishes,
            items,
            revision,
            createdAt: new Date(),
          });
        } catch (error) {
          if ((error as { code?: number }).code === 11000) throw changed();
          throw error;
        }
        return { project: record.project, value: undefined };
      });
    }
    const refs = [...finishes, ...items];
    const used = refs.length
      ? await assets
          .find(
            {
              $or: refs.map(({ assetId, revision }) => ({
                assetId,
                revision,
              })),
            },
            { projection },
          )
          .toArray()
      : [];
    res.json({ versionId: plan.id, revision, finishes, items, assets: used });
  }
  return router;
}
