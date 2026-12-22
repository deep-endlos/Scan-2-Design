import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Router } from "express";
import type { Connection } from "mongoose";
import type { Redis } from "ioredis";
import { Queue } from "bullmq";
import {
  idSchema,
  renderSettingsSchema,
  type RenderRecord,
} from "@scan-design/shared";
import { ApiError, parse } from "./api/errors.js";
import type { ScanRepository } from "./repositories/scan-repository.js";
import type { CatalogueServices } from "./api/catalogue.js";

export const renderQueue = "cycles-v1";
export const renders = (connection: Connection) =>
  connection.db!.collection<
    RenderRecord & { _id: string; projectId: string; attempt?: string }
  >("sd_renders");
export const imageKey = (prefix: string, id: string) =>
  prefix + "/renders/" + id + ".png";

export async function createRenders(
  connection: Connection,
  redis: Redis,
  prefix: string,
  repository: ScanRepository,
  catalog: CatalogueServices,
  objectPrefix: string,
) {
  const records = renders(connection);
  await records.createIndex({ projectId: 1, createdAt: -1 });
  const queue = new Queue(renderQueue, { connection: redis, prefix });
  queue.on("error", () => console.error("render.queue_error"));
  const router = Router();
  const path = "/projects/:id/renders";
  router.get(path, async (req, res) => {
    const projectId = parse(idSchema, req.params.id);
    res.json(
      await records
        .find(
          { projectId },
          { projection: { _id: 0, projectId: 0, attempt: 0 } },
        )
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray(),
    );
  });
  router.get(path + "/:renderId/image", async (req, res) => {
    const projectId = parse(idSchema, req.params.id);
    const id = parse(idSchema, req.params.renderId);
    if (!(await records.findOne({ _id: id, projectId, status: "done" })))
      throw new ApiError(404, "INVALID_REQUEST", "Image unavailable.");
    const stream = await catalog.read(imageKey(objectPrefix, id));
    res.type("image/png").set("Cache-Control", "private, no-store");
    await pipeline(stream, res);
  });
  router.post(path, async (req, res) => {
    const projectId = parse(idSchema, req.params.id);
    const settings = parse(renderSettingsSchema, req.body);
    const project = await repository.getProject({ projectId });
    const plan = await repository.getCurrentFloorplan({ projectId });
    const design = await catalog.db.designs.findOne(
      { projectId, versionId: settings.versionId },
      { sort: { revision: -1 } },
    );
    if (
      project?.status !== "ready_for_design" ||
      plan?.id !== settings.versionId ||
      !plan.validation?.final?.report.passed ||
      (design?.revision ?? 0) !== settings.revision
    )
      throw new ApiError(
        409,
        "VERSION_CONFLICT",
        "Reload the approved design before rendering.",
      );
    if (
      (await records.countDocuments({
        projectId,
        status: { $in: ["queued", "running"] },
      })) >= 3
    )
      throw new ApiError(
        429,
        "INVALID_REQUEST",
        "Wait for a render to finish.",
      );
    const id = randomUUID();
    const record: RenderRecord = {
      id,
      settings,
      status: "queued",
      createdAt: new Date().toISOString(),
    };
    await records.insertOne({ ...record, _id: id, projectId });
    try {
      await queue.add(
        "still",
        { id },
        { jobId: id, removeOnComplete: 100, removeOnFail: 100 },
      );
    } catch {
      await records.updateOne(
        { _id: id, status: "queued" },
        { $set: { status: "failed" } },
      );
      throw new ApiError(
        503,
        "INVALID_REQUEST",
        "Render queue unavailable. Please retry.",
      );
    }
    res.status(202).json(record);
  });
  return { router, close: () => queue.close() };
}
