import type { ErrorBody } from "./errors.js";
import type { CadArtifactIdentity, CadRegistration } from "./cad-engine.js";
import type { CadEditableDraft } from "./cad-v3-draft.js";
import type {
  CadStoredEvidence,
  CadV3ExtractReview,
  CadV3ExtractSuccess,
} from "./cad-v3-publication.js";
import type { FloorplanDocument } from "./floorplan.js";
import type {
  Job,
  JobKind,
  JobPayload,
  JobResultFor,
  NormalizationReport,
} from "./jobs.js";
import type {
  FloorplanVersion,
  FloorplanVersionMetadata,
  Project,
} from "./projects.js";
import type {
  DxfInfo,
  LayerPreview,
  PdfInfo,
  RasterInfo,
  RasterScale,
  SourceSummary,
  SourceValidation,
} from "./source.js";
import type { ValidationStage, VersionValidation } from "./validation.js";

export interface ProjectScope {
  projectId: string;
}

export interface SourceScope extends ProjectScope {
  sourceId: string;
}

export interface SourceRecord {
  summary: SourceSummary;
  uploadKey: string;
  expiresAt: string;
  verified?: {
    storageKey: string;
    sha256: string;
    validation: SourceValidation & { ok: true };
    cadArtifact?: Extract<CadArtifactIdentity, { sourceKind: "dxf" }>;
  };
  dxfInfo?: DxfInfo;
  layerPreview?: LayerPreview;
  pdf?: PdfInfo;
  raster?: RasterInfo;
  scale?: RasterScale;
}

export interface StoredJob {
  job: Job;
  payload: JobPayload;
}

export interface ProjectRepository {
  getProject(scope: ProjectScope): Promise<Project | null>;
  getSource(scope: SourceScope): Promise<SourceRecord | null>;
  getCurrentFloorplan(scope: ProjectScope): Promise<FloorplanVersion | null>;
  getFloorplanVersion(
    scope: ProjectScope & { version: number },
  ): Promise<FloorplanVersion | null>;
  getJob(scope: ProjectScope & { jobId: string }): Promise<StoredJob | null>;
}

export interface FloorplanPublication {
  document: FloorplanDocument;
  createdBy: FloorplanVersionMetadata["createdBy"];
  changeNote?: string;
}

export type Publication<T> =
  | { outcome: "published" | "already_published"; value: T }
  | { outcome: "stale" };

export interface SaveFloorplanInput extends SourceScope, FloorplanPublication {
  baseVersion: number;
  confirmCadDimensions?: boolean;
}

export interface CalibrateFloorplanInput
  extends SourceScope, FloorplanPublication {
  baseVersion: null;
  scale: RasterScale;
  rasterKey: string;
}

export interface SaveCadDraftInput extends SourceScope {
  baseVersion: number;
  draft: CadEditableDraft;
  changeNote?: string;
}

export interface CadPublicationRepository {
  saveCadDraft(
    input: SaveCadDraftInput,
  ): Promise<Publication<FloorplanVersion>>;
  getCadExtractionTrace(
    scope: SourceScope & { floorplanVersionId: string },
  ): Promise<CadStoredEvidence | null>;
}

export interface FloorplanRepository extends ProjectRepository {
  saveFloorplan(
    input: SaveFloorplanInput,
  ): Promise<Publication<FloorplanVersion>>;
  calibrateFloorplan(
    input: CalibrateFloorplanInput,
  ): Promise<Publication<FloorplanVersion>>;
}

export type WorkerResult =
  | Exclude<JobResultFor<JobKind>, { kind: "dxf-normalize" | "cad-process" }>
  | {
      kind: "cad-process";
      outcome: Extract<
        JobResultFor<"cad-process">["outcome"],
        { status: "review_required" }
      >;
    }
  | {
      kind: "cad-process";
      publication: CadV3ExtractSuccess | CadV3ExtractReview;
    }
  | {
      kind: "cad-process";
      floorplan: FloorplanPublication;
      registration: CadRegistration;
      importedForRepair?: true;
    }
  | {
      kind: "dxf-normalize";
      floorplan: FloorplanPublication;
      normalizationReport: NormalizationReport;
    };

export interface JobAttempt {
  payload: JobPayload;
  attempt: number;
}

export interface WorkerRepository extends ProjectRepository {
  claimJob(
    payload: JobPayload,
    expectedAttempt?: number,
  ): Promise<JobAttempt | null>;
  updateProgress(attempt: JobAttempt, progress: number): Promise<boolean>;
  // Publish result, current pointers, status and job completion in one conditional write boundary.
  publishJob(
    attempt: JobAttempt,
    result: WorkerResult,
  ): Promise<Publication<Job>>;
  failJob(
    attempt: JobAttempt,
    error: ErrorBody,
    retryable: boolean,
  ): Promise<Publication<Job>>;
}

export interface ValidationRepository {
  getValidation(
    scope: ProjectScope & {
      floorplanVersionId: string;
      stage: ValidationStage;
    },
  ): Promise<VersionValidation | null>;
}

export interface SourceObjectStorage {
  readObject(key: string): Promise<ReadableStream<Uint8Array>>;
  writeDerivedObject(input: {
    key: string;
    contentType: string;
    bytes: Uint8Array;
  }): Promise<void>;
}

export interface JobQueue {
  enqueue(payload: JobPayload): Promise<void>;
}
