import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { createCanvas } from "@napi-rs/canvas";
import { API_BASE_PATH, apiRoutes, getJobQueue } from "@scan-design/shared";
import { buildSceneModel } from "@scan-design/shared/scene";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { createConnection } from "mongoose";
import request from "supertest";
import { readConfig } from "../dist/config.js";
import { createJobQueues } from "../dist/queues/dispatch.js";
import { createRedisEvents } from "../dist/queues/events.js";
import { createMongoDatabase } from "../dist/repositories/database.js";
import { ScanRepository } from "../dist/repositories/scan-repository.js";
import { createS3Storage } from "../dist/storage/s3.js";
import { verifyUpload } from "../dist/storage/upload.js";
import { reclaimStorage } from "../dist/storage/reclaim.js";

const namespace = "sd-production-" + randomUUID();
const original = readConfig();
const environment = {
  ...process.env,
  REDIS_QUEUE_PREFIX: namespace,
  S3_OBJECT_PREFIX: namespace,
  UPLOAD_RATE_LIMIT_PER_MINUTE: "100",
};
const mongoUri = new URL(original.MONGODB_URI);
if (mongoUri.username && !mongoUri.searchParams.has("authSource"))
  mongoUri.searchParams.set(
    "authSource",
    mongoUri.pathname.slice(1) || "admin",
  );
mongoUri.pathname = "/" + namespace;
environment.MONGODB_URI = mongoUri.href;
const portReservation = createServer().listen(0, "127.0.0.1");
await once(portReservation, "listening");
environment.API_PORT = String(portReservation.address().port);
await new Promise((resolve) => portReservation.close(resolve));
const config = readConfig(environment);
const http = request("http://127.0.0.1:" + config.API_PORT);
const base = API_BASE_PATH + "/projects";
const children = [];

async function start(path, readyEvent) {
  const child = spawn(process.execPath, [path], {
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  children.push(child);
  const stopped = once(child, "exit");
  const ready = new Promise((resolve) => {
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
      if (output.includes(readyEvent)) resolve();
      if (output.length > 4096) output = output.slice(-4096);
    });
    child.stderr.pipe(process.stderr);
  });
  await Promise.race([
    ready,
    stopped.then(([code]) => {
      throw new Error(path + " exited before readiness with code " + code);
    }),
    sleep(15_000, undefined, { ref: false }).then(() => {
      throw new Error(path + " startup timed out");
    }),
  ]);
  return child;
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const force = setTimeout(() => child.kill("SIGKILL"), 15_000);
  try {
    await exited;
  } finally {
    clearTimeout(force);
  }
}

async function getJob(projectUrl, jobId) {
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    const response = await http.get(projectUrl + "/jobs/" + jobId).expect(200);
    if (response.body.status === "done") return response.body;
    if (response.body.status === "failed")
      throw new Error("Job failed: " + response.body.error.code);
    await sleep(100);
  }
  throw new Error("Worker did not publish job " + jobId);
}

async function prepareUpload(bytes, name, type) {
  const project = await http
    .post(base)
    .send({ name, propertyType: "apartment" })
    .expect(201);
  const projectUrl = base + "/" + project.body.id;
  const presign = await http
    .post(projectUrl + "/sources/presign")
    .send({
      fileName: name,
      mimeType: type,
      sizeBytes: bytes.length,
    })
    .expect(201);
  const { uploadUrl, headers, sourceId } =
    apiRoutes.presignSource.responses[201].parse(presign.body);
  const uploaded = await fetch(uploadUrl, {
    method: "PUT",
    headers,
    body: bytes,
  });
  assert.ok(uploaded.ok, "RustFS signed upload returned " + uploaded.status);
  const sourceUrl = projectUrl + "/sources/" + sourceId;
  return { projectUrl, sourceUrl, projectId: project.body.id, sourceId };
}

async function upload(bytes, name, type) {
  const source = await prepareUpload(bytes, name, type);
  const completion = await http
    .post(source.sourceUrl + "/complete")
    .expect(202);
  await getJob(source.projectUrl, completion.body.jobId);
  return source;
}

