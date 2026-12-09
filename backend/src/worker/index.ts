import { Worker, UnrecoverableError, type RedisConnectionClient } from "bullmq";
import { getJobQueue, jobPayloadSchema } from "@scan-design/shared";
import { queueJobGeneration } from "../queues/dispatch.js";
import {
  createSourceProcessor,
  type SourceWorkerDependencies,
} from "./source/processor.js";

export interface SourceWorkerOptions {
  dependencies: SourceWorkerDependencies;
  // BullMQ needs an instantiated Redis client when hosted by native ESM.
  connection: RedisConnectionClient;
  queuePrefix?: string;
  onError?: (details: {
    event: "source_worker_error";
    queue: string;
    code: "QUEUE_UNAVAILABLE";
  }) => void;
}

/** Worker-process entrypoint. The host owns connection configuration and shutdown. */
export function startSourceWorker({
  dependencies,
  connection,
  queuePrefix,
  onError = (event) => console.error(JSON.stringify(event)),
}: SourceWorkerOptions) {
  const processSource = createSourceProcessor({
    ...dependencies,
    log: dependencies.log ?? ((event) => console.info(JSON.stringify(event))),
  });
  const queues = (
    ["source-validate", "pdf-rasterize", "dxf-normalize"] as const
  ).map((kind) => getJobQueue(kind, queuePrefix));
  const workers = queues.map(({ name, prefix }) => {
    const worker = new Worker<unknown>(
      name,
      async (job) => {
        const parsed = jobPayloadSchema.safeParse(job.data);
        if (
          !parsed.success ||
          parsed.data.kind === "validate" ||
          job.name !== parsed.data.kind ||
          getJobQueue(parsed.data.kind).name !== name
        )
          throw new UnrecoverableError("INVALID_REQUEST");
        const generation = queueJobGeneration(parsed.data, job.id);
        if (generation === undefined)
          throw new UnrecoverableError("INVALID_REQUEST");
        const queueWaitMs = Math.max(
          0,
          (job.processedOn ?? Date.now()) - job.timestamp,
        );
        const outcome = await processSource(
          parsed.data,
          generation,
          queueWaitMs,
        );
        if (outcome.status === "failed")
          throw new UnrecoverableError(outcome.error.code);
        return outcome;
      },
      { connection, prefix, concurrency: 1 },
    );
    worker.on("error", () =>
      onError({
        event: "source_worker_error",
        queue: name,
        code: "QUEUE_UNAVAILABLE",
      }),
    );
    return worker;
  });
  return {
    isRunning: () => workers.every((worker) => worker.isRunning()),
    waitUntilReady: async () => {
      await Promise.all(workers.map((worker) => worker.waitUntilReady()));
    },
    close: async () => {
      await Promise.all(workers.map((worker) => worker.close()));
    },
  };
}
