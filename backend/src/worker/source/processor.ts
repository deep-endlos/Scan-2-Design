import { readFile } from "node:fs/promises";
import { derivativeKey } from "../../storage/upload.js";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  CAD_DXF_MAX_BYTES,
  DEFAULT_MAX_DXF_ENTITIES,
  DEFAULT_MAX_PDF_PAGES,
  DEFAULT_MAX_UPLOAD_BYTES,
  parseFloorplanDocument,
  type DetectRooms,
  type ErrorBody,
  type JobPayload,
  type SourceObjectStorage,
  type SuggestStructural,
  type WorkerRepository,
  type WorkerResult,
} from "@scan-design/shared";
import { SourceProcessingError, sourceError } from "./error.js";
import { runSourceTask, type SourceTaskLimits } from "./isolation.js";
import { processCad, type CadRuntime } from "./cad.js";
import { ApiError } from "../../api/errors.js";

type SourcePayload = Exclude<JobPayload, { kind: "validate" }>;

export interface SourceWorkerLimits extends SourceTaskLimits {
  maxUploadBytes: number;
  maxDxfEntities: number;
  maxPdfPages: number;
}

export const DEFAULT_SOURCE_WORKER_LIMITS: Readonly<SourceWorkerLimits> = {
  maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
  maxDxfEntities: DEFAULT_MAX_DXF_ENTITIES,
  maxPdfPages: DEFAULT_MAX_PDF_PAGES,
  timeoutMs: 30_000,
  heapMb: 384,
};

export interface SourceLog {
  event: "started" | "progress" | "published" | "stale" | "failed" | "timing";
  jobId: string;
  projectId: string;
  sourceId: string;
  kind: SourcePayload["kind"];
  attempt?: number;
  progress?: number;
  code?: ErrorBody["code"];
  engine?: "v2" | "v3";
  extractionOutcome?: "review_required" | "extracted";
  stage?:
    | "queue_wait"
    | "claim"
    | "read_and_verify"
    | "subprocess_spawn"
    | "inspect"
    | "extract"
    | "detect"
    | "persistence"
    | "worker_total";
  elapsedMs?: number;
}

export interface SourceWorkerDependencies {
  repository: WorkerRepository;
  storage: SourceObjectStorage;
  detectRooms: DetectRooms;
  suggestStructural: SuggestStructural;
  limits?: Partial<SourceWorkerLimits>;
  log?: (event: SourceLog) => void;
  cad?: CadRuntime;
  shutdown?: AbortSignal;
}

const RETRYABLE = new Set<ErrorBody["code"]>([
  "DWG_TIMEOUT",
  "DWG_CANCELLED",
  "DWG_PROVIDER_UNAVAILABLE",
  "JOB_FAILED",
  "JOB_TIMEOUT",
  "STORAGE_UNAVAILABLE",
]);

async function readSource(
  storage: SourceObjectStorage,
  key: string,
  size: number,
  limits: SourceWorkerLimits,
) {
  if (size > limits.maxUploadBytes)
    throw new SourceProcessingError(
      "FILE_TOO_LARGE",
      "The verified upload exceeds the worker input limit.",
    );

  const timeout = new SourceProcessingError(
    "JOB_TIMEOUT",
    "Reading the source timed out.",
  );
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let expired = false;
  const read = async () => {
    const stream = await storage.readObject(key);
    if (expired) {
      void stream.cancel().catch(() => {});
      throw timeout;
    }
    reader = stream.getReader();
    const data = new Uint8Array(size);
    let offset = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (expired) throw timeout;
      if (done) break;
      if (offset + value.length > size)
        throw new SourceProcessingError(
          "UPLOAD_SIZE_MISMATCH",
          "Stored source is larger than its verified size.",
        );
      data.set(value, offset);
      offset += value.length;
    }
    if (offset !== size)
      throw new SourceProcessingError(
        "UPLOAD_SIZE_MISMATCH",
        "Stored source size does not match its verified size.",
      );
    return data;
  };
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(timeout);
        }, limits.timeoutMs);
      }),
    ]);
  } catch (error) {
    if (reader) void reader.cancel().catch(() => {});
    if (error instanceof SourceProcessingError) throw error;
    throw new SourceProcessingError(
      "STORAGE_UNAVAILABLE",
      "Could not read the verified source.",
    );
  } finally {
    clearTimeout(timer);
  }
}

