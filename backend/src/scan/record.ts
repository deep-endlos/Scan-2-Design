// Staged scan state (collection sd_scans). It stays apart from the project's
// active source, job and floorplan pointers until publication.
import type {
  ErrorBody,
  FloorplanDocument,
  ScanAssetKind,
  ScanCandidate,
  ScanStatus,
  ScanStatusValue,
} from "@scan-design/shared";

export const SCAN_INTENT_TTL_MS = 4 * 60 * 60 * 1000;

export interface ScanAsset {
  assetId: string;
  kind: ScanAssetKind;
  mediaType: string;
  byteLength: number;
  sha256: string;
  uploadKey: string;
  storageKey?: string;
}

export interface ScanJob {
  id: string;
  status: "queued" | "running" | "done" | "failed";
  attempts: number;
  progress: number;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  error?: ErrorBody;
  retryable?: boolean;
  dispatchPending: boolean;
  lastRetryAttempt?: number;
}

export interface ScanRecord {
  id: string;
  projectId: string;
  accountId: string;
  status: Exclude<ScanStatusValue, "expired">;
  /** At most one active scan per project. */
  active: boolean;
  expectedRevision: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  assets: ScanAsset[];
  accepted?: {
    digest: string;
    sourceId: string;
    dtoKey: string;
    dtoSha256: string;
    /** Absent for the ingest contract; the stored file is then its DTO. */
    format?: "captured_room";
    /** Nobody reviews this scan before it becomes the layout. */
    autoPublish?: true;
    acceptedAt: string;
  };
  job?: ScanJob;
  candidate?: ScanCandidate & {
    document: FloorplanDocument;
    evidenceKey: string;
  };
  publication?: {
    floorplanVersionId: string;
    version: number;
    candidateId: string;
  };
  audit: { at: string; accountId: string; action: string }[];
}

/** Expiry is evaluated on read; finished scans keep their status. */
export function scanStatusOf(
  scan: ScanRecord,
  now = Date.now(),
): ScanStatusValue {
  return [
    "capturing",
    "queued",
    "processing",
    "candidate_ready",
    "failed",
  ].includes(scan.status) && Date.parse(scan.expiresAt) <= now
    ? "expired"
    : scan.status;
}

export function scanView(scan: ScanRecord): ScanStatus {
  const status = scanStatusOf(scan);
  const { accepted, job, candidate, publication } = scan;
  return {
    projectId: scan.projectId,
    scanId: scan.id,
    expectedRevision: scan.expectedRevision,
    status,
    expiresAt: scan.expiresAt,
    ...(accepted ? { sourceId: accepted.sourceId } : {}),
    ...(job ? { jobId: job.id, progress: job.progress } : {}),
    ...(candidate
      ? {
          candidate: {
            candidateId: candidate.candidateId,
            ceilingHeightMm: candidate.ceilingHeightMm,
            defaultWallThicknessMm: candidate.defaultWallThicknessMm,
            roomCount: candidate.roomCount,
            wallCount: candidate.wallCount,
            warnings: candidate.warnings,
          },
        }
      : {}),
    ...(job?.error
      ? { error: job.error, retryable: job.retryable ?? false }
      : {}),
    ...(publication
      ? {
          publication: {
            floorplanVersionId: publication.floorplanVersionId,
            version: publication.version,
          },
        }
      : {}),
  };
}
