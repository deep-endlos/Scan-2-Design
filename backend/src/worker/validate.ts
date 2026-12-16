import {
  getJobQueue,
  jobPayloadSchema,
  parseFloorplanDocument,
  type DetectRooms,
  type ErrorBody,
  type FloorplanPublication,
  type Job,
  type JobAttempt,
  type JobResultFor,
  type Publication,
  type ValidateFloorplan,
  type WorkerRepository,
} from "@scan-design/shared";
import {
  UnrecoverableError,
  Worker,
  type Job as QueueJob,
  type RedisConnectionClient,
} from "bullmq";
import { queueJobGeneration } from "../queues/dispatch.js";

type ValidationPublication = JobResultFor<"validate">;

interface ValidationLog {
  jobId: string;
  projectId: string;
  sourceId: string;
  baseVersion: number;
  attempt?: number;
  event: "started" | "published" | "failed" | "stale";
  code?: ErrorBody["code"];
}

export interface ValidateWorkerDependencies {
  repository: Pick<
    WorkerRepository,
    | "claimJob"
    | "getFloorplanVersion"
    | "updateProgress"
    | "publishJob"
    | "failJob"
  >;
  validateFloorplan: ValidateFloorplan;
  log?: (event: ValidationLog) => void;
  now?: () => Date;
}

/**
 * Internal opt-in for maintenance jobs. The public queue contract carries no
 * request to create a version. The adapter must conditionally write the base
 * report, optional derived version, current pointers and job completion together.
 */
export interface DetectedRoomPublication {
  detectRooms: DetectRooms;
  publish(
    attempt: JobAttempt,
    result: ValidationPublication,
    floorplan: FloorplanPublication,
  ): Promise<Publication<Job>>;
}

interface ValidationExecution {
  queueJobId?: string;
  roomPublication?: DetectedRoomPublication;
}

class ValidationJobError extends Error {
  constructor(readonly body: ErrorBody) {
    super(body.message);
  }
}

const STALE: ErrorBody = {
  code: "STALE_JOB",
  message:
    "The validation attempt no longer targets the current source and version.",
};