async function finish(projectUrl, geometry, expectedRooms) {
  const path = projectUrl + "/floorplan";
  const initial = await http.get(path).expect(200);
  const document = geometry(initial.body.document);
  const [a, b] = await Promise.all([
    http
      .post(path + "/versions")
      .send({ baseVersion: initial.body.version, document }),
    http
      .post(path + "/versions")
      .send({ baseVersion: initial.body.version, document }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  const saved = a.status === 201 ? a.body : b.body;
  assert.equal(saved.document.levels[0].rooms.length, expectedRooms);
  const typed = structuredClone(saved.document);
  for (const room of typed.levels[0].rooms) room.type = "living";
  const version = (
    await http
      .post(path + "/versions")
      .send({ baseVersion: saved.version, document: typed })
      .expect(201)
  ).body.version;
  for (const [stage, to] of [
    ["review", "model_review"],
    ["final", "ready_for_design"],
  ]) {
    const validation = await http
      .post(path + "/validate")
      .send({ baseVersion: version, stage })
      .expect(202);
    const job = await getJob(projectUrl, validation.body.jobId);
    assert.ok(job.result.validation.report.passed);
    assert.equal(job.result.validation.version, version);
    const transition = await http
      .post(projectUrl + "/transitions")
      .send({ to })
      .expect(200);
    assert.equal(transition.body.status, to);
  }
  const history = await http.get(path + "/versions").expect(200);
  assert.deepEqual(history.body.items.map((item) => item.version).sort(), [
    initial.body.version,
    saved.version,
    version,
  ]);
  const latest = (await http.get(path).expect(200)).body;
  assert.equal(latest.document.levels[0].rooms[0].type, "living");
}

function prepareTrace(document) {
  const level = document.levels[0];
  level.ceilingHeightMm = 2700;
  assert.equal(level.underlay.scale, 10);
  level.nodes = [
    [0, 0],
    [3000, 0],
    [3000, -2200],
    [0, -2200],
  ].map(([x, y], i) => ({ id: "node_" + i, x, y }));
  level.walls = level.nodes.map((node, i) => ({
    id: "wall_" + i,
    startNodeId: node.id,
    endNodeId: level.nodes[(i + 1) % 4].id,
    thicknessMm: 150,
    loadBearing: null,
    source: { kind: "trace" },
  }));
  return document;
}

function twoPagePdf() {
  const stream = (content) =>
    "<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R >>",
    stream("0 0 1 rg 0 0 200 100 re f"),
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] /Contents 6 0 R >>",
    stream("1 0 0 rg 0 0 100 200 re f"),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += index + 1 + " 0 obj\n" + object + "\nendobj\n";
    return offset;
  });
  const xref = pdf.length;
  pdf += "xref\n0 7\n0000000000 65535 f \n";
  for (const offset of offsets)
    pdf += String(offset).padStart(10, "0") + " 00000 n \n";
  return Buffer.from(
    pdf +
      "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n" +
      xref +
      "\n%%EOF\n",
  );
}

