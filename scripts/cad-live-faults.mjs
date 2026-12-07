import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const rectangle = [
  "sample_rectangle_centerline_mm.dxf",
  "4379b022a0dd9ce3a61e68d5d832f510b381a0c67ddbbd84e04192a3c47b4484",
];
const office = [
  "704.dxf",
  "ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759",
];

export async function runCadFaults(origin, compose, transientOnly = false) {
  const base = origin + "/api/v1/scan-design/projects";
  async function api(path, body) {
    const response = await fetch(base + path, {
      signal: AbortSignal.timeout(15_000),
      ...(body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    assert(response.ok, `Unexpected API status ${response.status}`);
    return response.json();
  }
  const project = (name) => api("", { name, propertyType: "apartment" });

  async function upload(id, [fileName, expectedHash]) {
    const bytes = await readFile(
      new URL("../datasets/cad/" + fileName, import.meta.url),
    );
    assert.equal(hash(bytes), expectedHash);
    const prefix = `/${id}/sources`;
    const { sourceId, uploadUrl, headers } = await api(prefix + "/presign", {
      fileName,
      mimeType: "application/dxf",
      sizeBytes: bytes.length,
    });
    assert.equal(new URL(uploadUrl).origin, origin);
    const put = await fetch(uploadUrl, {
      method: "PUT",
      headers,
      body: bytes,
      signal: AbortSignal.timeout(30_000),
    });
    assert(put.ok, "Failed to stage fault-control drawing.");
    const complete = `${prefix}/${sourceId}/complete`;
    const { jobId } = await api(complete, {});
    return { jobId, sourceId, complete, sha256: expectedHash };
  }

  async function waitFor(id, jobId, condition, deadlineMs = 30_000) {
    const deadline = performance.now() + deadlineMs;
    do {
      const job = await api(`/${id}/jobs/${jobId}`);
      if (condition(job)) return job;
      await delay(50);
    } while (performance.now() < deadline);
    throw new Error("CAD fault test did not reach the expected job state.");
  }

  async function verifyStale(id, jobId) {
    const before = performance.now();
    const reset = await api(`/${id}/sources/reset`, {});
    assert.equal(reset.status, "draft");
    const replaced = await upload(id, rectangle);
    const stale = await waitFor(id, jobId, (job) => job.status === "failed");
    assert.equal(stale.error.code, "STALE_JOB");
    assert.equal(stale.retryable, false);
    const replacement = await waitFor(
      id,
      replaced.jobId,
      (job) => job.status === "done",
    );
    const plan = await api(`/${id}/floorplan`);
    assert.equal(plan.id, replacement.result.outcome.floorplanVersionId);
    assert.equal(plan.sourceId, replaced.sourceId);
    assert.equal(plan.cad.registration.dxfSha256, replaced.sha256);
    return Math.round(performance.now() - before);
  }

  if (transientOnly) {
    const queue = (operation) =>
      compose(
        [
          "exec",
          "-T",
          "api",
          "node",
          "--input-type=module",
          "-e",
          `import { Queue } from "bullmq";
       import { Redis } from "ioredis";
       const redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1 });
       const queue = new Queue("normalize", { connection: redis, prefix: process.env.REDIS_QUEUE_PREFIX });
       try { if (process.argv[1] === "pause") await queue.pause(); else await queue.resume(); }
       finally { await queue.close(); redis.disconnect(); }`,
          operation,
        ],
        true,
      );
    const control = await project("CAD transient storage recovery");
    await queue("pause");
    let source;
    let paused = false;
    try {
      source = await upload(control.id, rectangle);
      await compose(["pause", "rustfs"]);
      paused = true;
      await queue("resume");
      const failure = await waitFor(
        control.id,
        source.jobId,
        (job) => job.status === "failed",
        55_000,
      );
      assert.equal(failure.retryable, true);
      assert(
        ["JOB_TIMEOUT", "STORAGE_UNAVAILABLE"].includes(failure.error.code),
      );
    } finally {
      if (paused) await compose(["unpause", "rustfs"]);
      await queue("resume");
    }
    await api(`/${control.id}/jobs/${source.jobId}/retry`, {
      failedAttempt: 1,
    });
    const done = await waitFor(
      control.id,
      source.jobId,
      (job) => job.status === "done",
    );
    const plan = await api(`/${control.id}/floorplan`);
    assert.equal(done.attempts, 2);
    assert.equal(plan.cad.registration.dxfSha256, source.sha256);
    return {
      recoveredOnAttempt: done.attempts,
      retainedOriginalIdentity: true,
    };
  }

  const inspection = await project("CAD reset during inspection");
  const inspected = await upload(inspection.id, office);
  const duplicate = await Promise.all([
    api(inspected.complete, {}),
    api(inspected.complete, {}),
  ]);
  assert(
    duplicate.every(({ jobId }) => jobId === inspected.jobId),
    "Duplicate intake created an extra job.",
  );
  await waitFor(
    inspection.id,
    inspected.jobId,
    (job) => job.status === "running" && job.progress === 15,
  );
  const resetInspectionMs = await verifyStale(inspection.id, inspected.jobId);
  const history = await api(
    `/${inspection.id}/sources/${inspected.sourceId}/cad-artifact`,
  );
  assert.equal(history.artifact.sha256, inspected.sha256);
  const originalRead = await fetch(history.download.url, {
    headers: { Origin: origin },
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(originalRead.status, 200);
  const corsOrigin = originalRead.headers.get("access-control-allow-origin");
  assert(
    corsOrigin === origin || corsOrigin === "*",
    "Signed GET did not provide CORS access.",
  );
  assert.equal(
    hash(Buffer.from(await originalRead.arrayBuffer())),
    inspected.sha256,
  );

  const extraction = await project("CAD reset during extraction");
  const source = await upload(extraction.id, office);
  const review = await waitFor(
    extraction.id,
    source.jobId,
    (job) => job.status === "done",
  );
  assert.equal(review.result.outcome.status, "review_required");
  const regionWcs = review.result.outcome.inspection.suggestedRegionWcs;
  assert(regionWcs, "Office fixture supplied no diagnostic region");
  const selected = await api(
    `/${extraction.id}/sources/${source.sourceId}/cad-extract`,
    { regionWcs },
  );
  await waitFor(
    extraction.id,
    selected.jobId,
    (job) => job.status === "running" && job.progress === 45,
  );
  const resetExtractionMs = await verifyStale(extraction.id, selected.jobId);

  const crash = await project("CAD worker crash and recovery");
  const crashed = await upload(crash.id, office);
  await waitFor(
    crash.id,
    crashed.jobId,
    (job) => job.status === "running" && job.progress === 15,
  );
  await compose(["kill", "-s", "SIGKILL", "worker"]);
  await compose(["up", "-d", "--wait", "--wait-timeout", "60", "worker"]);
  const failed = await waitFor(
    crash.id,
    crashed.jobId,
    (job) => job.status === "failed",
    100_000,
  );
  assert.equal(failed.retryable, true);
  await api(`/${crash.id}/jobs/${crashed.jobId}/retry`, {
    failedAttempt: failed.attempts,
  });
  const retried = await waitFor(
    crash.id,
    crashed.jobId,
    (job) => job.status === "done",
  );
  assert.equal(retried.attempts, 2);
  assert.equal(retried.result.outcome.status, "review_required");
  const retained = await api(
    `/${crash.id}/sources/${crashed.sourceId}/cad-artifact`,
  );
  assert.equal(retained.artifact.sha256, crashed.sha256);
  await delay(
    Math.max(0, Date.parse(history.download.expiresAt) - Date.now() + 1_100),
  );
  assert.equal(
    (await fetch(history.download.url, { signal: AbortSignal.timeout(10_000) }))
      .status,
    403,
  );
  const renewed = await api(
    `/${inspection.id}/sources/${inspected.sourceId}/cad-artifact`,
  );
  const renewedRead = await fetch(renewed.download.url, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(renewedRead.status, 200);
  assert.equal(
    hash(Buffer.from(await renewedRead.arrayBuffer())),
    inspected.sha256,
  );
  return {
    duplicateComplete: true,
    signedGetCors: true,
    signedGetRenewed: true,
    resetInspectionMs,
    resetExtractionMs,
    crashRecoveredOnAttempt: retried.attempts,
  };
}