export function createValidateProcessor({
  repository,
  validateFloorplan,
  log,
  now = () => new Date(),
}: ValidateWorkerDependencies) {
  return async (
    input: unknown,
    { queueJobId, roomPublication }: ValidationExecution = {},
  ) => {
    const parsed = jobPayloadSchema.safeParse(input);
    if (!parsed.success || parsed.data.kind !== "validate") {
      const error: ErrorBody = {
        code: "INVALID_REQUEST",
        message: "Expected an sd:validate job payload.",
      };
      return { status: "failed", error } as const;
    }
    const payload = parsed.data;
    const { projectId, sourceId, jobId, baseVersion, stage } = payload;
    const expectedAttempt = queueJobGeneration(payload, queueJobId);
    if (queueJobId !== undefined && expectedAttempt === undefined) {
      const error: ErrorBody = {
        code: "INVALID_REQUEST",
        message: "Invalid validation queue job identity.",
      };
      return { status: "failed", error } as const;
    }
    const scope = { projectId, sourceId, jobId, baseVersion };
    const attempt = await repository.claimJob(payload, expectedAttempt);
    if (!attempt) {
      log?.({ ...scope, event: "stale", code: "STALE_JOB" });
      return { status: "unclaimed" } as const;
    }

    const fields = { ...scope, attempt: attempt.attempt };
    const stale = () => {
      log?.({ ...fields, event: "stale", code: "STALE_JOB" });
      return { status: "stale" } as const;
    };
    const progress = async (value: number) => {
      if (!(await repository.updateProgress(attempt, value)))
        throw new ValidationJobError(STALE);
    };

    log?.({ ...fields, event: "started" });
    let result: ValidationPublication;
    let publication: FloorplanPublication | undefined;
    try {
      await progress(10);
      const version = await repository.getFloorplanVersion({
        projectId,
        version: baseVersion,
      });
      if (!version) {
        throw new ValidationJobError({
          code: "FLOORPLAN_NOT_FOUND",
          message: "The requested floorplan version could not be loaded.",
        });
      }
      if (
        version.projectId !== projectId ||
        version.sourceId !== sourceId ||
        version.version !== baseVersion
      )
        throw new ValidationJobError(STALE);

      const document = parseFloorplanDocument(version.document);
      if (!document.success)
        throw new ValidationJobError({
          code: document.error.code,
          message:
            "The stored floorplan could not be validated against the frozen contract.",
        });
      const report = validateFloorplan(document.data, {
        stage,
        ...(version.cadV3 ? {cadStructures:version.cadV3.draft.level.structural}:{}),
        ...(version.cad?.importedForRepair
          ? { requireRoomAgreement: true }
          : {}),
      });
      result = {
        kind: "validate",
        validation: {
          floorplanVersionId: version.id,
          version: baseVersion,
          stage,
          report,
          createdAt: now().toISOString(),
        },
      };

      if (roomPublication) {
        const recomputed = {
          ...document.data,
          levels: document.data.levels.map((level) => ({
            ...level,
            rooms: roomPublication.detectRooms(level, {cadStructures:version.cadV3?.draft.level.structural}),
          })),
        };
        const derived = parseFloorplanDocument(recomputed);
        if (!derived.success)
          throw new ValidationJobError({
            code: derived.error.code,
            message:
              "The detected rooms could not be published against the frozen contract.",
          });
        if (JSON.stringify(document.data) !== JSON.stringify(derived.data))
          publication = {
            createdBy: "system",
            changeNote: "Recomputed room boundaries.",
            document: derived.data,
          };
      }
      await progress(95);
    } catch (failure) {
      const error: ErrorBody =
        failure instanceof ValidationJobError
          ? failure.body
          : {
              code: "JOB_FAILED",
              message: "Could not validate the requested floorplan.",
            };
      const saved = await repository.failJob(
        attempt,
        error,
        error.code === "JOB_FAILED",
      );
      if (
        saved.outcome === "already_published" &&
        saved.value.status === "done"
      )
        return { status: saved.outcome, job: saved.value } as const;
      if (saved.outcome === "stale" || error.code === "STALE_JOB")
        return stale();
      log?.({ ...fields, event: "failed", code: error.code });
      return { status: "failed", error } as const;
    }

    // This compare-and-write is authoritative even if the source changes after
    // the last progress update. Let ambiguous write errors reach the queue host.
    const saved =
      publication && roomPublication
        ? await roomPublication.publish(attempt, result, publication)
        : await repository.publishJob(attempt, result);
    if (saved.outcome === "stale") return stale();
    log?.({ ...fields, event: "published" });
    return { status: saved.outcome, job: saved.value } as const;
  };
}

export interface ValidationWorkerOptions {
  dependencies: ValidateWorkerDependencies;
  connection: RedisConnectionClient;
  queuePrefix?: string;
  onError?: (error: {
    event: "validation_worker_error";
    queue: string;
    code: "QUEUE_UNAVAILABLE";
  }) => void;
}

/** The host owns the Redis connection and closes the returned worker on shutdown. */
export function startValidationWorker({
  dependencies,
  connection,
  queuePrefix,
  onError = (error) => console.error(JSON.stringify(error)),
}: ValidationWorkerOptions) {
  const process = createValidateProcessor({
    ...dependencies,
    log: dependencies.log ?? ((event) => console.info(JSON.stringify(event))),
  });
  const { name, prefix } = getJobQueue("validate", queuePrefix);
  const worker = new Worker<unknown>(
    name,
    async (job: QueueJob<unknown>) => {
      if (job.name !== "validate" || !job.id)
        throw new UnrecoverableError("INVALID_REQUEST");
      const outcome = await process(job.data, { queueJobId: job.id });
      if (outcome.status === "failed")
        throw new UnrecoverableError(outcome.error.code);
      return outcome;
    },
    { connection, prefix, concurrency: 1 },
  );
  worker.on("error", () =>
    onError({
      event: "validation_worker_error",
      queue: name,
      code: "QUEUE_UNAVAILABLE",
    }),
  );
  return worker;
}