export function createSourceProcessor(
  deps: SourceWorkerDependencies,
  execute = runSourceTask,
) {
  const { repository, storage, log } = deps;
  const limits = { ...DEFAULT_SOURCE_WORKER_LIMITS, ...deps.limits };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new RangeError(`Invalid worker limit ${name}.`);
  }

  return async (
    payload: SourcePayload,
    expectedAttempt?: number,
    queueWaitMs?: number,
  ) => {
    const scope = {
      jobId: payload.jobId,
      projectId: payload.projectId,
      sourceId: payload.sourceId,
      kind: payload.kind,
      ...(payload.kind === "cad-process"
        ? { engine: payload.engine ?? ("v2" as const) }
        : {}),
    };
    const started = performance.now();
    const attempt = await repository.claimJob(payload, expectedAttempt);
    if (!attempt) {
      log?.({ ...scope, event: "stale" });
      return { status: "unclaimed" } as const;
    }
    const fields = { ...scope, attempt: attempt.attempt };
    const timing = (
      stage: NonNullable<SourceLog["stage"]>,
      elapsedMs: number,
    ) =>
      log?.({
        ...fields,
        event: "timing",
        stage,
        elapsedMs: Math.round(elapsedMs),
      });
    if (payload.kind === "cad-process") {
      if (queueWaitMs !== undefined) timing("queue_wait", queueWaitMs);
      timing("claim", performance.now() - started);
    }

    const progress = async (progress: number) => {
      if (!(await repository.updateProgress(attempt, progress)))
        throw new SourceProcessingError(
          "STALE_JOB",
          "This source-processing attempt is no longer current.",
        );
      log?.({ ...fields, event: "progress", progress });
    };

    log?.({ ...fields, event: "started" });
    const fail = async (error: ErrorBody) => {
      const saving = performance.now();
      const saved = await repository.failJob(
        attempt,
        error,
        RETRYABLE.has(error.code),
      );
      if (payload.kind === "cad-process") {
        timing("persistence", performance.now() - saving);
        timing("worker_total", performance.now() - started);
      }
      if (saved.outcome === "stale" || error.code === "STALE_JOB") {
        log?.({ ...fields, event: "stale", code: "STALE_JOB" });
        return { status: "stale" } as const;
      }
      log?.({ ...fields, event: "failed", code: error.code });
      return { status: "failed", error } as const;
    };
    let publication: WorkerResult;
    try {
      await progress(0);
      const source = await repository.getSource(payload);
      if (
        !source ||
        source.summary.projectId !== payload.projectId ||
        source.summary.id !== payload.sourceId
      )
        throw new SourceProcessingError(
          "SOURCE_NOT_FOUND",
          "The source does not belong to this project.",
        );
      if (!source.verified)
        throw new SourceProcessingError(
          "SOURCE_NOT_READY",
          "The source has no verified immutable object.",
        );
      const { cadArtifact, storageKey, sha256 } = source.verified;
      const derived = cadArtifact?.conversion ? cadArtifact : undefined;
      const key = derived ? source.verified.derivativeKey : storageKey;
      if (!key)
        throw new SourceProcessingError(
          "SOURCE_NOT_READY",
          "Missing verified drawing.",
        );
      const readStarted = performance.now();
      const bytes = await readSource(
        storage,
        key,
        derived?.sizeBytes ?? source.summary.sizeBytes,
        derived ? { ...limits, maxUploadBytes: CAD_DXF_MAX_BYTES } : limits,
      );
      if (
        createHash("sha256").update(bytes).digest("hex") !==
        (derived?.sha256 ?? sha256).toLowerCase()
      )
        throw new SourceProcessingError(
          "UPLOAD_FAILED",
          "Stored source does not match the verified upload digest.",
        );
      await progress(15);
      if (payload.kind === "cad-process") {
        log?.({
          ...fields,
          event: "timing",
          stage: "read_and_verify",
          elapsedMs: Math.round(performance.now() - readStarted),
        });
        const converter = deps.cad?.converter;
        if (
          source.summary.kind === "dwg" &&
          (!converter || payload.engine !== "v3")
        )
          throw new SourceProcessingError(
            "DWG_PROVIDER_UNAVAILABLE",
            "DWG qualification requires the local V3 converter.",
          );
        const revision = Buffer.from(bytes.subarray(0, 6)).toString("latin1");

        const input = cadArtifact
          ? { bytes, artifact: cadArtifact }
          : source.summary.kind === "dxf" &&
              converter &&
              payload.engine === "v3"
            ? { bytes, normalizeSha256: sha256 }
            : converter && source.summary.kind === "dwg"
              ? {
                  bytes,
                  qualification: {
                    converter,
                    original: { sha256, sizeBytes: bytes.length, revision },
                  },
                }
              : undefined;
        if (!deps.cad || !input)
          throw new SourceProcessingError(
            "SOURCE_NOT_READY",
            "The CAD worker or verified artifact is unavailable.",
          );
        const cancelled = new AbortController();
        const signal = deps.shutdown
          ? AbortSignal.any([cancelled.signal, deps.shutdown])
          : cancelled.signal;
        let checking = false;
        const monitor = setInterval(() => {
          if (checking || signal.aborted) return;
          checking = true;
          void Promise.all([
            repository.getProject(payload),
            repository.getJob(payload),
          ])
            .then(([current, record]) => {
              if (
                current?.currentSourceId !== payload.sourceId ||
                current.currentJobId !== payload.jobId ||
                record?.job.status !== "running" ||
                record.job.attempts !== attempt.attempt
              )
                cancelled.abort();
            })
            .catch(() => cancelled.abort())
            .finally(() => {
              checking = false;
            });
        }, 500);
        try {
          publication = await processCad(
            deps.cad,
            attempt,
            input,
            signal,
            progress,
            async (artifact, path) => {
              signal.throwIfAborted();
              const data = await readFile(path);
              if (
                createHash("sha256").update(data).digest("hex") !==
                artifact.sha256
              )
                throw new SourceProcessingError(
                  "DWG_INVALID_DXF",
                  "The converted drawing changed before storage.",
                );
              await storage.writeDerivedObject({
                key: derivativeKey(
                  storageKey,
                  payload.jobId,
                  attempt.attempt,
                  artifact.sha256,
                ),
                contentType: "application/dxf",
                bytes: data,
              });
            },
            timing,
          );
          signal.throwIfAborted();
        } finally {
          clearInterval(monitor);
        }
      } else {
        const result = await execute(
          {
            payload,
            sourceKind: source.summary.kind,
            bytes,
            maxDxfEntities: limits.maxDxfEntities,
            maxPdfPages: limits.maxPdfPages,
          },
          limits,
        );
        await progress(80);
        switch (result.kind) {
          case "image-inspect":
            publication = {
              kind: result.kind,
              raster: {
                rasterKey: key,
                widthPx: result.widthPx,
                heightPx: result.heightPx,
              },
            };
            break;
          case "pdf-rasterize": {
            const identity = createHash("sha256")
              .update(
                JSON.stringify([
                  payload.jobId,
                  attempt.attempt,
                  result.pageNumber,
                ]),
              )
              .digest("hex");
            const rasterKey = `${key}/derived/${identity}.png`;
            try {
              await storage.writeDerivedObject({
                key: rasterKey,
                contentType: "image/png",
                bytes: result.png,
              });
            } catch {
              throw new SourceProcessingError(
                "STORAGE_UNAVAILABLE",
                "Could not store the rendered PDF page.",
              );
            }
            publication = {
              kind: result.kind,
              pdf: result.pdf,
              raster: {
                rasterKey,
                widthPx: result.widthPx,
                heightPx: result.heightPx,
                derivedFromPdfPage: result.pageNumber,
              },
            };
            break;
          }
          case "dxf-normalize": {
            const { document, structuralHints, normalizationReport } =
              result.normalized;
            for (const level of document.levels) {
              level.rooms = deps.detectRooms(level);
              level.structural = deps.suggestStructural(level, structuralHints);
            }
            const parsed = parseFloorplanDocument(document);
            if (!parsed.success)
              throw new SourceProcessingError(
                parsed.error.code,
                "Derived normalization geometry failed the floorplan contract.",
              );
            publication = {
              kind: result.kind,
              floorplan: { document: parsed.data, createdBy: "system" },
              normalizationReport,
            };
            break;
          }
          default:
            publication = result;
        }
      }
      await progress(95);
      if (payload.kind === "cad-process") deps.shutdown?.throwIfAborted();
    } catch (failure) {
      return fail(sourceError(failure));
    }
    // Claim/progress checks save work. This conditional transaction is the publication guard.
    const saving = performance.now();
    const publish = async () => {
      try {
        return await repository.publishJob(attempt, publication);
      } catch (error) {
        if (
          payload.kind !== "cad-process" ||
          payload.engine !== "v3" ||
          error instanceof ApiError ||
          deps.shutdown?.aborted
        )
          throw error;
        // Same claim: an ambiguous commit returns its previously saved result.
        return repository.publishJob(attempt, publication);
      } finally {
        if (payload.kind === "cad-process") {
          timing("persistence", performance.now() - saving);
          timing("worker_total", performance.now() - started);
        }
      }
    };
    let saved: Awaited<ReturnType<typeof publish>>;
    try {
      saved = await publish();
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.body.code === "CAD_V3_INVALID_PUBLICATION" ||
          error.body.code === "CAD_V3_LINEAGE_MISMATCH")
      )
        return fail(error.body);
      // BullMQ reconciliation checks the stored claim before recording failure.
      throw error;
    }
    if (saved.outcome === "stale") {
      log?.({ ...fields, event: "stale", code: "STALE_JOB" });
      return { status: "stale" } as const;
    }
    const result =
      saved.value.status === "done" ? saved.value.result : undefined;
    log?.({
      ...fields,
      event: "published",
      progress: 100,
      ...(result?.kind === "cad-process"
        ? { extractionOutcome: result.outcome.status }
        : {}),
    });
    return { status: saved.outcome, job: saved.value } as const;
  };
}
