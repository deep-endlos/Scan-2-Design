import {
  getJobQueue,
  JOB_QUEUE_NAMES,
  SCAN_JOB_NAME,
} from "@scan-design/shared";
import type {
  JobKind,
  JobPayload,
  JobQueue,
  ScanJobPayload,
} from "@scan-design/shared";
import { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { JobRecord } from "../repositories/database.js";
import type { ScanRepository } from "../repositories/scan-repository.js";
import {
  failScanJob,
  markScanDispatched,
  scanJobPayload,
} from "../scan/processor.js";
import type { ScanRecord } from "../scan/record.js";

export function queueJobId(payload: JobPayload, generation: number) {
  return payload.jobId + "-" + generation;
}

export function queueJobGeneration(
  payload: JobPayload,
  id: string | undefined,
) {
  if (!id) return undefined;
  const generation = Number(id.slice(id.lastIndexOf("-") + 1));
  if (
    Number.isSafeInteger(generation) &&
    generation > 0 &&
    id === queueJobId(payload, generation)
  )
    return generation;
}

export function createJobQueues(connection: Redis, prefix: string) {
  const queues = new Map<string, Queue<JobPayload>>();
  for (const kind of Object.keys(JOB_QUEUE_NAMES) as JobKind[]) {
    const spec = getJobQueue(kind, prefix);
    if (queues.has(spec.name)) continue;
    const queue = new Queue<JobPayload>(spec.name, {
      connection,
      prefix: spec.prefix,
    });
    queue.on("error", () =>
      console.error(
        JSON.stringify({ event: "queue.redis_error", queue: spec.name }),
      ),
    );
    queues.set(spec.name, queue);
  }

  function queueFor(payload: JobPayload) {
    const queue = queues.get(getJobQueue(payload.kind, prefix).name);
    if (!queue) throw new Error("Unknown job queue.");
    return queue;
  }

  // Scan jobs share the normalize queue under their own job name.
  const scanQueue = () =>
    queues.get(
      getJobQueue("dxf-normalize", prefix).name,
    ) as unknown as Queue<ScanJobPayload>;

  return {
    async enqueueScan(payload: ScanJobPayload, generation: number) {
      await scanQueue().add(SCAN_JOB_NAME, payload, {
        jobId: payload.jobId + "-" + generation,
        attempts: 1,
        removeOnComplete: { age: 86_400 },
        removeOnFail: { age: 86_400 },
      });
    },
    async scanStatus(payload: ScanJobPayload, generation: number) {
      return scanQueue().getJobState(payload.jobId + "-" + generation);
    },
    async enqueue(payload, generation = 1) {
      const queue = queueFor(payload);
      await queue.add(payload.kind, payload, {
        jobId: queueJobId(payload, generation),
        attempts: 1,
        removeOnComplete: { age: 86_400 },
        removeOnFail: { age: 86_400 },
      });
    },
    async status(payload: JobPayload, generation: number) {
      return queueFor(payload).getJobState(queueJobId(payload, generation));
    },
    async close() {
      await Promise.all([...queues.values()].map((queue) => queue.close()));
    },
  } satisfies JobQueue & {
    enqueueScan(payload: ScanJobPayload, generation: number): Promise<void>;
    scanStatus(payload: ScanJobPayload, generation: number): Promise<string>;
    status(payload: JobPayload, generation: number): Promise<string>;
    close(): Promise<void>;
  };
}

export type JobQueues = ReturnType<typeof createJobQueues>;

export function createDispatcher(
  repository: ScanRepository,
  queues: JobQueues,
) {
  async function dispatch(record: JobRecord) {
    if (record.job.status !== "queued" || !record.dispatchPending) return;
    const generation = record.job.attempts + 1;
    try {
      await queues.enqueue(record.payload, generation);
      await repository.markDispatched(record.payload, generation);
    } catch {
      console.error(
        JSON.stringify({
          event: "queue.dispatch_deferred",
          projectId: record.payload.projectId,
          jobId: record.job.id,
        }),
      );
    }
  }

  async function dispatchScan(scan: ScanRecord) {
    const job = scan.job;
    if (!scan.active || job?.status !== "queued" || !job.dispatchPending)
      return;
    const payload = scanJobPayload(scan);
    const generation = job.attempts + 1;
    try {
      await queues.enqueueScan(payload, generation);
      await markScanDispatched(repository, payload, generation);
    } catch {
      console.error(
        JSON.stringify({
          event: "queue.dispatch_deferred",
          projectId: scan.projectId,
          jobId: job.id,
        }),
      );
    }
  }

  async function reconcileScans() {
    for (const scan of await repository.listActiveScans()) {
      const { job } = scan;
      if (job?.status !== "queued" && job?.status !== "running") continue;
      if (job.status === "queued" && job.dispatchPending) {
        await dispatchScan(scan);
        continue;
      }
      const attempt = job.status === "queued" ? job.attempts + 1 : job.attempts;
      const payload = scanJobPayload(scan);
      const state = await queues.scanStatus(payload, attempt);
      if (state === "unknown" && job.status === "queued")
        await queues.enqueueScan(payload, attempt);
      else if (
        state === "failed" ||
        state === "completed" ||
        (state === "unknown" && job.status === "running")
      )
        await failScanJob(
          repository,
          payload,
          attempt,
          {
            code: "JOB_FAILED",
            message:
              "The worker exited before saving its result. Retry this job.",
          },
          true,
        );
    }
  }

  async function reconcile() {
    await reconcileScans();
    for (const record of await repository.listActiveJobs()) {
      const { job, payload, dispatchPending } = record;
      if (job.status === "queued" && dispatchPending) {
        await dispatch(record);
        continue;
      }
      const attempt = job.status === "queued" ? job.attempts + 1 : job.attempts;
      const state = await queues.status(payload, attempt);
      if (state === "unknown" && job.status === "queued") {
        await queues.enqueue(payload, attempt);
      } else if (
        state === "failed" ||
        state === "completed" ||
        (state === "unknown" && job.status === "running")
      ) {
        if (job.status === "queued") {
          const claim = await repository.claimJob(payload, attempt);
          if (claim?.attempt !== attempt) continue;
        }
        await repository.failJob(
          { payload, attempt },
          {
            code: "JOB_FAILED",
            message:
              "The worker exited before saving its result. Retry this job.",
          },
          true,
        );
      }
    }
  }

  return { dispatch, dispatchScan, reconcile };
}
