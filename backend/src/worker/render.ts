import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { createConnection } from "mongoose";
import { z } from "zod";
import type { FloorplanDocument } from "@scan-design/shared";
import { catalogue, fileKey } from "../catalogue.js";
import { readConfig } from "../config.js";
import { renders, renderQueue, imageKey } from "../render.js";
import { createS3Storage } from "../storage/s3.js";

const config = readConfig();
const connection = await createConnection(config.MONGODB_URI).asPromise();
const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
const records = renders(connection);
const db = catalogue(connection);
const storage = createS3Storage(config);
const run = promisify(execFile);
const worker = new Worker<{ id: string }>(
  renderQueue,
  async (job) => {
    const id = z.uuid().parse(job.data.id);
    const attempt = randomUUID();
    const record = await records.findOneAndUpdate(
      { _id: id, status: { $in: ["queued", "running"] } },
      { $set: { status: "running", attempt } },
      { returnDocument: "after" },
    );
    if (!record) return;
    let cwd: string | undefined;
    try {
      cwd = await mkdtemp(join(tmpdir(), "still-"));
      const { settings, projectId } = record;
      const { versionId, revision } = settings;
      const plan = await connection
        .db!.collection<{
          _id: string;
          projectId: string;
          document: FloorplanDocument;
          cadV3?: { draft: unknown };
        }>("sd_floorplan_versions")
        .findOne({ _id: versionId, projectId });
      const design = revision
        ? await db.designs.findOne({ projectId, versionId, revision })
        : { finishes: [], items: [] };
      if (!plan || !design) throw Error("snapshot");
      const items = design.items ?? [];
      const refs = [...design.finishes, ...items];
      const assets = refs.length
        ? await db.assets
            .find({
              $or: refs.map(({ assetId, revision }) => ({
                assetId,
                revision,
              })),
            })
            .toArray()
        : [];
      const store = async (name: string, hash: string) => {
        const stream = await storage.readObject(
          fileKey(config.S3_OBJECT_PREFIX, hash),
        );
        await writeFile(
          join(cwd!, name),
          new Uint8Array(await new Response(stream).arrayBuffer()),
        );
      };
      for (const [i, asset] of assets.entries()) {
        if (asset.model) await store(i + "-model.glb", asset.model.sha256);
        for (const key of ["color", "normalGL", "roughness"] as const) {
          const map = asset.maps[key];
          if (!map || settings.preset === "clay") continue;
          await store(i + "-" + key + ".jpg", map.sha256);
        }
      }
      await writeFile(
        join(cwd, "furniture.json"),
        JSON.stringify(
          items.map(({ id, levelId, x, y, rotationDeg, size, ...ref }) => ({
            id,
            x,
            y,
            rotationDeg,
            size,
            elevationMm:
              (plan.document.levels.find((l) => l.id === levelId)
                ?.elevationMm ?? 0) + (ref.elevationMm ?? 0),
            model:
              assets.findIndex(
                (a) => a.assetId === ref.assetId && a.revision === ref.revision,
              ) + "-model.glb",
          })),
        ),
      );
      await writeFile(
        join(cwd, "snapshot.json"),
        JSON.stringify({
          settings,
          document: plan.document,
          cadDraft: plan.cadV3?.draft,
          design: { finishes: design.finishes, assets },
        }),
      );
      const options = {
        cwd,
        timeout: 600000,
        killSignal: "SIGKILL" as const,
        maxBuffer: 8388608,
        env: {
          PATH: process.env.PATH,
          HOME: cwd,
          CYCLES_DEVICE: process.env.CYCLES_DEVICE ?? "CPU",
        },
      };
      await run(
        process.execPath,
        ["/app/frontend/src/viewer3d/export.mjs"],
        options,
      );
      await run("python", ["/app/render.py"], options);
      const metrics = z
        .object({ seconds: z.number(), peakMiB: z.number() })
        .parse(JSON.parse(await readFile(join(cwd, "metrics.json"), "utf8")));
      await storage.writeVerifiedObject(
        imageKey(config.S3_OBJECT_PREFIX, id),
        await readFile(join(cwd, "image.png")),
        "image/png",
      );
      await records.updateOne(
        { _id: id, attempt },
        { $set: { status: "done", ...metrics } },
      );
    } catch (error) {
      await records.updateOne(
        { _id: id, attempt },
        { $set: { status: "failed" } },
      );
      console.error({
        event: "render.failed",
        id,
        code: (error as NodeJS.ErrnoException).code,
      });
      throw Error("Render failed");
    } finally {
      if (cwd) await rm(cwd, { recursive: true, force: true });
    }
  },
  { connection: redis, prefix: config.REDIS_QUEUE_PREFIX, concurrency: 1 },
);
worker.on("error", () => console.error("render.worker_error"));
worker.on("failed", (job) => {
  if (job?.id)
    void records
      .updateOne(
        { _id: job.id, status: "running" },
        { $set: { status: "failed" } },
      )
      .catch(() => console.error("render.status_error"));
});
process.once("SIGTERM", async () => {
  await worker.close();
  storage.close();
  redis.disconnect();
  await connection.close();
});
