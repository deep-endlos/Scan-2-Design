import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { floorplanFixtures } from "@scan-design/shared/fixtures";
import { createConnection } from "mongoose";
import { Redis } from "ioredis";
import { Worker } from "bullmq";
import request from "supertest";
import {
  API_BASE_PATH,
  apiRoutes,
  getJobQueue,
  jobSchema,
  floorplanVersionSchema,
  projectDetailsSchema,
} from "@scan-design/shared";
import type {
  JobPayload,
  FloorplanDocument,
  Level,
  Room,
} from "@scan-design/shared";
import { readConfig } from "../src/config.js";
import { createMongoDatabase } from "../src/repositories/database.js";
import { ScanRepository } from "../src/repositories/scan-repository.js";
import { createRedisEvents } from "../src/queues/events.js";
import { createDispatcher, createJobQueues } from "../src/queues/dispatch.js";
import { createS3Storage } from "../src/storage/s3.js";
import { createApp } from "../src/api/app.js";
import { createScannerPairingIssuer } from "../src/api/scanner-pairing.js";
import { ApiError } from "../src/api/errors.js";
import { createFloorplanDeriver } from "../src/api/derive.js";
import {
  asciiDxf,
  jpegSignature,
  pdfSignature,
  pngSignature,
  runFixtureJob,
} from "./fixture-worker.js";

const normalize = {
  layerMap: { WALL: "wall" },
  units: "mm",
  options: { wallMode: "centerline" },
};
const id = randomUUID();
const namespace = "sd-test-" + id;
const base = API_BASE_PATH + "/projects";
let repository: ScanRepository;
let config: ReturnType<typeof readConfig>;
let connection: ReturnType<typeof createConnection>;
let redis: Redis;
let workerRedis: Redis;
let events: Awaited<ReturnType<typeof createRedisEvents>>;
let queues: ReturnType<typeof createJobQueues>;
let dispatcher: ReturnType<typeof createDispatcher>;
let storage: ReturnType<typeof createS3Storage>;
let app: ReturnType<typeof createApp>;
let workers: Worker<JobPayload>[] = [];
const capturedWorkerErrors: Error[] = [];
const failOnce = new Set<string>();
let deferDispatch = false;

function stubRooms(level: Level): Room[] {
  const previous = fixtureDocuments
    .get(level.id)
    ?.levels.find((candidate) => candidate.id === level.id);
  return previous?.rooms ?? [];
}
const fixtureDocuments = new Map<string, FloorplanDocument>();

beforeAll(async () => {
  config = {
    ...readConfig(),
    REDIS_QUEUE_PREFIX: namespace,
    S3_OBJECT_PREFIX: namespace,
  };
  connection = await createConnection(config.MONGODB_URI, {
    dbName: "sd_test_" + id.replaceAll("-", ""),
    serverSelectionTimeoutMS: 5000,
  }).asPromise();
  const db = await createMongoDatabase(connection);
  redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
  workerRedis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  expect(await redis.ping()).toBe("PONG");
  events = await createRedisEvents(redis, namespace);
  queues = createJobQueues(redis, namespace);
  repository = new ScanRepository(db, events);
  dispatcher = createDispatcher(repository, queues);
  storage = createS3Storage(config);
  await storage.initializeBucket();

  workers = (
    ["dxf-inspect", "pdf-rasterize", "dxf-normalize", "validate"] as const
  ).map((kind) => {
    const { name, prefix } = getJobQueue(kind, namespace);
    const worker = new Worker<JobPayload>(
      name,
      async (job) => {
        const generation = Number(job.id?.split("-").at(-1));
        await runFixtureJob(
          repository,
          job.data,
          generation,
          failOnce.delete(job.data.sourceId),
        );
      },
      { connection: workerRedis, prefix },
    );
    worker.on("failed", (_job, error) => capturedWorkerErrors.push(error));
    worker.on("error", (error) => capturedWorkerErrors.push(error));
    return worker;
  });
  await Promise.all(workers.map((worker) => worker.waitUntilReady()));
  app = createApp({
    repository,
    events,
    storage,
    dispatch: (record) =>
      deferDispatch ? Promise.resolve() : dispatcher.dispatch(record),
    origins: config.CORS_ORIGIN,
    objectPrefix: namespace,
    maxUploadBytes: 100_000,
    presignTtl: 120,
    uploadRateLimit: 200,
    deriveFloorplan: createFloorplanDeriver(stubRooms, () => []),
    log: () => {},
  });
});

