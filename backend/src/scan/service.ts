// Scanner lifecycle (ROOMPLAN_INTEGRATION_CONTRACT.md sections 6 and 7).
// Everything is staged on the scan record until publication swaps the model.
import { randomUUID } from "node:crypto";
import type {
  Project,
  ScanAssetKind,
  ScanAssetRequest,
  ScanIntentRequest,
  ScanPublishRequest,
  ScanReadiness,
} from "@scan-design/shared";
import { validateFloorplan } from "@scan-design/shared/geometry";
import { ApiError } from "../api/errors.js";
import type { DataSession } from "../repositories/database.js";
import {
  currentVersion,
  insertVersion,
  reportId,
  type ScanRepository,
} from "../repositories/scan-repository.js";
import type { UploadStorage } from "../storage/upload.js";
import { parseCapturedRoom } from "./captured-room.js";
import { canonicalJson, parseIngest, sha256 } from "./dto.js";
import {
  SCAN_INTENT_TTL_MS,
  scanStatusOf,
  scanView,
  type ScanAsset,
  type ScanRecord,
} from "./record.js";

export interface ScanServiceDependencies {
  repository: ScanRepository;
  storage: Pick<
    UploadStorage,
    | "signUpload"
    | "readStagedObject"
    | "writeVerifiedObject"
    | "deleteStagedObject"
  >;
  prefix: string;
  presignTtl: number;
  /** Latest committed design revision of one floorplan version, or 0. */
  designRevision: (projectId: string, versionId: string) => Promise<number>;
  dispatch: (scan: ScanRecord) => Promise<void>;
}

const stamp = () => new Date().toISOString();
const later = (ms: number) => new Date(Date.now() + ms).toISOString();

const notFound = () =>
  new ApiError(404, "SCAN_NOT_FOUND", "Scan not found for this project.");
const expired = () =>
  new ApiError(
    410,
    "SCAN_EXPIRED",
    "This scan request expired. Confirm the scan again.",
  );
const stateConflict = (message: string, details?: Record<string, string>) =>
  new ApiError(409, "SCAN_STATE_CONFLICT", message, details);
const revisionConflict = () =>
  new ApiError(
    409,
    "VERSION_CONFLICT",
    "The project changed. Check scan readiness and confirm again.",
  );
const idConflict = () =>
  new ApiError(
    409,
    "SCAN_ID_CONFLICT",
    "This scan identifier already holds different content.",
  );
const checksumMismatch = () =>
  new ApiError(
    422,
    "SCAN_ASSET_CHECKSUM_MISMATCH",
    "The uploaded bytes do not match the reserved checksum.",
  );

/** Refuses scans that can no longer accept or publish work. */
function requireOpen(scan: ScanRecord) {
  const status = scanStatusOf(scan);
  if (status === "expired") throw expired();
  if (status === "cancelled" || status === "conflict")
    throw stateConflict("This scan has ended. Start a new scan.");
  return status;
}

function audit(scan: ScanRecord, accountId: string, action: string) {
  scan.updatedAt = stamp();
  scan.audit.push({ at: scan.updatedAt, accountId, action });
}

function matchesKind(kind: ScanAssetKind, mediaType: string, bytes: Buffer) {
  const starts = (...signature: number[]) =>
    bytes.subarray(0, signature.length).equals(Buffer.from(signature));
  if (kind === "usdz") return starts(0x50, 0x4b, 0x03, 0x04);
  if (kind === "thumbnail")
    return mediaType === "image/png"
      ? starts(137, 80, 78, 71, 13, 10, 26, 10)
      : starts(255, 216, 255);
  return parseNative(bytes) !== null;
}