try {
  const api = await start("dist/index.js", "api.listening");
  await start("dist/worker/main.js", "worker.ready");
  const drawing = await readFile(
    new URL("../../shared/fixtures/dxf/simple-centerline.dxf", import.meta.url),
    "utf8",
  );
  const beamLine =
    [0, "LINE", 8, "S-BEAM", 10, 100, 20, 500, 11, 2100, 21, 500].join("\n") +
    "\n";
  const drawingWithBeam = drawing.replace(
    /0\r?\nENDSEC\r?\n0\r?\nEOF/,
    (end) => beamLine + end,
  );
  const dxf = await upload(
    Buffer.from(drawingWithBeam),
    "synthetic.dxf",
    "application/dxf",
  );
  const sourceDetail = await http.get(dxf.sourceUrl).expect(200);
  const roles = Object.fromEntries(
    sourceDetail.body.dxfInfo.layers.map((layer) => [
      layer.name,
      layer.suggestedRole,
    ]),
  );
  const normalization = await http
    .post(dxf.sourceUrl + "/normalize")
    .send({
      units: "mm",
      layerMap: roles,
      options: { wallMode: "centerline" },
    })
    .expect(202);
  await getJob(dxf.projectUrl, normalization.body.jobId);
  await finish(
    dxf.projectUrl,
    (doc) => {
      const level = doc.levels[0];
      level.ceilingHeightMm = 2700;
      level.structural = level.structural.map((element) => ({
        ...element,
        status: "confirmed",
      }));
      return doc;
    },
    4,
  );
  console.log("DXF live path passed");
  const dxfPlan = dxf.projectUrl + "/floorplan";
  const dxfVersion = (await http.get(dxfPlan).expect(200)).body;
  const beam = dxfVersion.document.levels[0].structural.find(
    ({ kind, geometry }) => kind === "beam" && geometry.shape === "segment",
  );
  assert.ok(beam, "Normalized DXF contained a segment beam");
  beam.geometry.depthMm = 450;
  const beamEdit = (
    await http
      .post(dxfPlan + "/versions")
      .send({ baseVersion: dxfVersion.version, document: dxfVersion.document })
      .expect(201)
  ).body;
  const savedBeam = beamEdit.document.levels[0].structural.find(
    ({ id }) => id === beam.id,
  );
  assert.equal(savedBeam.elevation.topMm - savedBeam.elevation.bottomMm, 450);
  assert.equal(
    buildSceneModel(beamEdit.document).meshes.find(
      ({ metadata }) => metadata.id === beam.id,
    ).size.y,
    450,
  );

  const canvas = createCanvas(480, 320);
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, 480, 320);
  context.strokeRect(1, 1, 300, 220);
  const png = await upload(
    canvas.toBuffer("image/png"),
    "trace.png",
    "image/png",
  );
  const metadata = (await http.get(png.sourceUrl).expect(200)).body;
  assert.equal(metadata.raster.widthPx, 480);
  assert.ok(
    (await fetch(metadata.underlay.url)).ok,
    "RustFS signed underlay download",
  );
  await http
    .post(png.sourceUrl + "/scale")
    .send({
      pointA: { x: 0, y: 0 },
      pointB: { x: 300, y: 0 },
      realDistanceMm: 3000,
    })
    .expect(201);
  await finish(png.projectUrl, prepareTrace, 1);
  console.log("PNG live path passed");

  const pdf = await upload(twoPagePdf(), "two-pages.pdf", "application/pdf");
  const pageOne = (await http.get(pdf.sourceUrl).expect(200)).body;
  assert.equal(pageOne.pdf.pageCount, 2);
  assert.equal(pageOne.raster.derivedFromPdfPage, 1);
  assert.ok(pageOne.raster.widthPx > pageOne.raster.heightPx);
  const pageChange = await http
    .post(pdf.sourceUrl + "/page")
    .send({ page: 2 })
    .expect(202);
  await getJob(pdf.projectUrl, pageChange.body.jobId);
  const pageTwo = (await http.get(pdf.sourceUrl).expect(200)).body;
  assert.equal(pageTwo.raster.derivedFromPdfPage, 2);
  assert.ok(pageTwo.raster.heightPx > pageTwo.raster.widthPx);
  const rendered = await fetch(pageTwo.underlay.url);
  assert.ok(rendered.ok, "RustFS signed PDF raster download");
  assert.equal(
    Buffer.from(await rendered.arrayBuffer())
      .subarray(0, 8)
      .toString("hex"),
    "89504e470d0a1a0a",
  );
  await http
    .post(pdf.sourceUrl + "/scale")
    .send({
      pointA: { x: 0, y: 0 },
      pointB: { x: 300, y: 0 },
      realDistanceMm: 3000,
    })
    .expect(201);
  await finish(pdf.projectUrl, prepareTrace, 1);
  console.log("PDF page-selection and trace live path passed");

  const source = await prepareUpload(
    canvas.toBuffer("image/png"),
    "generation.png",
    "image/png",
  );
  const pngFloorplan = png.projectUrl + "/floorplan";
  const abandoned = await prepareUpload(
    canvas.toBuffer("image/png"),
    "abandoned.png",
    "image/png",
  );
  const ready = (await http.get(pngFloorplan).expect(200)).body;
  const level = ready.document.levels[0];
  const room = level.rooms[0];
  const replacement = structuredClone(ready.document);
  const replacementLevel = replacement.levels[0];
  replacementLevel.walls[0].id = "wall_replacement";
  replacementLevel.rooms[0].boundaryWallIds[0] = "wall_replacement";
  replacementLevel.rooms[0].polygon = room.polygon.map(({ x, y }) => ({
    x: x + 9000,
    y,
  }));
  const replaced = (
    await http
      .post(pngFloorplan + "/versions")
      .send({ baseVersion: ready.version, document: replacement })
      .expect(201)
  ).body;
  assert.deepEqual(replaced.document.levels[0].rooms[0], {
    ...room,
    boundaryWallIds: replaced.document.levels[0].walls
      .map(({ id }) => id)
      .sort(),
  });
  const divided = structuredClone(replaced.document);
  divided.levels[0].nodes.push(
    { id: "node_partition_a", x: 1100, y: 0 },
    { id: "node_partition_b", x: 1100, y: -2200 },
  );
  divided.levels[0].walls.push({
    id: "wall_partition",
    startNodeId: "node_partition_a",
    endNodeId: "node_partition_b",
    thicknessMm: 150,
    loadBearing: null,
    source: { kind: "trace" },
  });
  const split = (
    await http
      .post(pngFloorplan + "/versions")
      .send({ baseVersion: replaced.version, document: divided })
      .expect(201)
  ).body;
  assert.equal(split.document.levels[0].rooms.length, 2);
  assert.equal(
    split.document.levels[0].rooms.find(({ id }) => id === room.id).type,
    "living",
  );
  assert.equal(
    split.document.levels[0].rooms.find(({ id }) => id !== room.id).type,
    null,
  );
  await http
    .post(pngFloorplan + "/versions")
    .send({ baseVersion: replaced.version, document: divided })
    .expect(409);
  const combined = structuredClone(split.document);
  combined.levels[0].walls.pop();
  combined.levels[0].nodes.splice(-2);
  combined.levels[0].rooms = [];
  const merged = (
    await http
      .post(pngFloorplan + "/versions")
      .send({ baseVersion: split.version, document: combined })
      .expect(201)
  ).body;
  assert.deepEqual(
    merged.document.levels[0].rooms.map(({ id, type }) => [id, type]),
    [[room.id, "living"]],
  );
  console.log(
    "Production saves preserved room identity and type across replacement, split, merge and stale edits",
  );

  // Stop the API's outbox reconciliation so the test can deliver the old
  // transport message before its new generation is scheduled.
  await stop(api);
  const mongo = createConnection(config.MONGODB_URI, {
    serverSelectionTimeoutMS: 5000,
  });
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
  const storage = createS3Storage(config);
  let events;
  let queues;
  try {
    const database = await createMongoDatabase(await mongo.asPromise());
    events = await createRedisEvents(redis, namespace);
    queues = createJobQueues(redis, namespace);
    const repository = new ScanRepository(database, events);

    async function replay(original) {
      const { payload, job } = original;
      const claim = await repository.claimJob(payload, 1);
      assert.equal(claim.attempt, 1);
      await repository.failJob(
        claim,
        { code: "JOB_FAILED", message: "Replay test" },
        true,
      );
      const retry = await repository.retryJob(payload.projectId, job.id, 1);
      assert.equal(retry.job.attempts, 1);
      assert.equal(retry.job.status, "queued");
      const { name, prefix } = getJobQueue(payload.kind, namespace);
      const queue = new Queue(name, { connection: redis, prefix });
      try {
        const malformed = await queue.add(payload.kind, payload, {
          jobId: job.id + "-02",
        });
        const deadline = Date.now() + 15_000;
        while (
          Date.now() < deadline &&
          (await malformed.getState()) !== "failed"
        )
          await sleep(60);
        assert.equal(await malformed.getState(), "failed");
        assert.equal(
          (await queue.getJob(malformed.id)).failedReason,
          "INVALID_REQUEST",
        );
      } finally {
        await queue.close();
      }
      await queues.enqueue(payload, 1);
      const deadline = Date.now() + 15_000;
      while (
        Date.now() < deadline &&
        (await queues.status(payload, 1)) !== "completed"
      )
        await sleep(60);
      assert.equal(await queues.status(payload, 1), "completed");
      const current = await repository.getJob({
        projectId: payload.projectId,
        jobId: job.id,
      });
      assert.equal(
        current.job.status,
        "queued",
        "Old transport delivery consumed the newer attempt",
      );
      assert.equal(current.job.attempts, 1);
      await queues.enqueue(payload, 2);
      while (
        Date.now() < deadline &&
        (await queues.status(payload, 2)) !== "completed"
      )
        await sleep(60);
      assert.equal(await queues.status(payload, 2), "completed");
      const done = await repository.getJob({
        projectId: payload.projectId,
        jobId: job.id,
      });
      assert.equal(done.job.status, "done");
      assert.equal(done.job.attempts, 2);
    }
    const reservation = await repository.getSource(source);
    const verified = await verifyUpload(
      storage,
      reservation,
      namespace,
      config.MAX_UPLOAD_BYTES,
    );
    await replay(await repository.completeSource(source, verified));
    await replay(
      await repository.requestValidation(
        png.projectId,
        merged.version,
        "review",
      ),
    );
    console.log(
      "Production source and validation workers rejected generation-1 replay and consumed generation 2",
    );

    const raster = await repository.getSource(pdf);
    const orphan =
      raster.verified.storageKey + "/derived/" + "a".repeat(64) + ".png";
    const current =
      raster.verified.storageKey + "/derived/" + "b".repeat(64) + ".png";
    for (const key of [orphan, current]) {
      await storage.writeDerivedObject({
        key,
        contentType: "image/png",
        bytes: canvas.toBuffer("image/png"),
      });
    }
    await database.put(
      "sources",
      pdf.sourceId,
      { projectId: pdf.projectId },
      {
        ...raster,
        raster: { ...raster.raster, rasterKey: current },
      },
    );
    await reclaimStorage(
      database,
      storage,
      namespace,
      Date.now() + 48 * 60 * 60 * 1000,
    );
    assert.equal(
      await repository.getSource(abandoned),
      null,
      "Abandoned reservation was reclaimed",
    );
    const remainingStaging = new Set();
    for await (const object of storage.listObjects(namespace + "/staging/"))
      remainingStaging.add(object.key);
    assert.ok(
      !remainingStaging.has(
        namespace +
          "/staging/" +
          abandoned.projectId +
          "/" +
          abandoned.sourceId,
      ),
    );
    assert.ok(
      !remainingStaging.has(reservation.uploadKey),
      "A replayed staging object for a verified upload was reclaimed",
    );
    const rawPrefix = namespace + "/raw/";
    const remaining = new Set();
    for await (const object of storage.listObjects(rawPrefix))
      remaining.add(object.key);
    assert.ok(
      remaining.has(raster.verified.storageKey),
      "Verified source history was retained",
    );
    assert.ok(remaining.has(current), "Current PDF rendition was retained");
    assert.ok(
      remaining.has(raster.raster.rasterKey),
      "An immutable version's underlay was retained",
    );
    assert.ok(
      !remaining.has(pageOne.raster.rasterKey),
      "Obsolete, unreferenced page was reclaimed",
    );
    assert.ok(!remaining.has(orphan), "Unpublished derivative was reclaimed");
    console.log(
      "Production RustFS reclamation preserved published references and removed abandoned renditions",
    );
  } finally {
    await queues?.close();
    events?.close();
    redis.disconnect();
    storage.close();
    await mongo.close();
  }
} finally {
  await Promise.all(children.map(stop));
}
