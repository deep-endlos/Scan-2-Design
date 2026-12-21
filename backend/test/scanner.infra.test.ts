// Local accounts and the whole scanner lifecycle against MongoDB, Redis, BullMQ
// and RustFS. Needs the same environment as the other infrastructure tests.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  detectRooms,
  suggestStructural,
  validateFloorplan,
} from "@scan-design/shared/geometry";
import { API_BASE_PATH, scanStatusSchema } from "@scan-design/shared";
import { createConnection } from "mongoose";
import { Redis } from "ioredis";
import request from "supertest";
import { createApp } from "../src/api/app.js";
import { loadFloorplanDeriver } from "../src/api/derive.js";
import { ApiError } from "../src/api/errors.js";
import { createLocalAuth } from "../src/api/local-auth.js";
import {
  createPairingRedeemer,
  createScannerPairingIssuer,
} from "../src/api/scanner-pairing.js";
import { catalogue } from "../src/catalogue.js";
import { readConfig } from "../src/config.js";
import { createDispatcher, createJobQueues } from "../src/queues/dispatch.js";
import { createRedisEvents } from "../src/queues/events.js";
import { createMongoDatabase } from "../src/repositories/database.js";
import { ScanRepository } from "../src/repositories/scan-repository.js";
import type { RoomPlanIngest } from "../src/scan/dto.js";
import { createScanProcessor } from "../src/scan/processor.js";
import { createScanService } from "../src/scan/service.js";
import { reclaimStorage } from "../src/storage/reclaim.js";
import { createS3Storage } from "../src/storage/s3.js";
import { startSourceWorker } from "../src/worker/index.js";
import { startValidationWorker } from "../src/worker/validate.js";
import { capturedRoom } from "./captured-room.fixture.js";

const run = randomUUID();
const namespace = "sd-test-" + run;
const origin = "http://localhost:5173";
const projects = API_BASE_PATH + "/projects";
const codes = new Map<string, string>();
let deferDispatch = false;

let connection: ReturnType<typeof createConnection>;
let redis: Redis;
let workerRedis: Redis;
let events: Awaited<ReturnType<typeof createRedisEvents>>;
let queues: ReturnType<typeof createJobQueues>;
let dispatcher: ReturnType<typeof createDispatcher>;
let storage: ReturnType<typeof createS3Storage>;
let repository: ScanRepository;
let database: Awaited<ReturnType<typeof createMongoDatabase>>;
let app: ReturnType<typeof createApp>;
let workers: { close(): Promise<unknown> }[] = [];