afterAll(async () => {
  await Promise.all(workers.map((worker) => worker.close()));
  await queues?.close();
  events?.close();
  storage?.close();
  workerRedis?.disconnect();
  redis?.disconnect();
  await connection?.close();
  expect(capturedWorkerErrors).toEqual([]);
});

async function createProject(name = "Apartment test") {
  const response = await request(app)
    .post(base)
    .send({ name, propertyType: "apartment" })
    .expect(201);
  return apiRoutes.createProject.responses[201].parse(response.body);
}

async function reserve(
  projectId: string,
  bytes: Buffer,
  mimeType = "application/dxf",
  fileName = "layout.dxf",
) {
  const response = await request(app)
    .post(base + "/" + projectId + "/sources/presign")
    .send({ fileName, mimeType, sizeBytes: bytes.length })
    .expect(201);
  return apiRoutes.presignSource.responses[201].parse(response.body);
}

async function put(
  reservation: Awaited<ReturnType<typeof reserve>>,
  bytes: Buffer,
) {
  const response = await fetch(reservation.uploadUrl, {
    method: "PUT",
    headers: reservation.headers,
    body: new Uint8Array(bytes),
  });
  expect(response.status, await response.text()).toBe(200);
}

async function waitForJob(projectId: string, jobId: string) {
  for (let iteration = 0; iteration < 120; iteration++) {
    const response = await request(app)
      .get(base + "/" + projectId + "/jobs/" + jobId)
      .expect(200);
    const job = jobSchema.parse(response.body);
    if (job.status === "done" || job.status === "failed") return job;
    await delay(75);
  }
  throw new Error("Timed out waiting for the fixture worker.");
}

async function expectDone(projectId: string, jobId: string) {
  const job = await waitForJob(projectId, jobId);
  expect(
    job.status,
    job.status === "failed" ? job.error.message : undefined,
  ).toBe("done");
  if (job.status !== "done") throw new Error("Expected a completed job.");
  return job;
}

