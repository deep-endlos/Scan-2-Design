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
import { startSourceWorker } from "./index.js";
import { startValidationWorker } from "./validate.js";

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
    waitUntilReady(): Promise<unknown>;
  }[] = [];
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
    workers.push(
      startSourceWorker({
        ...queue,
        dependencies: {
          repository,
          storage,
          detectRooms,
          suggestStructural,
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