beforeAll(async () => {
  const config = {
    ...readConfig(),
    REDIS_QUEUE_PREFIX: namespace,
    S3_OBJECT_PREFIX: namespace,
  };
  connection = await createConnection(config.MONGODB_URI, {
    dbName: "sd_test_" + run.replaceAll("-", ""),
    serverSelectionTimeoutMS: 5000,
  }).asPromise();
  database = await createMongoDatabase(connection);
  redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
  workerRedis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  events = await createRedisEvents(redis, namespace);
  queues = createJobQueues(redis, namespace);
  repository = new ScanRepository(database, events);
  dispatcher = createDispatcher(repository, queues);
  storage = createS3Storage(config);
  await storage.initializeBucket();

  const catalog = catalogue(connection);
  await catalog.designs.createIndex(
    { projectId: 1, versionId: 1, revision: -1 },
    { unique: true },
  );
  const scans = createScanService({
    repository,
    storage,
    prefix: namespace,
    presignTtl: 120,
    designRevision: async (projectId, versionId) =>
      (
        await catalog.designs.findOne(
          { projectId, versionId },
          { sort: { revision: -1 } },
        )
      )?.revision ?? 0,
    dispatch: (scan) =>
      deferDispatch ? Promise.resolve() : dispatcher.dispatchScan(scan),
  });

  const worker = {
    connection: workerRedis,
    queuePrefix: namespace,
  };
  workers = [
    startSourceWorker({
      ...worker,
      processScan: createScanProcessor({
        repository,
        storage,
        prefix: namespace,
        publish: scans.autoPublish,
      }),
      dependencies: {
        repository,
        storage,
        detectRooms,
        suggestStructural,
        shutdown: new AbortController().signal,
        limits: {
          maxUploadBytes: config.MAX_UPLOAD_BYTES,
          maxDxfEntities: config.MAX_DXF_ENTITIES,
          maxPdfPages: config.MAX_PDF_PAGES,
        },
        log: () => {},
      },
    }),
    startValidationWorker({
      ...worker,
      dependencies: { repository, validateFloorplan },
    }),
  ];

  const owns = async (accountId: string, projectId: string) =>
    !!(await repository.getProject({ projectId, ownerAccountId: accountId }));
  const auth = await createLocalAuth(connection, {
    redeemPairing: createPairingRedeemer(connection, owns),
    jwtSecret: "infrastructure-test-secret-0123456789",
    accessMinutes: 15,
    refreshDays: 1,
    cookieSecure: false,
    cookieSameSite: "lax",
    deliverCode: async ({ email }, code) => {
      codes.set(email!, code);
    },
  });
  app = createApp({
    repository,
    events,
    storage,
    authenticateAccount: auth.authenticateAccount,
    authRouter: auth.router,
    scannerPairing: await createScannerPairingIssuer(
      connection,
      "https://scanner.example.invalid",
      async (req, projectId) => {
        const accountId = req.res!.locals.accountId as string;
        if (!(await owns(accountId, projectId)))
          throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found.");
        return accountId;
      },
    ),
    scanner: { scans },
    catalogue: { db: catalog, read: storage.readObject },
    dispatch: dispatcher.dispatch,
    origins: [origin],
    objectPrefix: namespace,
    maxUploadBytes: 1_000_000,
    presignTtl: 120,
    uploadRateLimit: 200,
    deriveFloorplan: loadFloorplanDeriver(),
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
  await connection?.dropDatabase();
  await connection?.close();
});

async function webAccount(email: string) {
  const agent = request.agent(app);
  const post = (path: string, body: object) =>
    agent.post(path).set("Origin", origin).send(body);
  await post("/api/user/send-otp", { email }).expect(202);
  await post("/api/user/verify-otp", { email, otp: codes.get(email) }).expect(
    200,
  );
  const me = await agent.get("/api/auth/me").expect(200);
  expect(me.body.user.s2dVerified).toBe(false);
  await agent.get(projects).set("Origin", origin).expect(403);
  await post("/api/auth/s2d/send-code", {}).expect(202);
  await post("/api/auth/s2d/verify-code", { code: codes.get(email) }).expect(
    200,
  );
  return { agent, post };
}

async function scannerSession(email: string) {
  await request(app)
    .post("/api/user/send-otp")
    .send({ email, client: "scanner" })
    .expect(202);
  const response = await request(app)
    .post("/api/user/verify-otp")
    .send({ email, otp: codes.get(email), client: "scanner" })
    .expect(200);
  return response.body as { accessToken: string; refreshToken: string };
}

const bearer = (token: string) => ({ Authorization: "Bearer " + token });

async function put(
  url: string,
  headers: Record<string, string>,
  bytes: Buffer,
) {
  const response = await fetch(url, {
    method: "PUT",
    headers,
    body: new Uint8Array(bytes),
  });
  expect(response.status, await response.text()).toBe(200);
}

/** Intent, native upload and the matching DTO for a fresh scan. */
async function capture(
  grant: string,
  projectId: string,
  change: (data: RoomPlanIngest) => void = () => {},
) {
  const scanId = randomUUID();
  const root = projects + "/" + projectId;
  const scan = root + "/scans/" + scanId;
  const readiness = await request(app)
    .get(root + "/scan-readiness")
    .set(bearer(grant))
    .expect(200);
  const intent = {
    expectedRevision: readiness.body.expectedRevision,
    confirmReplacement: readiness.body.replacementRequired,
  };
  await request(app)
    .post(scan + "/intent")
    .set(bearer(grant))
    .send(intent)
    .expect(200);
  const data = JSON.parse(
    readFileSync(
      new URL("../../roomplan-ingest.example.json", import.meta.url),
      "utf8",
    ),
  ) as RoomPlanIngest;
  const native = Buffer.from(
    JSON.stringify({
      identifier: data.structure.appleId.toUpperCase(),
      scanId,
    }),
  );
  const asset = {
    kind: "captured_structure_json",
    mediaType: "application/json",
    byteLength: native.length,
    sha256: createHash("sha256").update(native).digest("hex"),
  };
  const reserved = await request(app)
    .post(scan + "/assets/presign")
    .set(bearer(grant))
    .send(asset)
    .expect(201);
  await put(reserved.body.uploadUrl, reserved.body.headers, native);
  await request(app)
    .post(scan + "/assets/" + reserved.body.assetId + "/complete")
    .set(bearer(grant))
    .send({})
    .expect(200);
  Object.assign(data, {
    projectId,
    scanId,
    original: {
      assetId: reserved.body.assetId,
      byteLength: asset.byteLength,
      sha256: asset.sha256,
    },
  });
  change(data);
  const ingest = (body: unknown = data) =>
    request(app)
      .post(root + "/scans/ingest")
      .set(bearer(grant))
      .set("Idempotency-Key", scanId)
      .send(body as object);
  return { scanId, scan, data, ingest, intent };
}

async function settled(grant: string, scan: string) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const response = await request(app)
      .get(scan)
      .set(bearer(grant))
      .expect(200);
    const status = scanStatusSchema.parse(response.body);
    if (!["queued", "processing"].includes(status.status)) return status;
    await delay(100);
  }
  throw new Error("The scan job did not finish.");
}

