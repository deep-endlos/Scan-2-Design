// Worker side of the staged roomplan-ingest job. Results only ever land on the
// scan record; the active project model is never touched here.
import { randomUUID } from "node:crypto";
import { MAX_SCAN_ASSET_BYTES, SCAN_JOB_NAME } from "@scan-design/shared";
import type { ErrorBody, ScanJobPayload } from "@scan-design/shared";
import { ApiError } from "../api/errors.js";
import { parseCapturedRoom } from "./captured-room.js";
import type { ScanRepository } from "../repositories/scan-repository.js";
import type { UploadStorage } from "../storage/upload.js";
import { parseIngest, sha256 } from "./dto.js";
import type { ScanJob, ScanRecord } from "./record.js";
import { normalizeRoomPlan, ScanGeometryError } from "./roomplan.js";

const DTO_LIMIT = 16 * 1024 * 1024;

export const scanJobPayload = (scan: ScanRecord): ScanJobPayload => ({
  kind: SCAN_JOB_NAME,
  projectId: scan.projectId,
  scanId: scan.id,
  jobId: scan.job!.id,
});

/** Runs `change` only while this exact attempt still owns the job. */
function withAttempt(
  repository: ScanRepository,
  { projectId, scanId, jobId }: ScanJobPayload,
  owns: (job: ScanJob) => boolean,
  change: (scan: ScanRecord, job: ScanJob) => void,
): Promise<ScanRecord | null> {
  return repository.withProjectLock(projectId, async (db, { project }) => {
    const scan = await db.get("scans", { _id: scanId, projectId });
    const job = scan?.job;
    if (!scan?.active || job?.id !== jobId || !owns(job))
      return { project, value: null };
    change(scan, job);
    scan.updatedAt = new Date().toISOString();
    await db.put("scans", scan.id, {}, scan);
    return { project, value: scan };
  });
}

export function markScanDispatched(
  repository: ScanRepository,
  payload: ScanJobPayload,
  generation: number,
) {
  return withAttempt(
    repository,
    payload,
    (job) => job.status === "queued" && job.attempts + 1 === generation,
    (_scan, job) => {
      job.dispatchPending = false;
    },
  );
}

export async function failScanJob(
  repository: ScanRepository,
  payload: ScanJobPayload,
  attempt: number,
  error: ErrorBody,
  retryable: boolean,
) {
  const failed = await withAttempt(
    repository,
    payload,
    (job) =>
      job.status === "queued"
        ? job.attempts + 1 === attempt
        : job.status === "running" && job.attempts === attempt,
    (scan, job) => {
      Object.assign(job, {
        status: "failed",
        attempts: attempt,
        finishedAt: new Date().toISOString(),
        dispatchPending: false,
        error,
        retryable,
      });
      scan.status = "failed";
      scan.active = retryable;
    },
  );
  if (failed)
    await repository.publishEvent({
      type: "job.failed",
      projectId: payload.projectId,
      jobId: payload.jobId,
    });
}

export function createScanProcessor({
  repository,
  storage,
  prefix,
  publish,
}: {
  repository: ScanRepository;
  storage: Pick<UploadStorage, "readStagedObject" | "writeVerifiedObject">;
  prefix: string;
  /** Publishes scans that asked for no review; ignores the others. */
  publish: (projectId: string, scanId: string) => Promise<void>;
}) {
  return async function processScan(
    payload: ScanJobPayload,
    attempt: number,
  ): Promise<
    { status: "done" | "stale" } | { status: "failed"; code: string }
  > {
    const claimed = await withAttempt(
      repository,
      payload,
      (job) => job.status === "queued" && job.attempts + 1 === attempt,
      (scan, job) => {
        Object.assign(job, {
          status: "running",
          attempts: attempt,
          progress: 10,
          startedAt: new Date().toISOString(),
          dispatchPending: false,
        });
        scan.status = "processing";
      },
    );
    const accepted = claimed?.accepted;
    if (!accepted) {
      // A redelivered job may have stopped between finishing and publishing.
      await publish(payload.projectId, payload.scanId);
      return { status: "stale" };
    }
    try {
      const raw = accepted.format === "captured_room";
      const bytes = await storage.readStagedObject(
        accepted.dtoKey,
        raw ? MAX_SCAN_ASSET_BYTES : DTO_LIMIT,
      );
      if (sha256(bytes) !== accepted.dtoSha256)
        throw new ApiError(
          422,
          "SCAN_ASSET_CHECKSUM_MISMATCH",
          "The stored scan data changed after it was accepted.",
        );
      const json: unknown = JSON.parse(bytes.toString("utf8"));
      const result = normalizeRoomPlan(
        raw ? parseCapturedRoom(json, payload.scanId) : parseIngest(json),
      );
      const evidence = Buffer.from(JSON.stringify(result.evidence));
      const evidenceKey = [
        prefix,
        "scans",
        payload.projectId,
        payload.scanId,
        "evidence-" + sha256(evidence),
      ].join("/");
      await storage.writeVerifiedObject(
        evidenceKey,
        evidence,
        "application/json",
      );
      const saved = await withAttempt(
        repository,
        payload,
        (job) => job.status === "running" && job.attempts === attempt,
        (scan, job) => {
          Object.assign(job, {
            status: "done",
            progress: 100,
            finishedAt: new Date().toISOString(),
          });
          scan.status = "candidate_ready";
          scan.candidate = {
            candidateId: "candidate_" + randomUUID(),
            ceilingHeightMm: result.ceilingHeightMm,
            defaultWallThicknessMm: result.defaultWallThicknessMm,
            roomCount: result.roomCount,
            wallCount: result.wallCount,
            warnings: result.warnings,
            document: result.document,
            evidenceKey,
          };
        },
      );
      if (!saved) return { status: "stale" };
      await repository.publishEvent({
        type: "job.done",
        projectId: payload.projectId,
        jobId: payload.jobId,
      });
    } catch (error) {
      // Bad input stays bad on a retry; only infrastructure failures are retried.
      const invalid =
        error instanceof ScanGeometryError ||
        (error instanceof ApiError && error.status === 422);
      const body: ErrorBody =
        error instanceof ScanGeometryError
          ? {
              code: "SCAN_GEOMETRY_INVALID",
              message: error.message,
              details: { issues: JSON.parse(JSON.stringify(error.issues)) },
            }
          : error instanceof ApiError
            ? error.body
            : {
                code: "JOB_FAILED",
                message: "The scan could not be processed. Retry this job.",
              };
      console.warn(
        JSON.stringify({
          event: "scan.processing_failed",
          projectId: payload.projectId,
          scanId: payload.scanId,
          jobId: payload.jobId,
          ...body,
        }),
      );
      await failScanJob(repository, payload, attempt, body, !invalid);
      return { status: "failed", code: body.code };
    }
    await publish(payload.projectId, payload.scanId);
    return { status: "done" };
  };
}
