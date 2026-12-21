import { createLibreDwgConverter } from "../cad/dwg/index.js";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import {
  detectRooms,
  suggestStructural,
  validateFloorplan,
} from "@scan-design/shared/geometry";
import { Redis } from "ioredis";
import { createConnection } from "mongoose";
import { readConfig } from "../config.js";
import { createRedisEvents } from "../queues/events.js";
import { createMongoDatabase } from "../repositories/database.js";
import { ScanRepository } from "../repositories/scan-repository.js";
import { createS3Storage } from "../storage/s3.js";
import { reclaimStorage } from "../storage/reclaim.js";
import { createScanProcessor } from "../scan/processor.js";
import { createScanService } from "../scan/service.js";
import { catalogue } from "../catalogue.js";
import { startSourceWorker } from "./index.js";
import { startValidationWorker } from "./validate.js";
import { checkCadRuntime } from "./source/cad.js";

async function run() {
  const config = readConfig();
  const mongo = createConnection(config.MONGODB_URI, {
    serverSelectionTimeoutMS: 5_000,
  });
  const redis = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    connectTimeout: 5_000,
    lazyConnect: true,
  });
  redis.on("error", () =>
    console.error(JSON.stringify({ event: "worker.redis_error" })),
  );
  const storage = createS3Storage(config);
  let events: Awaited<ReturnType<typeof createRedisEvents>> | undefined;
  const workers: {
    close(): Promise<unknown>;
    isRunning(): boolean;
    waitUntilReady(): Promise<unknown>;
  }[] = [];
  let healthServer: Server | undefined;
  const shutdown = new AbortController();
  const stopping = new Promise<void>((resolve) =>
    shutdown.signal.addEventListener("abort", () => resolve(), { once: true }),
  );
  const stop = () => shutdown.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  let maintenance: ReturnType<typeof setInterval> | undefined;
  let sweeping: Promise<void> | undefined;

  try {
    await Promise.all([mongo.asPromise(), redis.connect()]);
    const database = await createMongoDatabase(mongo);
    events = await createRedisEvents(redis, config.REDIS_QUEUE_PREFIX);
    const repository = new ScanRepository(database, events);
    const queue = { connection: redis, queuePrefix: config.REDIS_QUEUE_PREFIX };
    const cad =
      config.CAD_V2_ENABLED || config.CAD_V3_ENABLED
        ? {
            python: config.CAD_PYTHON,
            scratch: config.CAD_SCRATCH,
            v3: config.CAD_V3_ENABLED,
            ...(config.CAD_DWG_QUALIFICATION && config.CAD_V3_ENABLED
              ? {
                  converter: createLibreDwgConverter({ mode: "qualification" }),
                }
              : {}),
            // Direct CAD import uses drawing evidence only. Keep the offline
            // detector tools separate from the production job path.
          }
        : undefined;
    if (cad) await checkCadRuntime(cad);
    const catalog = catalogue(mongo);
    const scans = createScanService({
      repository,
      storage,
      prefix: config.S3_OBJECT_PREFIX,
      presignTtl: config.PRESIGN_TTL_SECONDS,
      designRevision: async (projectId, versionId) =>
        (
          await catalog.designs.findOne(
            { projectId, versionId },
            { sort: { revision: -1 } },
          )
        )?.revision ?? 0,
      // The worker only publishes; jobs are queued by the API.
      dispatch: () => Promise.resolve(),
    });
    workers.push(
      startSourceWorker({
        ...queue,
        processScan: createScanProcessor({
          repository,
          storage,
          prefix: config.S3_OBJECT_PREFIX,
          publish: scans.autoPublish,
        }),
        dependencies: {
          repository,
          storage,
          detectRooms,
          suggestStructural,
          shutdown: shutdown.signal,
          ...(cad ? { cad } : {}),
          limits: {
            maxUploadBytes: config.MAX_UPLOAD_BYTES,
            maxDxfEntities: config.MAX_DXF_ENTITIES,
            maxPdfPages: config.MAX_PDF_PAGES,
          },
        },
      }),
    );
    workers.push(
      startValidationWorker({
        ...queue,
        dependencies: { repository, validateFloorplan },
      }),
    );
    await Promise.all(workers.map((worker) => worker.waitUntilReady()));
    if (shutdown.signal.aborted) return;
    if (config.WORKER_HEALTH_PORT) {
      healthServer = createServer((req, res) => {
        if (req.method !== "GET" || req.url !== "/health/ready") {
          res.writeHead(404).end();
          return;
        }
        const ready =
          !shutdown.signal.aborted &&
          mongo.readyState === 1 &&
          redis.status === "ready" &&
          workers.every((worker) => worker.isRunning());
        res.writeHead(ready ? 200 : 503, { "Cache-Control": "no-store" }).end();
      });
      const listening = once(healthServer, "listening");
      healthServer.listen(config.WORKER_HEALTH_PORT, "127.0.0.1");
      await listening;
    }
    function sweep() {
      sweeping ??= reclaimStorage(database, storage, config.S3_OBJECT_PREFIX)
        .catch(() =>
          console.error(JSON.stringify({ event: "worker.reclamation_failed" })),
        )
        .finally(() => {
          sweeping = undefined;
        });
    }
    maintenance = setInterval(sweep, 60 * 60 * 1000);
    maintenance.unref();
    sweep();
    console.info(JSON.stringify({ event: "worker.ready" }));
    await stopping;
  } finally {
    clearInterval(maintenance);
    if (healthServer?.listening) {
      const server = healthServer;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    const closed = await Promise.allSettled(
      workers.map((worker) => worker.close()),
    );
    await sweeping;
    events?.close();
    redis.disconnect();
    storage.close();
    await mongo.close();
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    if (closed.some((result) => result.status === "rejected")) {
      process.exitCode = 1;
      console.error(JSON.stringify({ event: "worker.shutdown_failed" }));
    } else if (shutdown.signal.aborted) {
      console.info(JSON.stringify({ event: "worker.stopped" }));
    }
  }
}

void run().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      event: "worker.startup_failed",
      errorType: error instanceof Error ? error.name : "unknown",
    }),
  );
  process.exitCode = 1;
});