it("keeps accounts in this database under NestLIKE's schemas", async () => {
  const email = "schema@example.invalid";
  await webAccount(email);
  const users = connection.db!.collection("users");
  expect(await users.findOne({ email })).toMatchObject({
    role: "user",
    status: "active",
    isEmailVerified: true,
    isPhoneVerified: false,
    s2dVerified: true,
    address: [],
    reviews: [],
    createdAt: expect.any(Date),
    updatedAt: expect.any(Date),
  });
  const indexes = await users.indexes();
  for (const name of ["email_1", "phone_1"])
    expect(indexes.find((index) => index.name === name)).toMatchObject({
      unique: true,
      sparse: true,
    });
  const login = (password: string) =>
    request(app)
      .post("/api/user/login")
      .send({ email, password, client: "scanner" });
  await login("correct horse").expect(401);
  await users.updateOne(
    { email },
    { $set: { password: await bcrypt.hash("correct horse", 4) } },
  );
  await login("wrong horse").expect(401);
  await login("correct horse").expect(200);
});

it("lets a code account set its first password for the app", async () => {
  const email = "password@example.invalid";
  const web = await webAccount(email);
  const set = (password: string) =>
    web.post("/api/user/set-password", { password });
  await set("short").expect(400);
  await set("a long enough one").expect(200);
  await set("another long one").expect(409);
  // The app's token cannot set passwords, and the web session stays valid.
  const login = await request(app)
    .post("/api/user/login")
    .send({ email, password: "a long enough one", client: "scanner" })
    .expect(200);
  expect(login.body.user.isPasswordSet).toBe(true);
  await request(app)
    .post("/api/user/set-password")
    .set(bearer(login.body.accessToken))
    .send({ password: "from the app, refused" })
    .expect(403);
  await web.agent.get("/api/auth/me").expect(200);
});

