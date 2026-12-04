import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { floorplanFixtures } from "../../dist/fixtures/index.js";
import {
  detectRooms,
  validateFloorplan,
} from "../../dist/src/geometry/index.js";

const path =
  process.env.SD_VALIDATION_WORKER ?? "../backend/dist/worker/validate.js";
const { createValidateProcessor, startValidationWorker } = await import(
  pathToFileURL(resolve(path)).href
);
const now = new Date("2026-12-04T10:00:00.000Z");
const payload = {
  kind: "validate",
  jobId: "job_test",
  projectId: "project_test",
  sourceId: "source_test",
  baseVersion: 7,
  stage: "final",
};

function setup() {
  const document = structuredClone(floorplanFixtures["simple-1bhk"]);
  const version = {
    id: "floorplan_test",
    projectId: payload.projectId,
    sourceId: payload.sourceId,
    version: payload.baseVersion,
    createdBy: "user",
    createdAt: now.toISOString(),
    document,
  };
  const attempt = { payload, attempt: 2 };
  const calls = [];
  const repository = {
    claimJob: async (job, expectedAttempt) => {
      assert.deepEqual(job, payload);
      return expectedAttempt === undefined ||
        expectedAttempt === attempt.attempt
        ? attempt
        : null;
    },
    getFloorplanVersion: async (scope) => {
      assert.deepEqual(scope, {
        projectId: payload.projectId,
        version: payload.baseVersion,
      });
      return version;
    },
    updateProgress: async (job, progress) => {
      assert.equal(job, attempt);
      calls.push(progress);
      return true;
    },
    publishJob: async (job, result) => {
      assert.equal(job, attempt);
      calls.push(result);
      return { outcome: "published", value: { status: "done", result } };
    },
    failJob: async (job, error, retryable) => {
      assert.equal(job, attempt);
      calls.push({ error, retryable });
      return { outcome: "published", value: { status: "failed", error } };
    },
  };
  return {
    version,
    attempt,
    calls,
    repository,
    process: createValidateProcessor({
      repository,
      validateFloorplan,
      now: () => now,
    }),
  };
}

test("publishes the exact source, version ID, version number and stage", async () => {
  const run = setup();
  const before = structuredClone(run.version);
  const output = await run.process(payload);
  assert.equal(output.status, "published");
  assert.deepEqual(run.calls, [
    10,
    95,
    {
      kind: "validate",
      validation: {
        floorplanVersionId: run.version.id,
        version: payload.baseVersion,
        stage: payload.stage,
        createdAt: now.toISOString(),
        report: { passed: true, issues: [] },
      },
    },
  ]);
  assert.deepEqual(run.version, before);
});

test("refuses a wrong-source version and validates malformed queue payloads", async () => {
  const run = setup();
  run.version.sourceId = "other_source";
  assert.equal((await run.process(payload)).status, "stale");
  assert.equal(run.calls.at(-1).error.code, "STALE_JOB");
  assert.equal(
    (await run.process({ ...payload, publishRooms: true })).error.code,
    "INVALID_REQUEST",
  );
});

test("publishes a failing validation as a completed job", async () => {
  const run = setup();
  run.version.document = floorplanFixtures["broken-gaps"];
  const output = await run.process(payload);
  assert.equal(output.status, "published");
  assert.equal(output.job.result.validation.report.passed, false);
});

test("honors an atomic stale outcome after computation and skips an unclaimed attempt", async () => {
  const run = setup();
  run.repository.publishJob = async () => ({ outcome: "stale" });
  assert.deepEqual(await run.process(payload), { status: "stale" });
  run.repository.claimJob = async () => null;
  assert.deepEqual(await run.process(payload), { status: "unclaimed" });
});

test("passes a separate derived version and the original version's report to atomic publication", async () => {
  const run = setup();
  run.version.document.levels[0].rooms = [];
  const publish = async (attempt, result, floorplan) => {
    assert.equal(attempt, run.attempt);
    assert.equal(result.validation.floorplanVersionId, run.version.id);
    assert.equal(result.validation.report.passed, false);
    assert.equal(floorplan.createdBy, "system");
    assert.equal(floorplan.document.levels[0].rooms.length, 4);
    assert.equal(run.version.document.levels[0].rooms.length, 0);
    return { outcome: "published", value: { status: "done", result } };
  };
  assert.equal(
    (await run.process(payload, { roomPublication: { detectRooms, publish } }))
      .status,
    "published",
  );
  assert.deepEqual(run.calls, [10, 95]);
});

test("lets an ambiguous publication error reach the queue host for recovery", async () => {
  const run = setup();
  run.repository.publishJob = async () => {
    throw new Error("Connection lost");
  };
  await assert.rejects(run.process(payload), /Connection lost/);
  assert.deepEqual(run.calls, [10, 95]);
});

test(
  "dispatches sd:validate through BullMQ with an isolated Redis prefix",
  {
    skip: !process.env.SD_VALIDATION_TEST_REDIS_PORT,
    timeout: 10_000,
  },
  async () => {
    const requireWorkerDependency = createRequire(pathToFileURL(resolve(path)));
    const { Queue, QueueEvents } = requireWorkerDependency("bullmq");
    const { Redis } = requireWorkerDependency("ioredis");
    const port = Number(process.env.SD_VALIDATION_TEST_REDIS_PORT);
    const connection = new Redis({
      host: "127.0.0.1",
      port,
      password: process.env.SD_VALIDATION_TEST_REDIS_PASSWORD,
      maxRetriesPerRequest: null,
      lazyConnect: true,
      connectTimeout: 3_000,
      retryStrategy: () => null,
    });
    try {
      await connection.connect();
    } catch {
      connection.disconnect();
      throw new Error(
        "Could not connect to the isolated validation test queue.",
      );
    }
    const prefix = "sd-agent5-" + randomUUID();
    const queue = new Queue("validate", { connection, prefix });
    const events = new QueueEvents("validate", { connection, prefix });
    const run = setup();
    const worker = startValidationWorker({
      dependencies: {
        repository: run.repository,
        validateFloorplan,
        log: () => {},
      },
      connection,
      queuePrefix: prefix,
    });
    try {
      await Promise.all([worker.waitUntilReady(), events.waitUntilReady()]);
      const oldJob = await queue.add("validate", payload, {
        jobId: payload.jobId + "-1",
      });
      assert.deepEqual(await oldJob.waitUntilFinished(events, 5_000), {
        status: "unclaimed",
      });
      const job = await queue.add("validate", payload, {
        jobId: payload.jobId + "-2",
      });
      const result = await job.waitUntilFinished(events, 5_000);
      assert.equal(result.status, "published");
      assert.equal(
        result.job.result.validation.floorplanVersionId,
        run.version.id,
      );
      assert.equal(result.job.result.validation.report.passed, true);
      const wrongName = await queue.add("dxf-normalize", payload, {
        jobId: payload.jobId + "-3",
      });
      await assert.rejects(
        wrongName.waitUntilFinished(events, 5_000),
        /INVALID_REQUEST/,
      );
    } finally {
      await worker.close();
      await events.close();
      await queue.obliterate();
      await queue.close();
      connection.disconnect();
    }
  },
);
