import { catalogue } from "./catalogue.js";
import { createRenders } from "./render.js";
import { setMaxListeners } from "node:events";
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
import { createNestlikeAuthenticator } from "./api/nestlike-auth.js";
import {
  createPairingRedeemer,
  createScannerPairingIssuer,
} from "./api/scanner-pairing.js";
import { createCodeDelivery } from "./api/code-delivery.js";
import { createLocalAuth } from "./api/local-auth.js";
import { createScanService } from "./scan/service.js";
import { ApiError } from "./api/errors.js";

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
    const deriveFloorplan = loadFloorplanDeriver();
    const events = await createRedisEvents(redis, config.REDIS_QUEUE_PREFIX);
    const repository = new ScanRepository(db, events);
    const localAuth = config.AUTH_JWT_SECRET
      ? await createLocalAuth(connection, {
          jwtSecret: config.AUTH_JWT_SECRET,
          accessMinutes: config.AUTH_ACCESS_MINUTES,
          refreshDays: config.AUTH_REFRESH_DAYS,
          cookieSecure: config.AUTH_COOKIE_SECURE,
          cookieDomain: config.AUTH_COOKIE_DOMAIN,
          cookieSameSite: config.AUTH_COOKIE_SAMESITE,
          redeemPairing: createPairingRedeemer(
            connection,
            async (accountId, projectId) =>
              !!(await repository.getProject({
                projectId,
                ownerAccountId: accountId,
              })),
          ),
          deliverCode: createCodeDelivery(config),
        })
      : undefined;
    const authenticateAccount =
      localAuth?.authenticateAccount ??
      (config.NESTLIKE_AUTH_ORIGIN
        ? createNestlikeAuthenticator(config.NESTLIKE_AUTH_ORIGIN)
        : undefined);
    const scannerPairing =
      authenticateAccount && config.SCANNER_HANDOFF_ORIGIN
        ? await createScannerPairingIssuer(
            connection,
            config.SCANNER_HANDOFF_ORIGIN,
            async (request, projectId) => {
              const accountId: unknown = request.res?.locals.accountId;
              if (typeof accountId !== "string")
                throw new ApiError(
                  401,
                  "AUTH_REQUIRED",
                  "Sign in to your NestLIKE account.",
                );
              if (
                !(await repository.getProject({
                  projectId,
                  ownerAccountId: accountId,
                }))
              )
                throw new ApiError(
                  404,
                  "PROJECT_NOT_FOUND",
                  "Project not found.",
                );
              return accountId;
            },
          )
        : undefined;
    const storage = createS3Storage(config);
    const queues = createJobQueues(redis, config.REDIS_QUEUE_PREFIX);
    const dispatcher = createDispatcher(repository, queues);
    const shutdownSignal = new AbortController();
    // Active projects can leave many EventSource connections open at once.
    setMaxListeners(0, shutdownSignal.signal);
    const catalog = catalogue(connection);
    await catalog.designs.createIndex(
      { projectId: 1, versionId: 1, revision: -1 },
      { unique: true },
    );
    const scanner = localAuth
      ? {
          scans: createScanService({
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
            dispatch: dispatcher.dispatchScan,
          }),
        }
      : undefined;
    const renders = await createRenders(
      connection,
      redis,
      config.REDIS_QUEUE_PREFIX,
      repository,
      { db: catalog, read: storage.readObject },
      config.S3_OBJECT_PREFIX,
    );
    const app = createApp({
      renderRouter: renders.router,
      authenticateAccount,
      authRouter: localAuth?.router,
      scanner,
      scannerPairing,
      catalogue: { db: catalog, read: storage.readObject },
      repository,
      events,
      storage,
      deriveFloorplan,
      dispatch: dispatcher.dispatch,
      origins: config.CORS_ORIGIN,
      scannerDashboardOrigin:
        config.SCANNER_DASHBOARD_ENABLED === "true"
          ? config.SCANNER_HANDOFF_ORIGIN
          : undefined,
      objectPrefix: config.S3_OBJECT_PREFIX,
      maxUploadBytes: config.MAX_UPLOAD_BYTES,
      presignTtl: config.PRESIGN_TTL_SECONDS,
      cadV2: config.CAD_V2_ENABLED,
      cadV3: config.CAD_V3_ENABLED,
      dwgQualification: config.CAD_DWG_QUALIFICATION,
      uploadRateLimit: config.UPLOAD_RATE_LIMIT_PER_MINUTE,
      shutdown: shutdownSignal.signal,
      async readiness() {
        if (
          !connection.db ||
          connection.readyState !== 1 ||
          redis.status !== "ready"
        )
          return false;
        try {
          await Promise.all([
            connection.db.command({ ping: 1 }, { timeoutMS: 2_500 }),
            redis.ping(),
          ]);
          return true;
        } catch {
          return false;
        }
      },
    });
    const server = app.listen(config.API_PORT, config.API_BIND_HOST);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reconciliation: Promise<void> | undefined;
    function schedule() {
      if (shutdownSignal.signal.aborted) return;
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
          address: config.API_BIND_HOST,
          port: config.API_PORT,
        }),
      ),
    );
    async function shutdown() {
      if (shutdownSignal.signal.aborted) return;
      clearTimeout(timer);
      const closed = new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      shutdownSignal.abort();
      const deadline = setTimeout(() => server.closeAllConnections(), 70_000);
      deadline.unref();
      await closed;
      clearTimeout(deadline);
      await reconciliation;
      events.close();
      storage.close();
      await queues.close();
      await renders.close();
      redis.disconnect();
      await connection.close();
      console.info(JSON.stringify({ event: "api.stopped" }));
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