it("signs in, pairs, scans, publishes and fences later scans", async () => {
  const email = "owner@example.invalid";
  const web = await webAccount(email);
  const project = (
    await web
      .post(projects, { name: "House", propertyType: "villa" })
      .expect(201)
  ).body as { id: string };
  const root = projects + "/" + project.id;

  const invitation = await web
    .post(root + "/scanner-pairing", { channel: "qr" })
    .expect(201);
  const redeem = (token?: string, code: string = invitation.body.code) =>
    request(app)
      .post("/api/auth/pairing/redeem")
      .set(token ? bearer(token) : {})
      .send({ code });
  await webAccount("other@example.invalid");
  const other = await scannerSession("other@example.invalid");
  await redeem(other.accessToken)
    .expect(403)
    .expect((response) =>
      expect(response.body.error.code).toBe("PAIRING_ACCOUNT_MISMATCH"),
    );
  // A browser cannot redeem, and a bad token is not treated as signed out.
  await redeem().set("Origin", origin).expect(403);
  await redeem("not-a-token").expect(401);
  // None of those consumed the code, which now signs a signed-out app in.
  const paired = await redeem().expect(200);
  expect(paired.body).toMatchObject({
    projectId: project.id,
    user: { email },
    refreshToken: expect.any(String),
  });
  await redeem().expect(409);
  const grant = paired.body.accessToken as string;

  // An app already signed in to the account only gets the project.
  const phone = await scannerSession(email);
  const second = await web
    .post(root + "/scanner-pairing", { channel: "universal_link" })
    .expect(201);
  expect(
    (await redeem(phone.accessToken, second.body.code).expect(200)).body,
  ).toEqual({ projectId: project.id });

  // The session covers the whole account, like any other sign-in.
  await request(app).get(projects).set(bearer(grant)).expect(200);
  await request(app).get(root).set(bearer(grant)).expect(200);

  const first = await capture(grant, project.id);
  // Drawing is refused while the phone holds a live scan.
  await web.post(root + "/draw/start", { starter: "rectangle" }).expect(409);
  const accepted = await first.ingest().expect(202);
  expect((await first.ingest().expect(202)).body).toEqual(accepted.body);
  await first
    .ingest({ ...first.data, floorCount: 1, extensions: { edited: true } })
    .expect((response) => expect([409, 422]).toContain(response.status));

  const ready = await settled(grant, first.scan);
  expect(ready.status).toBe("candidate_ready");
  expect(ready.candidate).toMatchObject({ roomCount: 2, wallCount: 7 });
  const job = await request(app)
    .get(root + "/jobs/" + ready.jobId)
    .set(bearer(grant))
    .expect(200);
  expect(job.body).toMatchObject({ status: "done", kind: "roomplan-ingest" });
  // Nothing is active before publication.
  expect((await request(app).get(root).set(bearer(grant))).body).toMatchObject({
    status: "draft",
    source: "upload",
  });

  const publish = {
    candidateId: ready.candidate!.candidateId,
    expectedRevision: ready.expectedRevision,
    confirmAssumptions: true,
  };
  const published = await request(app)
    .post(first.scan + "/publish")
    .set(bearer(grant))
    .send(publish)
    .expect(200);
  expect(published.body.publication).toMatchObject({ version: 1 });
  expect(
    (
      await request(app)
        .post(first.scan + "/publish")
        .set(bearer(grant))
        .send(publish)
        .expect(200)
    ).body,
  ).toEqual(published.body);

  // The published plan continues through the ordinary web gates.
  const detail = await web.agent.get(root).expect(200);
  expect(detail.body).toMatchObject({
    source: "scan",
    status: "layout_review",
  });
  await web.post(root + "/transitions", { to: "model_review" }).expect(200);
  const validation = await web.post(root + "/floorplan/validate", {
    baseVersion: 1,
    stage: "final",
  });
  expect([200, 202]).toContain(validation.status);
  if (validation.status === 202)
    for (let attempt = 0; attempt < 100; attempt++) {
      const state = await web.agent.get(
        root + "/jobs/" + validation.body.jobId,
      );
      if (state.body.status === "done") break;
      expect(state.body.status).not.toBe("failed");
      await delay(100);
    }
  await web.post(root + "/transitions", { to: "ready_for_design" }).expect(200);

  // A design save moves the revision, so consent is requested again.
  const before = await web.agent.get(root + "/scan-readiness").expect(200);
  const plan = (await web.agent.get(root + "/floorplan").expect(200)).body;
  await web
    .post(root + "/design", {
      versionId: plan.id,
      baseRevision: 0,
      levelId: plan.document.levels[0].id,
      roomId: plan.document.levels[0].rooms[0].id,
      asset: null,
    })
    .expect(200);
  const after = await web.agent.get(root + "/scan-readiness").expect(200);
  expect(after.body).toMatchObject({
    existingDesign: true,
    replacementRequired: true,
  });
  expect(after.body.expectedRevision).not.toBe(before.body.expectedRevision);
  await request(app)
    .post(root + "/scans/" + randomUUID() + "/intent")
    .set(bearer(grant))
    .send({
      expectedRevision: after.body.expectedRevision,
      confirmReplacement: false,
    })
    .expect(409)
    .expect((response) =>
      expect(response.body.error.code).toBe(
        "REPLACEMENT_CONFIRMATION_REQUIRED",
      ),
    );

  // A web edit during capture ends the intent and keeps the current model.
  const stale = await capture(grant, project.id);
  await web
    .post(root + "/design", {
      versionId: plan.id,
      baseRevision: 1,
      levelId: plan.document.levels[0].id,
      roomId: plan.document.levels[0].rooms[0].id,
      asset: null,
    })
    .expect(200);
  await stale.ingest().expect(409);

  // Unusable geometry fails the job without touching the project.
  const broken = await capture(grant, project.id, (data) => {
    data.structure.walls[2]!.transform[3]![2] = -3.5;
  });
  await broken.ingest().expect(202);
  const failed = await settled(grant, broken.scan);
  expect(failed).toMatchObject({
    status: "failed",
    retryable: false,
    error: { code: "SCAN_GEOMETRY_INVALID" },
  });
  expect((await web.agent.get(root)).body).toMatchObject({
    status: "ready_for_design",
    currentFloorplanVersionId: plan.id,
  });

  // A deferred dispatch is recovered by reconciliation, then cancelled.
  deferDispatch = true;
  const waiting = await capture(grant, project.id);
  await waiting.ingest().expect(202);
  deferDispatch = false;
  await dispatcher.reconcile();
  expect((await settled(grant, waiting.scan)).status).toBe("candidate_ready");
  const cancel = () =>
    request(app)
      .post(waiting.scan + "/cancel")
      .set(bearer(grant))
      .send({});
  expect((await cancel().expect(200)).body.status).toBe("cancelled");
  await cancel().expect(200);
  await request(app)
    .post(first.scan + "/cancel")
    .set(bearer(grant))
    .send({})
    .expect(409);

  // The sweep keeps verified scan files and removes abandoned uploads.
  const stored: string[] = [];
  for await (const { key } of storage.listObjects(namespace + "/scans/"))
    stored.push(key);
  const orphan = namespace + "/scan-staging/" + project.id + "/abandoned";
  await storage.writeVerifiedObject(orphan, Buffer.from("x"), "text/plain");
  await reclaimStorage(database, storage, namespace, Date.now() + 90_000_000);
  const remaining = async (prefix: string) => {
    const keys: string[] = [];
    for await (const { key } of storage.listObjects(namespace + prefix))
      keys.push(key);
    return keys;
  };
  expect(await remaining("/scans/")).toEqual(stored);
  expect(await remaining("/scan-staging/")).toEqual([]);

  // Refresh tokens rotate; replaying one revokes the whole session.
  const refresh = (refreshToken: string) =>
    request(app)
      .post("/api/auth/refresh")
      .send({ client: "scanner", refreshToken });
  const rotated = await refresh(phone.refreshToken).expect(200);
  await request(app).get(projects).set(bearer(phone.accessToken)).expect(200);
  await refresh(phone.refreshToken).expect(401);
  await request(app)
    .get(projects)
    .set(bearer(rotated.body.accessToken))
    .expect(401);

  // Blocking the account ends the paired session as well.
  await connection
    .db!.collection("users")
    .updateOne({ email }, { $set: { status: "blocked" } });
  await request(app).get(root).set(bearer(grant)).expect(401);
}, 120_000);

