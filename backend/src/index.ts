import { createConnection } from "mongoose";
import { Redis } from "ioredis";
import { createApp } from "./api/app.js";
import { loadFloorplanDeriver } from "./api/derive.js";
import { readConfig } from "./config.js";
import { createJobQueues, createDispatcher } from "./queues/dispatch.js";
import { createRedisEvents } from "./queues/events.js";
import { createMongoDatabase } from "./repositories/database.js";
import { ScanRepository } from "./repositories/scan-repository.js";
import { createS3Storage } from "./storage/s3.js";

async function start() {
  const config = readConfig();
  const connection = await createConnection(config.MONGODB_URI, {
    serverSelectionTimeoutMS: 5_000,
  }).asPromise();
  const redis = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: 1,
    connectTimeout: 5_000,
    commandTimeout: 5_000,
    enableOfflineQueue: false,
    lazyConnect: true,
  });
  redis.on("error", () =>
    console.error(JSON.stringify({ event: "api.redis_error" })),
  );
  try {
    await redis.connect();
    const db = await createMongoDatabase(connection);
    const deriveFloorplan = await loadFloorplanDeriver();
    const events = await createRedisEvents(redis, config.REDIS_QUEUE_PREFIX);
    const repository = new ScanRepository(db, events);
    const storage = createS3Storage(config);
    const queues = createJobQueues(redis, config.REDIS_QUEUE_PREFIX);
    const dispatcher = createDispatcher(repository, queues);
    const app = createApp({
      repository,
      events,
      storage,
      deriveFloorplan,
      dispatch: dispatcher.dispatch,
      origins: config.CORS_ORIGIN,
      objectPrefix: config.S3_OBJECT_PREFIX,
      maxUploadBytes: config.MAX_UPLOAD_BYTES,
      presignTtl: config.PRESIGN_TTL_SECONDS,
      uploadRateLimit: config.UPLOAD_RATE_LIMIT_PER_MINUTE,
    });
    const server = app.listen(config.API_PORT, "127.0.0.1");
    const sockets = new Set<import("node:net").Socket>();
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopping = false;
    let reconciliation: Promise<void> | undefined;
    function schedule() {
      if (stopping) return;
      timer = setTimeout(() => {
        reconciliation = dispatcher
          .reconcile()
          .catch(() =>
            console.error(JSON.stringify({ event: "queue.reconcile_failed" })),
          )
          .finally(schedule);
      }, 5_000);
      timer.unref();
    }
    schedule();
    server.once("listening", () =>
      console.log(
        JSON.stringify({
          event: "api.listening",
          address: "127.0.0.1",
          port: config.API_PORT,
        }),
      ),
    );
    async function shutdown() {
      if (stopping) return;
      stopping = true;
      clearTimeout(timer);
      const closed = new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      for (const socket of sockets) socket.destroy();
      await closed;
      await reconciliation;
      events.close();
      storage.close();
      await queues.close();
      redis.disconnect();
      await connection.close();
    }
    server.once("error", () => {
      console.error(
        JSON.stringify({ event: "api.listen_failed", port: config.API_PORT }),
      );
      process.exitCode = 1;
      void shutdown();
    });
    process.once("SIGINT", () => void shutdown());
    process.once("SIGTERM", () => void shutdown());
  } catch (error) {
    redis.disconnect();
    await connection.close();
    throw error;
  }
}

start().catch((error) => {
  console.error(
    JSON.stringify({
      event: "api.startup_failed",
      errorType: error instanceof Error ? error.name : "unknown",
    }),
  );
  process.exitCode = 1;
});