describe("Express API with MongoDB, BullMQ and RustFS", () => {
  it("starts drawing in the existing draft and deduplicates retries", async () => {
    const project = await createProject("Draft drawing");
    const path = base + "/" + project.id + "/draw/start";
    const [first, second] = await Promise.all([
      request(app).post(path).send({ starter: "rectangle" }).expect(200),
      request(app).post(path).send({ starter: "rectangle" }).expect(200),
    ]);
    const drawn = apiRoutes.startDrawing.responses[200].parse(first.body);
    expect(drawn.id).toBe(project.id);
    expect(drawn.source).toBe("draw");
    expect(drawn.currentFloorplanVersionId).toBe(
      second.body.currentFloorplanVersionId,
    );
    const versions = await request(app)
      .get(base + "/" + project.id + "/floorplan/versions")
      .expect(200);
    expect(versions.body.items).toHaveLength(1);
    await request(app).post(path).send({ starter: "one-bedroom" }).expect(409);
  });

  it("issues scanner pairing only through a verified ownership callback", async () => {
    const project = await createProject("Scanner pairing");
    const path = base + "/" + project.id + "/scanner-pairing";
    await request(app).post(path).send({ channel: "qr" }).expect(503);
    const issuer = await createScannerPairingIssuer(
      connection,
      "https://scanner.example.invalid",
      async (req, id) => {
        if (!req.get("X-Test-Account"))
          throw new ApiError(401, "AUTH_REQUIRED", "Sign in.");
        if (req.get("X-Test-Account") !== "owner" || id !== project.id)
          throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found.");
        return "account-owner";
      },
    );
    const authenticatedApp = createApp({
      repository,
      events,
      storage,
      scannerPairing: issuer,
      dispatch: dispatcher.dispatch,
      origins: config.CORS_ORIGIN,
      objectPrefix: namespace,
      maxUploadBytes: 100_000,
      presignTtl: 120,
      uploadRateLimit: 200,
      deriveFloorplan: createFloorplanDeriver(stubRooms, () => []),
      log: () => {},
    });
    await request(authenticatedApp)
      .post(path)
      .send({ channel: "qr" })
      .expect(401);
    await request(authenticatedApp)
      .post(path)
      .set("X-Test-Account", "other")
      .send({ channel: "qr" })
      .expect(404);
    const response = await request(authenticatedApp)
      .post(path)
      .set("X-Test-Account", "owner")
      .send({ channel: "qr" })
      .expect(201);
    const pairing = apiRoutes.createScannerPairing.responses[201].parse(
      response.body,
    );
    const stored = await connection
      .db!.collection("sd_scanner_pairings")
      .findOne({ projectId: project.id });
    expect(stored?.codeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(pairing.code);
    expect(stored?.accountId).toBe("account-owner");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(pairing.handoffUrl).toBe(
      "https://scanner.example.invalid/pair#code=" + pairing.code,
    );
    await request(authenticatedApp)
      .post(path)
      .set("X-Test-Account", "owner")
      .send({ channel: "qr" })
      .expect(429);
    expect(
      (await repository.getProject({ projectId: project.id }))?.status,
    ).toBe("draft");
  });

  it("serves scoped routes, validates input and rejects disallowed browser origins", async () => {
    const first = await createProject();
    const second = await createProject("Other project");
    await request(app)
      .post(base)
      .send({ name: "   ", propertyType: "office" })
      .expect(400);
    await request(app)
      .get(base + "?page=1&pageSize=1")
      .expect(200)
      .expect((res) => {
        const list = apiRoutes.listProjects.responses[200].parse(res.body);
        expect(list.items).toHaveLength(1);
        expect(list.total).toBeGreaterThanOrEqual(2);
      });
    await request(app)
      .get(base + "?page=one")
      .expect(400);
    await request(app)
      .get(base)
      .set("Origin", "https://unrelated.invalid")
      .expect(403);
    await request(app).get(base).set("Host", "unrelated.invalid").expect(403);
    await request(app)
      .patch(base + "/" + first.id)
      .send({ status: "ready_for_design" })
      .expect(400);
    await request(app)
      .patch(base + "/" + first.id)
      .send({ propertyType: "villa" })
      .expect(200);
    const reservation = await reserve(first.id, asciiDxf);
    const foreign = base + "/" + second.id + "/sources/" + reservation.sourceId;
    await request(app).get(foreign).expect(404);
    await request(app)
      .get(foreign + "/layer-preview")
      .expect(404);
    for (const suffix of ["/complete", "/normalize", "/scale", "/page"])
      await request(app)
        .post(foreign + suffix)
        .send({})
        .expect(404);
    const source = base + "/" + first.id + "/sources/" + reservation.sourceId;
    await request(app)
      .post(source + "/complete")
      .expect(404);
    await put(reservation, asciiDxf);
    const completed = await request(app)
      .post(source + "/complete")
      .expect(202);
    await expectDone(first.id, completed.body.jobId);
    const foreignJob = base + "/" + second.id + "/jobs/" + completed.body.jobId;
    await request(app).get(foreignJob).expect(404);
    await request(app)
      .post(foreignJob + "/retry")
      .send({ failedAttempt: 1 })
      .expect(404);
  });

  it("enforces upload limits, cleans rejections, and supports real RustFS browser CORS", async () => {
    const project = await createProject();
    const prefix = base + "/" + project.id + "/sources/";
    await request(app)
      .post(prefix + "presign")
      .send({
        fileName: "layout.dxf",
        mimeType: "application/dxf",
        sizeBytes: 100_001,
      })
      .expect(413)
      .expect((res) => expect(res.body.error.code).toBe("FILE_TOO_LARGE"));
    await request(app)
      .post(prefix + "presign")
      .send({
        fileName: "plan.exe",
        mimeType: "application/octet-stream",
        sizeBytes: 1,
      })
      .expect(415);
    const binary = Buffer.from("AutoCAD Binary DXF\r\n\u001a\0");
    const rejected = await reserve(project.id, binary);
    const headers = new Headers({
      Origin: config.CORS_ORIGIN[0]!,
      "Access-Control-Request-Method": "PUT",
      "Access-Control-Request-Headers": "content-type",
    });
    const preflight = await fetch(rejected.uploadUrl, {
      method: "OPTIONS",
      headers,
    });
    expect(preflight.ok).toBe(true);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(
      config.CORS_ORIGIN[0],
    );
    await put(rejected, binary);
    await request(app)
      .post(prefix + rejected.sourceId + "/complete")
      .expect(415)
      .expect((res) =>
        expect(res.body.error.code).toBe("DXF_BINARY_NOT_SUPPORTED"),
      );
    await request(app)
      .post(prefix + rejected.sourceId + "/complete")
      .expect(404);

    const wrongLength = await reserve(
      project.id,
      pngSignature,
      "image/png",
      "layout.png",
    );
    await put(wrongLength, Buffer.concat([pngSignature, Buffer.of(0)]));
    await request(app)
      .post(prefix + wrongLength.sourceId + "/complete")
      .expect(422)
      .expect((res) =>
        expect(res.body.error.code).toBe("UPLOAD_SIZE_MISMATCH"),
      );
    const wrongContent = await reserve(
      project.id,
      jpegSignature,
      "image/png",
      "layout.png",
    );
    await put(wrongContent, jpegSignature);
    await request(app)
      .post(prefix + wrongContent.sourceId + "/complete")
      .expect(415);

    const key = namespace + "/smoke/" + randomUUID();
    await storage.writeDerivedObject({
      key,
      contentType: "image/jpeg",
      bytes: jpegSignature,
    });
    expect(
      Buffer.from(
        await new Response(await storage.readObject(key)).arrayBuffer(),
      ),
    ).toEqual(jpegSignature);
    await storage.deleteStagedObject(key);
    await expect(storage.readObject(key)).rejects.toMatchObject({
      $metadata: { httpStatusCode: 404 },
    });
  });

  it("shares an upload rate limit between presign and completion", async () => {
    const project = await createProject();
    const limited = createApp({
      repository,
      events,
      storage,
      dispatch: dispatcher.dispatch,
      origins: config.CORS_ORIGIN,
      objectPrefix: namespace,
      maxUploadBytes: 100_000,
      presignTtl: 120,
      uploadRateLimit: 1,
      deriveFloorplan: createFloorplanDeriver(stubRooms, () => []),
      log: () => {},
    });
    const endpoint = base + "/" + project.id + "/sources/";
    const reservation = await request(limited)
      .post(endpoint + "presign")
      .send({
        fileName: "layout.dxf",
        mimeType: "application/dxf",
        sizeBytes: asciiDxf.length,
      })
      .expect(201);
    await request(limited)
      .post(endpoint + reservation.body.sourceId + "/complete")
      .expect(429)
      .expect("Retry-After", /^(?:[1-9]|[1-5]\d|60)$/)
      .expect((res) => expect(res.body.error.code).toBe("RATE_LIMITED"));
  });

  it("keeps verified bytes immutable and recovers a committed job after missed Redis dispatch", async () => {
    const project = await createProject();
    const reservation = await reserve(project.id, asciiDxf);
    await put(reservation, asciiDxf);
    const source = base + "/" + project.id + "/sources/" + reservation.sourceId;
    deferDispatch = true;
    try {
      const responses = await Promise.all([
        request(app)
          .post(source + "/complete")
          .expect(202),
        request(app)
          .post(source + "/complete")
          .expect(202),
      ]);
      const { jobId } = responses[0]!.body;
      expect(responses[1]!.body.jobId).toBe(jobId);
      expect(
        (await repository.getJob({ projectId: project.id, jobId }))?.job.status,
      ).toBe("queued");
      await dispatcher.reconcile();
      await expectDone(project.id, jobId);
      await put(reservation, Buffer.alloc(asciiDxf.length, 120));
      const repeated = await request(app)
        .post(source + "/complete")
        .expect(202);
      expect(repeated.body.jobId).toBe(jobId);
      const result = apiRoutes.getSource.responses[200].parse(
        (await request(app).get(source).expect(200)).body,
      );
      const download = await fetch(result.download!.url);
      expect(download.status).toBe(200);
      expect(Buffer.from(await download.arrayBuffer())).toEqual(asciiDxf);
      const stored = await repository.getSource({
        projectId: project.id,
        sourceId: reservation.sourceId,
      });
      expect(stored?.verified?.sha256).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      deferDispatch = false;
    }
  });

  it("runs DXF fixture workflow with retries, SSE, validation guards and 409 version conflicts", async () => {
    const project = await createProject();
    const endpoint = base + "/" + project.id;
    const reservation = await reserve(project.id, asciiDxf);
    await put(reservation, asciiDxf);
    const source = endpoint + "/sources/" + reservation.sourceId;
    failOnce.add(reservation.sourceId);
    const first = await request(app)
      .post(source + "/complete")
      .expect(202);
    const failed = await waitForJob(project.id, first.body.jobId);
    expect(failed).toMatchObject({
      status: "failed",
      retryable: true,
      attempts: 1,
      error: { code: "JOB_TIMEOUT" },
    });
    expect(
      projectDetailsSchema.parse((await request(app).get(endpoint)).body)
        .status,
    ).toBe("source_uploaded");

    const retry = endpoint + "/jobs/" + first.body.jobId + "/retry";
    await request(app).post(retry).send({ failedAttempt: 2 }).expect(409);
    failOnce.add(reservation.sourceId);
    await request(app)
      .post(retry)
      .send({ failedAttempt: 1 })
      .expect(202)
      .expect(first.body);
    expect(await waitForJob(project.id, first.body.jobId)).toMatchObject({
      status: "failed",
      attempts: 2,
    });

    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Test server unavailable.");
    const client = new AbortController();
    try {
      const sse = await fetch(
        "http://127.0.0.1:" + address.port + endpoint + "/events",
        { signal: client.signal },
      );
      expect(sse.headers.get("content-type")).toMatch(/^text\/event-stream/);
      const reader = sse.body!.pipeThrough(new TextDecoderStream()).getReader();
      await request(app)
        .post(retry)
        .send({ failedAttempt: 2 })
        .expect(202)
        .expect(first.body);
      const done = await expectDone(project.id, first.body.jobId);
      expect(done.attempts).toBe(3);
      await request(app)
        .post(retry)
        .send({ failedAttempt: 1 })
        .expect(202)
        .expect(first.body);
      let output = "";
      const timeout = setTimeout(() => client.abort(), 4000);
      try {
        while (!output.includes("event: job.done")) {
          const chunk = await reader.read();
          if (chunk.done) break;
          output += chunk.value;
        }
      } finally {
        clearTimeout(timeout);
        await reader.cancel();
      }
      expect(output).toContain("event: job.progress");
      expect(output).toContain("event: status.changed");
      expect(output).toContain("event: job.done");
    } finally {
      client.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }

    await request(app)
      .get(source + "/layer-preview")
      .expect(200);
    await request(app)
      .post(source + "/normalize")
      .send({ ...normalize, layerMap: { OTHER: "wall" } })
      .expect(400);
    const normalized = await request(app)
      .post(source + "/normalize")
      .send(normalize)
      .expect(202);
    await expectDone(project.id, normalized.body.jobId);
    const original = floorplanVersionSchema.parse(
      (
        await request(app)
          .get(endpoint + "/floorplan")
          .expect(200)
      ).body,
    );
    const pathTransitions = endpoint + "/transitions";
    const pathVersions = endpoint + "/floorplan/versions";
    const pathValidate = endpoint + "/floorplan/validate";
    await request(app)
      .post(pathTransitions)
      .send({ to: "model_review" })
      .expect(409)
      .expect((res) => expect(res.body.error.code).toBe("VALIDATION_REQUIRED"));
    await request(app)
      .post(pathTransitions)
      .send({ to: "ready_for_design" })
      .expect(409);
    await request(app)
      .post(pathValidate)
      .send({ baseVersion: original.version, stage: "final" })
      .expect(409);
    const firstReview = await request(app)
      .post(pathValidate)
      .send({ baseVersion: original.version, stage: "review" })
      .expect(202);
    await expectDone(project.id, firstReview.body.jobId);
    await request(app)
      .post(pathTransitions)
      .send({ to: "model_review" })
      .expect(409)
      .expect((res) => expect(res.body.error.code).toBe("VALIDATION_FAILED"));

    const edited = structuredClone(original.document);
    const level = edited.levels[0]!;
    fixtureDocuments.set(level.id, original.document);
    level.ceilingHeightMm = 2700;
    await request(app)
      .post(pathVersions)
      .send({ baseVersion: original.version, document: {} })
      .expect(422);
    const invalid = structuredClone(edited);
    invalid.levels[0]!.walls[0]!.startNodeId = "missing";
    await request(app)
      .post(pathVersions)
      .send({ baseVersion: original.version, document: invalid })
      .expect(422)
      .expect((res) =>
        expect(res.body.error.code).toBe("INVALID_FLOORPLAN_INTEGRITY"),
      );
    level.rooms[0]!.areaSqMm = 1;
    const edits = await Promise.all([
      request(app)
        .post(pathVersions)
        .send({ baseVersion: original.version, document: edited }),
      request(app)
        .post(pathVersions)
        .send({ baseVersion: original.version, document: edited }),
    ]);
    expect(edits.map((response) => response.status).sort()).toEqual([201, 409]);
    const version = floorplanVersionSchema.parse(
      edits.find((response) => response.status === 201)!.body,
    );
    expect(
      edits.find((response) => response.status === 409)?.body.error,
    ).toMatchObject({
      code: "VERSION_CONFLICT",
      details: { currentVersion: version.version },
    });
    expect(version.document.levels[0]!.rooms[0]!.areaSqMm).toBe(
      original.document.levels[0]!.rooms[0]!.areaSqMm,
    );
    await request(app)
      .post(pathValidate)
      .send({ baseVersion: original.version, stage: "review" })
      .expect(409);
    await request(app)
      .post(pathTransitions)
      .send({ to: "model_review" })
      .expect(409);

    const review = await request(app)
      .post(pathValidate)
      .send({ baseVersion: version.version, stage: "review" })
      .expect(202);
    await expectDone(project.id, review.body.jobId);
    await request(app)
      .post(pathValidate)
      .send({ baseVersion: version.version, stage: "review" })
      .expect(200)
      .expect((res) => expect(res.body.floorplanVersionId).toBe(version.id));
    await request(app)
      .post(pathTransitions)
      .send({ to: "model_review" })
      .expect(200);
    const finalFailed = await request(app)
      .post(pathValidate)
      .send({ baseVersion: version.version, stage: "final" })
      .expect(202);
    await expectDone(project.id, finalFailed.body.jobId);
    expect(
      projectDetailsSchema.parse((await request(app).get(endpoint)).body)
        .status,
    ).toBe("validation_failed");
    await request(app)
      .post(pathTransitions)
      .send({ to: "ready_for_design" })
      .expect(409);

    for (const room of level.rooms) room.type = "living";
    for (const element of level.structural) element.status = "confirmed";
    const resolved = await request(app)
      .post(pathVersions)
      .send({ baseVersion: version.version, document: edited })
      .expect(201);
    expect(
      projectDetailsSchema.parse((await request(app).get(endpoint)).body)
        .status,
    ).toBe("model_review");
    await request(app)
      .post(pathTransitions)
      .send({ to: "ready_for_design" })
      .expect(409);
    const finalPass = await request(app)
      .post(pathValidate)
      .send({ baseVersion: resolved.body.version, stage: "final" })
      .expect(202);
    await expectDone(project.id, finalPass.body.jobId);
    await request(app)
      .post(pathTransitions)
      .send({ to: "ready_for_design" })
      .expect(200);
    await request(app)
      .post(endpoint + "/sources/reset")
      .expect(409);
    await request(app).patch(endpoint).send({ name: "New name" }).expect(409);

    await request(app)
      .post(pathVersions)
      .send({ baseVersion: resolved.body.version, document: edited })
      .expect(201);
    expect(
      projectDetailsSchema.parse((await request(app).get(endpoint)).body)
        .status,
    ).toBe("model_review");
    expect(
      floorplanVersionSchema.parse(
        (await request(app).get(endpoint + "/floorplan")).body,
      ).validation,
    ).toBeUndefined();
    const history = apiRoutes.listFloorplanVersions.responses[200].parse(
      (await request(app).get(pathVersions)).body,
    );
    expect(history.items.map((item) => item.version)).toEqual([4, 3, 2, 1]);
  });

  it("traces an uploaded PNG and reaches design readiness from a calibrated version", async () => {
    const project = await createProject();
    const endpoint = base + "/" + project.id;
    const reservation = await reserve(
      project.id,
      pngSignature,
      "image/png",
      "floorplan.png",
    );
    const source = endpoint + "/sources/" + reservation.sourceId;
    await put(reservation, pngSignature);
    const inspected = await request(app)
      .post(source + "/complete")
      .expect(202);
    await expectDone(project.id, inspected.body.jobId);
    const calibration = {
      pointA: { x: 25, y: 25 },
      pointB: { x: 125, y: 25 },
      realDistanceMm: 1000,
    };
    const response = await request(app)
      .post(source + "/scale")
      .send(calibration)
      .expect(201);
    const calibrated = floorplanVersionSchema.parse(response.body);
    const document = structuredClone(calibrated.document);
    const level = document.levels[0]!;
    const example = structuredClone(
      floorplanFixtures["simple-1bhk"].levels[0]!,
    );
    level.nodes = example.nodes;
    level.walls = example.walls.map((wall) => ({
      ...wall,
      source: { kind: "trace" },
    }));
    level.ceilingHeightMm = 2700;
    const expected = structuredClone(document);
    expected.levels[0]!.rooms = example.rooms;
    fixtureDocuments.set(level.id, expected);
    const traced = floorplanVersionSchema.parse(
      (
        await request(app)
          .post(endpoint + "/floorplan/versions")
          .send({ baseVersion: calibrated.version, document })
          .expect(201)
      ).body,
    );
    expect(traced.document.levels[0]!.rooms).toHaveLength(example.rooms.length);
    const review = await request(app)
      .post(endpoint + "/floorplan/validate")
      .send({ baseVersion: traced.version, stage: "review" })
      .expect(202);
    await expectDone(project.id, review.body.jobId);
    await request(app)
      .post(endpoint + "/transitions")
      .send({ to: "model_review" })
      .expect(200);
    const labeled = structuredClone(traced.document);
    for (const room of labeled.levels[0]!.rooms) room.type = "living";
    const edited = floorplanVersionSchema.parse(
      (
        await request(app)
          .post(endpoint + "/floorplan/versions")
          .send({ baseVersion: traced.version, document: labeled })
          .expect(201)
      ).body,
    );
    const final = await request(app)
      .post(endpoint + "/floorplan/validate")
      .send({ baseVersion: edited.version, stage: "final" })
      .expect(202);
    await expectDone(project.id, final.body.jobId);
    await request(app)
      .post(endpoint + "/transitions")
      .send({ to: "ready_for_design" })
      .expect(200);
  });

  it("changes a PDF page, calibrates a raster atomically, and ignores a late job after reset", async () => {
    const project = await createProject();
    const endpoint = base + "/" + project.id;
    const reservation = await reserve(
      project.id,
      pdfSignature,
      "application/pdf",
      "layout.pdf",
    );
    const source = endpoint + "/sources/" + reservation.sourceId;
    await put(reservation, pdfSignature);
    const initial = await request(app)
      .post(source + "/complete")
      .expect(202);
    await expectDone(project.id, initial.body.jobId);
    await request(app)
      .post(source + "/page")
      .send({ page: 3 })
      .expect(400)
      .expect((res) =>
        expect(res.body.error.code).toBe("PDF_PAGE_OUT_OF_RANGE"),
      );
    const page = await request(app)
      .post(source + "/page")
      .send({ page: 2 })
      .expect(202);
    await expectDone(project.id, page.body.jobId);

    const calibration = {
      pointA: { x: 0, y: 0 },
      pointB: { x: 50, y: 0 },
      realDistanceMm: 500,
    };
    await request(app)
      .post(source + "/scale")
      .send({ ...calibration, pointB: { x: 1000, y: 0 } })
      .expect(400);
    const calibrated = floorplanVersionSchema.parse(
      (
        await request(app)
          .post(source + "/scale")
          .send(calibration)
          .expect(201)
      ).body,
    );
    expect(calibrated.document.levels[0]).toMatchObject({
      nodes: [],
      walls: [],
      rooms: [],
      underlay: { scale: 10, rotationDeg: 0, origin: { x: 0, y: 0 } },
    });
    await request(app)
      .post(source + "/scale")
      .send(calibration)
      .expect(409);

    deferDispatch = true;
    try {
      const pending = await request(app)
        .post(endpoint + "/floorplan/validate")
        .send({ baseVersion: calibrated.version, stage: "review" })
        .expect(202);
      const job = await repository.getJob({
        projectId: project.id,
        jobId: pending.body.jobId,
      });
      const attempt = await repository.claimJob(job!.payload);
      expect(attempt).not.toBeNull();
      await request(app)
        .post(endpoint + "/sources/reset")
        .expect(200);
      const publication = await repository.publishJob(attempt!, {
        kind: "validate",
        validation: {
          floorplanVersionId: calibrated.id,
          version: calibrated.version,
          stage: "review",
          createdAt: new Date().toISOString(),
          report: { passed: true, issues: [] },
        },
      });
      expect(publication.outcome).toBe("stale");
      expect(
        await repository.getJob({
          projectId: project.id,
          jobId: pending.body.jobId,
        }),
      ).toMatchObject({
        job: { status: "failed", error: { code: "STALE_JOB" } },
      });
      await request(app)
        .get(endpoint + "/floorplan")
        .expect(404);
      await request(app)
        .get(endpoint + "/floorplan/versions")
        .expect(200)
        .expect((res) => expect(res.body.items[0].id).toBe(calibrated.id));
      expect(
        projectDetailsSchema.parse((await request(app).get(endpoint)).body)
          .status,
      ).toBe("draft");
    } finally {
      deferDispatch = false;
    }
  });
});