it("publishes a phone scan without the phone, and lists what is left", async () => {
  const email = "phone@example.invalid";
  const web = await webAccount(email);
  const create = async (name: string) =>
    (await web.post(projects, { name, propertyType: "apartment" }).expect(201))
      .body as { id: string };
  const project = await create("Phone");
  await create("Untouched");
  const root = projects + "/" + project.id;
  const session = await scannerSession(email);
  const auth = bearer(session.accessToken);
  const post = (path: string, body: object) =>
    request(app).post(path).set(auth).send(body);
  const unscanned = async () =>
    (
      await request(app)
        .get(projects + "?layout=none&pageSize=1")
        .set(auth)
        .expect(200)
    ).body as { total: number };
  const latest = async () =>
    (await web.agent.get(root + "/scans/latest").expect(200)).body.scan;
  const send = async (content: unknown) => {
    const scanId = randomUUID();
    const scan = root + "/scans/" + scanId;
    const ready = await request(app)
      .get(root + "/scan-readiness")
      .set(auth)
      .expect(200);
    await post(scan + "/intent", {
      expectedRevision: ready.body.expectedRevision,
      confirmReplacement: false,
    }).expect(200);
    const bytes = Buffer.from(JSON.stringify(content));
    const reserved = await post(scan + "/assets/presign", {
      kind: "captured_structure_json",
      mediaType: "application/json",
      byteLength: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    }).expect(201);
    await put(reserved.body.uploadUrl, reserved.body.headers, bytes);
    await post(
      scan + "/assets/" + reserved.body.assetId + "/complete",
      {},
    ).expect(200);
    await post(scan + "/ingest-native", {
      assetId: reserved.body.assetId,
      autoPublish: true,
    }).expect(202);
  };
  const finished = async () => {
    for (let attempt = 0; attempt < 150; attempt++) {
      const scan = await latest();
      if (["published", "failed", "conflict"].includes(scan.status))
        return scan;
      await delay(100);
    }
    throw new Error("The phone scan did not finish.");
  };

  expect(await latest()).toBeNull();
  expect((await unscanned()).total).toBe(2);

  // A room that does not close leaves the project alone and tells the web why.
  const open = capturedRoom();
  open.walls.pop();
  await send(open);
  expect(await finished()).toMatchObject({
    status: "failed",
    error: { code: "SCAN_GEOMETRY_INVALID" },
  });
  expect((await unscanned()).total).toBe(2);

  await send(capturedRoom());
  expect(await finished()).toMatchObject({ status: "published" });
  expect((await web.agent.get(root).expect(200)).body).toMatchObject({
    source: "scan",
    status: "layout_review",
  });
  expect((await unscanned()).total).toBe(1);
});

