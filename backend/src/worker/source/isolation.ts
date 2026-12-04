import { Worker } from "node:worker_threads";
import type { ErrorBody } from "@scan-design/shared";
import { SourceProcessingError } from "./error.js";
import type { SourceTask, SourceTaskResult } from "./task.js";

type Reply = { result: SourceTaskResult } | { error: ErrorBody };

export interface SourceTaskLimits {
  timeoutMs: number;
  heapMb: number;
}

export async function runSourceTask(
  task: SourceTask,
  limits: SourceTaskLimits,
): Promise<SourceTaskResult> {
  const bytes =
    task.bytes.buffer instanceof ArrayBuffer &&
    task.bytes.byteOffset === 0 &&
    task.bytes.byteLength === task.bytes.buffer.byteLength &&
    !Buffer.isBuffer(task.bytes)
      ? task.bytes
      : Uint8Array.from(task.bytes);
  const worker = new Worker(new URL("./task-thread.js", import.meta.url), {
    workerData: { ...task, bytes },
    // Avoid inheriting test runner and dev-server loaders or CLI-only flags.
    execArgv: [],
    stdout: true,
    stderr: true,
    transferList: [bytes.buffer as ArrayBuffer],
    resourceLimits: {
      maxOldGenerationSizeMb: limits.heapMb,
      maxYoungGenerationSizeMb: 32,
      stackSizeMb: 4,
    },
  });
  // Third-party parser diagnostics may contain drawing text. Publish only sanitized errors.
  worker.stdout.resume();
  worker.stderr.resume();
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise((resolve, reject) => {
      worker.once("message", (reply: Reply) => {
        if ("error" in reply)
          reject(
            new SourceProcessingError(reply.error.code, reply.error.message),
          );
        else resolve(reply.result);
      });
      worker.on("error", (error: NodeJS.ErrnoException) => {
        reject(
          error.code === "ERR_WORKER_OUT_OF_MEMORY"
            ? new SourceProcessingError(
                "JOB_MEMORY_LIMIT_EXCEEDED",
                "Source task exceeded its JavaScript heap limit.",
              )
            : error,
        );
      });
      worker.once("exit", () =>
        reject(
          new SourceProcessingError(
            "JOB_FAILED",
            "Source task stopped without returning a result.",
          ),
        ),
      );
      timer = setTimeout(
        () =>
          reject(
            new SourceProcessingError(
              "JOB_TIMEOUT",
              "Source processing timed out.",
            ),
          ),
        limits.timeoutMs,
      );
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}