/** The native capture stays opaque beyond being one UTF-8 JSON object. */
function parseNative(bytes: Buffer): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function createScanService(deps: ScanServiceDependencies) {
  const { repository, storage, prefix } = deps;

  async function modelState(project: Project) {
    const designRevision = project.currentFloorplanVersionId
      ? await deps.designRevision(project.id, project.currentFloorplanVersionId)
      : 0;
    return {
      designRevision,
      revision: sha256(
        JSON.stringify([
          project.status,
          project.currentSourceId ?? null,
          project.currentFloorplanVersionId ?? null,
          project.currentJobId ?? null,
          designRevision,
        ]),
      ),
    };
  }

  async function readProject(projectId: string) {
    const project = await repository.getProject({ projectId });
    if (!project)
      throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found.");
    return project;
  }

  async function activeProcessing(project: Project) {
    if (!project.currentJobId) return false;
    const record = await repository.getJob({
      projectId: project.id,
      jobId: project.currentJobId,
    });
    return record?.job.status === "queued" || record?.job.status === "running";
  }

  async function readiness(projectId: string): Promise<ScanReadiness> {
    const project = await readProject(projectId);
    const { revision, designRevision } = await modelState(project);
    const existingArchitecture = !!(
      project.currentSourceId || project.currentFloorplanVersionId
    );
    const existingDesign = designRevision > 0;
    return {
      expectedRevision: revision,
      replacementRequired: existingArchitecture || existingDesign,
      existingArchitecture,
      existingDesign,
      activeProcessing: await activeProcessing(project),
    };
  }

  async function requireScan(projectId: string, scanId: string) {
    const scan = await repository.getScan({ projectId, scanId });
    if (!scan) throw notFound();
    return scan;
  }

  /** Read-modify-write of one scan inside the project transaction. */
  function update<T>(
    projectId: string,
    scanId: string,
    work: (scan: ScanRecord, db: DataSession, project: Project) => Promise<T>,
  ): Promise<T> {
    return repository.withProjectLock(projectId, async (db, { project }) => {
      const scan = await db.get("scans", { _id: scanId, projectId });
      if (!scan) throw notFound();
      const value = await work(scan, db, project);
      await db.put("scans", scan.id, {}, scan);
      return { project, value };
    });
  }

  function intent(
    projectId: string,
    accountId: string,
    scanId: string,
    body: ScanIntentRequest,
  ) {
    return repository.withProjectLock(projectId, async (db, { project }) => {
      const { revision, designRevision } = await modelState(project);
      if (body.expectedRevision !== revision) throw revisionConflict();
      let scan = await db.get("scans", { _id: scanId });
      if (scan) {
        if (scan.projectId !== projectId || scan.accountId !== accountId)
          throw idConflict();
        if (!scan.active || scan.status === "published")
          throw stateConflict("This scan has ended. Start a new scan.");
        if (scan.expectedRevision !== revision) throw revisionConflict();
      }
      if (
        !body.confirmReplacement &&
        (project.currentSourceId ||
          project.currentFloorplanVersionId ||
          designRevision > 0)
      )
        throw new ApiError(
          409,
          "REPLACEMENT_CONFIRMATION_REQUIRED",
          "Confirm that the new scan replaces the current layout.",
        );
      if (await activeProcessing(project))
        throw stateConflict("Wait for the current processing to finish.");
      for (const other of await db.list("scans", { projectId, active: true })) {
        if (other.id === scanId) continue;
        // An intent that expired or can no longer publish gives way.
        const stale = other.expectedRevision !== revision;
        if (!stale && scanStatusOf(other) !== "expired")
          throw stateConflict("Another scan is already in progress.", {
            liveScanId: other.id,
          });
        other.active = false;
        if (stale) other.status = "conflict";
        audit(other, accountId, "superseded");
        await db.put("scans", other.id, {}, other);
      }
      scan ??= {
        id: scanId,
        projectId,
        accountId,
        status: "capturing",
        active: true,
        expectedRevision: revision,
        createdAt: stamp(),
        updatedAt: stamp(),
        expiresAt: stamp(),
        assets: [],
        audit: [],
      };
      scan.expiresAt = later(SCAN_INTENT_TTL_MS);
      audit(
        scan,
        accountId,
        body.confirmReplacement ? "replacement_consented" : "intent",
      );
      await db.put("scans", scan.id, {}, scan);
      return { project, value: scanView(scan) };
    });
  }

  async function presign(
    projectId: string,
    scanId: string,
    body: ScanAssetRequest,
  ) {
    const asset = await update(projectId, scanId, async (scan) => {
      const status = requireOpen(scan);
      const existing = scan.assets.find(({ kind }) => kind === body.kind);
      if (existing) {
        if (
          existing.sha256 !== body.sha256 ||
          existing.byteLength !== body.byteLength ||
          existing.mediaType !== body.mediaType
        )
          throw idConflict();
        return existing;
      }
      if (body.kind === "captured_structure_json" && status !== "capturing")
        throw stateConflict("The captured structure was already submitted.");
      const assetId = "asset_" + randomUUID();
      const created: ScanAsset = {
        ...body,
        assetId,
        uploadKey: [prefix, "scan-staging", projectId, assetId].join("/"),
      };
      scan.assets.push(created);
      return created;
    });
    const uploadUrl = await storage.signUpload(
      asset.uploadKey,
      asset.mediaType,
      deps.presignTtl,
    );
    return {
      assetId: asset.assetId,
      uploadUrl,
      headers: { "Content-Type": asset.mediaType },
      expiresAt: later(deps.presignTtl * 1000),
    };
  }

  async function readAsset(asset: ScanAsset) {
    const bytes = await storage.readStagedObject(
      asset.storageKey ?? asset.uploadKey,
      asset.byteLength,
    );
    if (bytes.length !== asset.byteLength || sha256(bytes) !== asset.sha256)
      throw checksumMismatch();
    return bytes;
  }

  const verifiedKey = (scan: ScanRecord, name: string) =>
    [prefix, "scans", scan.projectId, scan.id, name].join("/");

  async function discardStaged(asset: ScanAsset) {
    // The hourly reclaim sweep removes anything this misses.
    await storage.deleteStagedObject(asset.uploadKey).catch(() => undefined);
  }

  async function complete(projectId: string, scanId: string, assetId: string) {
    const scan = await requireScan(projectId, scanId);
    requireOpen(scan);
    const asset = scan.assets.find((item) => item.assetId === assetId);
    if (!asset)
      throw new ApiError(404, "SCAN_ASSET_NOT_FOUND", "Scan asset not found.");
    const result = { assetId, status: "verified" as const };
    if (asset.storageKey) return result;
    const bytes = await readAsset(asset);
    if (!matchesKind(asset.kind, asset.mediaType, bytes))
      throw new ApiError(
        415,
        "UNSUPPORTED_FORMAT",
        "The uploaded file is not the reserved file type.",
      );
    const storageKey = verifiedKey(scan, asset.kind + "-" + asset.sha256);
    await storage.writeVerifiedObject(storageKey, bytes, asset.mediaType);
    await update(projectId, scanId, async (current) => {
      requireOpen(current);
      const stored = current.assets.find((item) => item.assetId === assetId);
      if (stored) stored.storageKey = storageKey;
    });
    await discardStaged(asset);
    return result;
  }

  async function ingest(
    projectId: string,
    accountId: string,
    idempotencyKey: string | undefined,
    input: unknown,
  ) {
    const data = parseIngest(input);
    if (idempotencyKey !== data.scanId || data.projectId !== projectId)
      throw new ApiError(
        400,
        "INVALID_REQUEST",
        "Send this project's scan with its scan identifier as Idempotency-Key.",
      );
    const scanId = data.scanId;
    const content = canonicalJson(data);
    const digest = sha256(content);

    const scan = await requireScan(projectId, scanId);
    if (scan.accepted) return receipt(scan, digest);
    if (requireOpen(scan) !== "capturing")
      throw stateConflict("This scan is not waiting for capture data.");
    const asset = scan.assets.find(
      (item) =>
        item.kind === "captured_structure_json" &&
        item.assetId === data.original.assetId,
    );
    if (!asset)
      throw new ApiError(
        404,
        "SCAN_ASSET_NOT_FOUND",
        "Upload the captured structure before submitting the scan.",
      );
    if (
      asset.byteLength !== data.original.byteLength ||
      asset.sha256 !== data.original.sha256
    )
      throw checksumMismatch();
    const native = await readAsset(asset);
    const structure = parseNative(native);
    const identifier = structure?.identifier;
    if (
      !structure ||
      (typeof identifier === "string" &&
        identifier.toLowerCase() !== data.structure.appleId)
    )
      throw new ApiError(
        422,
        "INVALID_FLOORPLAN_INTEGRITY",
        "The captured structure does not match the scan data.",
      );
    const storageKey =
      asset.storageKey ?? verifiedKey(scan, asset.kind + "-" + asset.sha256);
    const dtoKey = verifiedKey(scan, "dto-" + digest);
    await Promise.all([
      storage.writeVerifiedObject(storageKey, native, asset.mediaType),
      storage.writeVerifiedObject(
        dtoKey,
        Buffer.from(content),
        "application/json",
      ),
    ]);
    return accept(projectId, accountId, scanId, asset, {
      digest,
      storageKey,
      dtoKey,
      dtoSha256: digest,
    });
  }

  /** The same submission for an export uploaded exactly as Apple wrote it. */
  async function ingestCapturedRoom(
    projectId: string,
    accountId: string,
    scanId: string,
    assetId: string,
    autoPublish?: boolean,
  ) {
    const scan = await requireScan(projectId, scanId);
    const asset = scan.assets.find(
      (item) =>
        item.kind === "captured_structure_json" && item.assetId === assetId,
    );
    if (!asset)
      throw new ApiError(
        404,
        "SCAN_ASSET_NOT_FOUND",
        "Upload the captured structure before submitting the scan.",
      );
    const digest = "captured_room:" + asset.sha256;
    if (scan.accepted) return receipt(scan, digest);
    if (requireOpen(scan) !== "capturing")
      throw stateConflict("This scan is not waiting for capture data.");
    const bytes = await readAsset(asset);
    // Reject a file of the wrong shape now; geometry is judged by the worker.
    parseCapturedRoom(parseNative(bytes), scanId);
    const storageKey =
      asset.storageKey ?? verifiedKey(scan, asset.kind + "-" + asset.sha256);
    await storage.writeVerifiedObject(storageKey, bytes, asset.mediaType);
    return accept(projectId, accountId, scanId, asset, {
      digest,
      storageKey,
      dtoKey: storageKey,
      dtoSha256: asset.sha256,
      format: "captured_room",
      ...(autoPublish ? { autoPublish: true as const } : {}),
    });
  }

  function receipt(record: ScanRecord, digest: string) {
    if (record.accepted?.digest !== digest) throw idConflict();
    return {
      projectId: record.projectId,
      scanId: record.id,
      sourceId: record.accepted.sourceId,
      jobId: record.job!.id,
    };
  }

  /** Queues verified capture data, fenced on the revision it was made for. */
  async function accept(
    projectId: string,
    accountId: string,
    scanId: string,
    asset: ScanAsset,
    input: {
      digest: string;
      storageKey: string;
      dtoKey: string;
      dtoSha256: string;
      format?: "captured_room";
      autoPublish?: true;
    },
  ) {
    const { storageKey, ...submitted } = input;
    const accepted = await repository.withProjectLock(
      projectId,
      async (db, { project }) => {
        const current = await db.get("scans", { _id: scanId, projectId });
        if (!current) throw notFound();
        if (current.accepted) return { project, value: current };
        if (requireOpen(current) !== "capturing")
          throw stateConflict("This scan is not waiting for capture data.");
        if ((await modelState(project)).revision !== current.expectedRevision) {
          current.status = "conflict";
          current.active = false;
          audit(current, accountId, "revision_conflict");
        } else {
          const stored = current.assets.find(
            (item) => item.assetId === asset.assetId,
          );
          if (stored) stored.storageKey = storageKey;
          current.accepted = {
            ...submitted,
            sourceId: "scan_" + scanId,
            acceptedAt: stamp(),
          };
          current.job = {
            id: scanId + "-ingest",
            status: "queued",
            attempts: 0,
            progress: 0,
            createdAt: stamp(),
            dispatchPending: true,
          };
          current.status = "queued";
          audit(current, accountId, "accepted");
        }
        await db.put("scans", current.id, {}, current);
        return { project, value: current };
      },
    );
    if (!accepted.accepted) throw revisionConflict();
    await discardStaged(asset);
    await deps.dispatch(accepted);
    return receipt(accepted, input.digest);
  }

  async function status(projectId: string, scanId: string) {
    return scanView(await requireScan(projectId, scanId));
  }

  async function publish(
    projectId: string,
    accountId: string,
    scanId: string,
    body: ScanPublishRequest,
  ) {
    const result = await repository.withProjectLock(
      projectId,
      async (db, record) => {
        const { project } = record;
        const scan = await db.get("scans", { _id: scanId, projectId });
        if (!scan) throw notFound();
        if (scan.publication) {
          if (scan.publication.candidateId !== body.candidateId)
            throw stateConflict("A different candidate was published.");
          return { project, value: { scan, published: false } };
        }
        if (requireOpen(scan) !== "candidate_ready")
          throw stateConflict("This scan has no candidate to publish.");
        const { candidate, accepted } = scan;
        if (
          !candidate ||
          !accepted ||
          candidate.candidateId !== body.candidateId
        )
          throw stateConflict("Reload the scan candidate before publishing.");
        if (body.expectedRevision !== scan.expectedRevision)
          throw revisionConflict();
        if ((await modelState(project)).revision !== scan.expectedRevision) {
          scan.status = "conflict";
          scan.active = false;
          audit(scan, accountId, "revision_conflict");
          await db.put("scans", scan.id, {}, scan);
          return { project, value: null };
        }
        const document = {
          ...candidate.document,
          levels: candidate.document.levels.map((level) => ({
            ...level,
            ceilingHeightMm: candidate.ceilingHeightMm,
          })),
        };
        const report = validateFloorplan(document, { stage: "review" });
        if (!report.passed)
          throw new ApiError(
            422,
            "VALIDATION_FAILED",
            "The scanned layout does not pass review checks.",
          );
        const parent = await currentVersion(db, project);
        const version = await insertVersion(
          db,
          record,
          accepted.sourceId,
          {
            document,
            createdBy: "system",
            changeNote: "Published house scan",
          },
          parent,
        );
        await db.put(
          "validation_reports",
          reportId(version.id, "review"),
          { projectId, version: version.version, stage: "review" },
          {
            floorplanVersionId: version.id,
            version: version.version,
            stage: "review",
            createdAt: stamp(),
            report,
          },
        );
        delete record.pendingSourceId;
        delete record.drawStarter;
        const updated: Project = {
          ...project,
          source: "scan",
          status: "layout_review",
          currentSourceId: accepted.sourceId,
          currentFloorplanVersionId: version.id,
        };
        delete updated.currentJobId;
        delete updated.thumbnailKey;
        scan.publication = {
          floorplanVersionId: version.id,
          version: version.version,
          candidateId: candidate.candidateId,
        };
        scan.status = "published";
        scan.active = false;
        audit(scan, accountId, "published");
        await db.put("scans", scan.id, {}, scan);
        return { project: updated, value: { scan, published: true } };
      },
    );
    if (!result) throw revisionConflict();
    // Open editors must reload even when the status name did not change.
    if (result.published)
      await repository.publishEvent({
        type: "status.changed",
        projectId,
        status: "layout_review",
      });
    return scanView(result.scan);
  }

  /** Publishes a finished scan that asked for no review step. Safe to repeat. */
  async function autoPublish(projectId: string, scanId: string) {
    const scan = await repository.getScan({ projectId, scanId });
    if (!scan?.accepted?.autoPublish || !scan.candidate) return;
    if (scanStatusOf(scan) !== "candidate_ready") return;
    try {
      await publish(projectId, scan.accountId, scanId, {
        candidateId: scan.candidate.candidateId,
        expectedRevision: scan.expectedRevision,
        confirmAssumptions: true,
      });
    } catch (error) {
      // The client has left, so the web needs a record of why nothing changed.
      // A revision conflict has already been recorded by publication.
      await update(projectId, scanId, async (current) => {
        if (current.status !== "candidate_ready" || !current.job) return;
        current.status = "failed";
        current.active = false;
        Object.assign(current.job, {
          status: "failed",
          retryable: false,
          error:
            error instanceof ApiError
              ? error.body
              : {
                  code: "JOB_FAILED",
                  message: "The floor plan could not be saved. Scan again.",
                },
        });
        audit(current, current.accountId, "publish_failed");
      });
    }
  }

  /** The newest scan sent without a review step, which the web reports on. */
  async function latestUnreviewed(projectId: string) {
    const [newest] = (await repository.listScans(projectId))
      .filter((scan) => scan.accepted?.autoPublish)
      .sort((a, b) =>
        b.accepted!.acceptedAt.localeCompare(a.accepted!.acceptedAt),
      );
    return newest ? scanView(newest) : null;
  }

  async function cancel(projectId: string, accountId: string, scanId: string) {
    const scan = await update(projectId, scanId, async (current) => {
      if (current.status === "published")
        throw stateConflict("A published scan cannot be cancelled.");
      if (current.status !== "cancelled") {
        current.status = "cancelled";
        current.active = false;
        if (
          current.job?.status === "queued" ||
          current.job?.status === "running"
        )
          Object.assign(current.job, {
            status: "failed",
            finishedAt: stamp(),
            dispatchPending: false,
            retryable: false,
            error: {
              code: "STALE_JOB",
              message: "The scan was cancelled.",
            },
          });
        audit(current, accountId, "cancelled");
      }
      return current;
    });
    await Promise.all(scan.assets.map(discardStaged));
    return scanView(scan);
  }

  const scanIdOf = (jobId: string) => jobId.replace(/-ingest$/, "");

  async function job(projectId: string, jobId: string) {
    const scan = await repository.getScan({
      projectId,
      scanId: scanIdOf(jobId),
    });
    const current = scan?.job;
    if (!scan?.accepted || !current || current.id !== jobId) return null;
    const { dispatchPending, lastRetryAttempt, retryable, error, ...shown } =
      current;
    void dispatchPending;
    void lastRetryAttempt;
    return {
      ...shown,
      projectId,
      sourceId: scan.accepted.sourceId,
      kind: "roomplan-ingest" as const,
      ...(current.status === "done" && scan.candidate
        ? {
            result: {
              kind: "roomplan-ingest" as const,
              candidateId: scan.candidate.candidateId,
            },
          }
        : {}),
      ...(error ? { error, retryable: retryable ?? false } : {}),
    };
  }

  async function retry(
    projectId: string,
    accountId: string,
    jobId: string,
    failedAttempt: number,
  ) {
    const scan = await update(projectId, scanIdOf(jobId), async (current) => {
      const previous = current.job;
      if (previous?.id !== jobId)
        throw new ApiError(404, "JOB_NOT_FOUND", "Job not found.");
      if (
        previous.lastRetryAttempt !== undefined &&
        failedAttempt <= previous.lastRetryAttempt
      )
        return current;
      requireOpen(current);
      if (
        !current.active ||
        previous.status !== "failed" ||
        !previous.retryable ||
        previous.attempts !== failedAttempt
      )
        throw new ApiError(
          409,
          "JOB_NOT_RETRYABLE",
          "This job attempt cannot be retried.",
        );
      current.job = {
        id: previous.id,
        status: "queued",
        attempts: previous.attempts,
        progress: 0,
        createdAt: previous.createdAt,
        dispatchPending: true,
        lastRetryAttempt: failedAttempt,
      };
      current.status = "queued";
      audit(current, accountId, "retried");
      return current;
    });
    await deps.dispatch(scan);
    return { jobId };
  }

  return {
    readiness,
    intent,
    presign,
    complete,
    ingest,
    ingestCapturedRoom,
    status,
    publish,
    autoPublish,
    latestUnreviewed,
    cancel,
    job,
    retry,
  };
}

export type ScanService = ReturnType<typeof createScanService>;