it("imports a raw RoomPlan export from the signed-in browser", async () => {
  const web = await webAccount("import@example.invalid");
  const project = (
    await web
      .post(projects, { name: "Import", propertyType: "apartment" })
      .expect(201)
  ).body as { id: string };
  const root = projects + "/" + project.id;

  const upload = async (content: unknown) => {
    const scanId = randomUUID();
    const scan = root + "/scans/" + scanId;
    const ready = await web.agent.get(root + "/scan-readiness").expect(200);
    await web
      .post(scan + "/intent", {
        expectedRevision: ready.body.expectedRevision,
        confirmReplacement: ready.body.replacementRequired,
      })
      .expect(200);
    const bytes = Buffer.from(JSON.stringify(content));
    const reserved = await web
      .post(scan + "/assets/presign", {
        kind: "captured_structure_json",
        mediaType: "application/json",
        byteLength: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      })
      .expect(201);
    await put(reserved.body.uploadUrl, reserved.body.headers, bytes);
    await web
      .post(scan + "/assets/" + reserved.body.assetId + "/complete", {})
      .expect(200);
    const submit = () =>
      web.post(scan + "/ingest-native", { assetId: reserved.body.assetId });
    return { scan, submit };
  };

  const wrong = await upload({ note: "not a scan" });
  await wrong.submit().expect(422);
  await web.post(wrong.scan + "/cancel", {}).expect(200);

  const { scan, submit } = await upload(capturedRoom());
  const accepted = await submit().expect(202);
  expect((await submit().expect(202)).body).toEqual(accepted.body);
  let status = scanStatusSchema.parse(
    (await web.agent.get(scan).expect(200)).body,
  );
  for (let attempt = 0; attempt < 150 && !status.candidate; attempt++) {
    expect(status.error).toBeUndefined();
    await delay(100);
    status = scanStatusSchema.parse(
      (await web.agent.get(scan).expect(200)).body,
    );
  }
  expect(status.candidate).toMatchObject({ roomCount: 1, wallCount: 4 });
  await web
    .post(scan + "/publish", {
      candidateId: status.candidate!.candidateId,
      expectedRevision: status.expectedRevision,
      confirmAssumptions: true,
    })
    .expect(200);
  expect((await web.agent.get(root).expect(200)).body).toMatchObject({
    source: "scan",
    status: "layout_review",
  });
});
