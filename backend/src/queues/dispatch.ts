import { getJobQueue, JOB_QUEUE_NAMES } from "@scan-design/shared";
import type { JobKind, JobPayload, JobQueue } from "@scan-design/shared";
import { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { JobRecord } from "../repositories/database.js";
import type { ScanRepository } from "../repositories/scan-repository.js";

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

  return {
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

  async function reconcile() {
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

  return { dispatch, reconcile };
}
