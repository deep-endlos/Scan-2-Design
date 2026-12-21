import {
  DEFAULT_MAX_UPLOAD_BYTES,
  floorplanVersionMetadataSchema,
  inferSourceKind,
  parseFloorplanDocument,
  uploadMimeTypeSchema,
} from "../../src/contracts/index.js";
import type {
  CalibrateSourceRequest,
  CreateFloorplanVersionRequest,
  CreateProjectRequest,
  ErrorBody,
  ErrorCode,
  FloorplanDocument,
  FloorplanVersion,
  Job,
  JobKind,
  JobPayload,
  JobResult,
  LayerPreview,
  NormalizeSourceRequest,
  PatchProjectRequest,
  PresignSourceRequest,
  Project,
  ProjectDetails,
  ProjectEvent,
  ProjectStatus,
  SourceDetails,
  SourceSummary,
  TransitionProjectRequest,
  ValidateFloorplanRequest,
  VersionValidation,
} from "../../src/contracts/index.js";
import { floorplanFixtures, type FloorplanFixtureName } from "../index.js";
import {
  MOCK_PDF_PAGES,
  MOCK_RASTER_HEIGHT,
  MOCK_RASTER_WIDTH,
} from "./assets.js";
import { inspectMockDxf, normalizeMockDxf } from "./dxf.js";
import { deriveMockRooms, validateMockFloorplan } from "./geometry.js";
import { starterPlan } from "../../src/geometry/index.js";

export interface MockApiOptions {
  origin?: string;
  dxfFixture?: FloorplanFixtureName;
  jobDelayMs?: number;
  failOnce?: readonly JobKind[];
  storage?: Pick<Storage, "getItem" | "setItem">;
  storageKey?: string;
}

export class MockApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ErrorBody,
  ) {
    super(body.message);
  }
}

export function fail(
  status: number,
  code: ErrorCode,
  message: string,
  details?: ErrorBody["details"],
): never {
  throw new MockApiError(status, { code, message, details });
}

interface MockSource {
  summary: SourceSummary;
  expiresAt: string;
  uploadReceived?: boolean;
  rejected?: boolean;
  invalidated?: boolean;
  completionJobId?: string;
  inspected?: ReturnType<typeof inspectMockDxf>;
  pdf?: SourceDetails["pdf"];
  raster?: SourceDetails["raster"];
  scale?: SourceDetails["scale"];
}

interface MockJob {
  record: Job;
  payload: JobPayload;
  recoverTo?: ProjectStatus | undefined;
}

interface Snapshot {
  projects: Project[];
  sources: MockSource[];
  versions: FloorplanVersion[];
  jobs: MockJob[];
  failedOnce: JobKind[];
}

const ACTIVE_JOB_STATUSES = new Set<Job["status"]>(["queued", "running"]);
const EDIT_STATUSES = new Set<ProjectStatus>([
  "layout_review",
  "model_review",
  "validation_failed",
  "ready_for_design",
]);
const UPLOAD_TTL_MS = 300_000;
const STORAGE_PATH = "/__scan-design-mock-storage";
const now = () => new Date().toISOString();
const resourceId = (prefix: string) => `${prefix}_${crypto.randomUUID()}`;

function hasPrefix(bytes: Uint8Array, signature: number[]) {
  return signature.every((value, index) => bytes[index] === value);
}

function verifyUpload(source: MockSource, bytes: Uint8Array) {
  if (bytes.length !== source.summary.sizeBytes) {
    fail(
      422,
      "UPLOAD_SIZE_MISMATCH",
      "Uploaded size differs from the declared size.",
    );
  }
  const text = (length: number) =>
    new TextDecoder().decode(bytes.subarray(0, length));
  switch (source.summary.kind) {
    case "png":
      if (hasPrefix(bytes, [137, 80, 78, 71, 13, 10, 26, 10])) return;
      break;
    case "jpg":
      if (hasPrefix(bytes, [255, 216, 255])) return;
      break;
    case "pdf":
      if (text(5) === "%PDF-") return;
      break;
    case "dxf":
      if (text(22).startsWith("AutoCAD Binary DXF")) {
        fail(415, "DXF_BINARY_NOT_SUPPORTED", "Upload an ASCII DXF.");
      }
      if (/^\s*0\s*[\r\n]+\s*SECTION\b/i.test(text(256))) return;
      break;
  }
  fail(
    415,
    "UNSUPPORTED_FORMAT",
    "Uploaded content does not match the declared type.",
  );
}

function requireStatus(project: Project, ...statuses: ProjectStatus[]) {
  if (!statuses.includes(project.status))
    fail(
      409,
      "INVALID_TRANSITION",
      "This action is unavailable at the current stage.",
    );
}

export class MockState {
  private readonly projects = new Map<string, Project>();
  private readonly sources = new Map<string, MockSource>();
  private readonly jobs = new Map<string, MockJob>();
  private readonly versions = new Map<string, FloorplanVersion>();
  private readonly failedOnce = new Set<JobKind>();
  private readonly listeners = new Set<(event: ProjectEvent) => void>();
  private readonly storageKey: string;
  private readonly fixture: FloorplanDocument;
  readonly origin: string;

  constructor(private readonly options: MockApiOptions) {
    this.origin =
      options.origin ?? globalThis.location?.origin ?? "http://localhost";
    this.fixture = floorplanFixtures[options.dxfFixture ?? "with-columns"];
    this.storageKey = options.storageKey ?? "scan-design-mock-v1";
    const serialized = options.storage?.getItem(this.storageKey);
    if (serialized) {
      const snapshot = JSON.parse(serialized) as Snapshot;
      for (const project of snapshot.projects)
        this.projects.set(project.id, project);
      for (const source of snapshot.sources)
        this.sources.set(source.summary.id, source);
      for (const version of snapshot.versions)
        this.versions.set(version.id, version);
      for (const job of snapshot.jobs) this.jobs.set(job.record.id, job);
      for (const kind of snapshot.failedOnce) this.failedOnce.add(kind);
      for (const job of this.jobs.values()) {
        if (ACTIVE_JOB_STATUSES.has(job.record.status)) this.schedule(job);
      }
    }
  }

  private persist() {
    this.options.storage?.setItem(
      this.storageKey,
      JSON.stringify({
        projects: [...this.projects.values()],
        sources: [...this.sources.values()],
        versions: [...this.versions.values()],
        jobs: [...this.jobs.values()],
        failedOnce: [...this.failedOnce],
      } satisfies Snapshot),
    );
  }

  subscribe(listener: (event: ProjectEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: ProjectEvent) {
    for (const listener of this.listeners) listener(event);
  }

  private setStatus(project: Project, status: ProjectStatus) {
    project.updatedAt = now();
    if (project.status === status) return;
    project.status = status;
    this.emit({ type: "status.changed", projectId: project.id, status });
  }

  project(id: string): Project {
    const project = this.projects.get(id);
    if (!project) fail(404, "PROJECT_NOT_FOUND", "Project was not found.");
    return project;
  }

  details(id: string): ProjectDetails {
    const project = this.project(id);
    const currentSource = project.currentSourceId
      ? this.sources.get(project.currentSourceId)?.summary
      : undefined;
    const currentJob = project.currentJobId
      ? this.jobs.get(project.currentJobId)?.record
      : undefined;
    return { ...project, currentSource, currentJob };
  }

  list(page: number, pageSize: number) {
    const ordered = [...this.projects.values()].sort(
      (a, b) =>
        b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
    );
    const start = (page - 1) * pageSize;
    return {
      items: ordered.slice(start, start + pageSize),
      page,
      pageSize,
      total: ordered.length,
    };
  }

  create(input: CreateProjectRequest): Project {
    const { starter, ...details } = input;
    const date = now();
    const project: Project = {
      ...details,
      id: resourceId("project"),
      source: "upload",
      status: "draft",
      createdAt: date,
      updatedAt: date,
    };
    this.projects.set(project.id, project);
    if (starter) return this.startDrawing(project, starter);
    this.persist();
    return project;
  }

  startDrawing(
    project: Project,
    starter: NonNullable<CreateProjectRequest["starter"]>,
  ): Project {
    if (
      project.source === "draw" &&
      this.listVersions(project).items.some(
        (version) =>
          version.sourceId === project.currentSourceId &&
          version.changeNote === "Draw from " + starter,
      )
    )
      return project;
    requireStatus(project, "draft");
    const sourceId = resourceId("draw");
    this.publish(
      project,
      sourceId,
      starterPlan(starter),
      "system",
      "Draw from " + starter,
    );
    Object.assign(project, {
      source: "draw",
      status: "layout_review",
      currentSourceId: sourceId,
      updatedAt: now(),
    });
    this.persist();
    return project;
  }

  patch(project: Project, patch: PatchProjectRequest): Project {
    if (project.status === "ready_for_design")
      fail(409, "INVALID_TRANSITION", "Project is ready for design.");
    Object.assign(project, patch, { updatedAt: now() });
    this.persist();
    return project;
  }

  presign(project: Project, input: PresignSourceRequest) {
    requireStatus(project, "draft");
    if (input.sizeBytes > DEFAULT_MAX_UPLOAD_BYTES)
      fail(413, "FILE_TOO_LARGE", "File exceeds 50 MiB.");
    const kind = inferSourceKind(input.fileName, input.mimeType);
    if (!kind)
      fail(415, "UNSUPPORTED_FORMAT", "Upload a DXF, PDF, PNG, or JPEG.");
    const sourceId = resourceId("source");
    const expiresAt = new Date(Date.now() + UPLOAD_TTL_MS).toISOString();
    const mimeType = uploadMimeTypeSchema.parse(input.mimeType);
    this.sources.set(sourceId, {
      summary: {
        id: sourceId,
        projectId: project.id,
        kind,
        originalName: input.fileName,
        mimeType,
        sizeBytes: input.sizeBytes,
        createdAt: now(),
      },
      expiresAt,
    });
    this.persist();
    return {
      sourceId,
      uploadUrl: new URL(`${STORAGE_PATH}/uploads/${sourceId}`, this.origin)
        .href,
      headers: { "Content-Type": mimeType },
      expiresAt,
    };
  }

  async putUpload(sourceId: string, request: Request) {
    const source = this.sources.get(sourceId);
    if (
      !source ||
      source.invalidated ||
      Date.parse(source.expiresAt) <= Date.now()
    ) {
      fail(404, "UPLOAD_NOT_FOUND", "Upload reservation has expired.");
    }
    if (source.uploadReceived || source.completionJobId)
      fail(409, "SOURCE_ALREADY_ACTIVE", "Upload already exists.");
    if (request.headers.get("content-type") !== source.summary.mimeType) {
      fail(
        415,
        "UNSUPPORTED_FORMAT",
        "Use the content type supplied with the upload URL.",
      );
    }
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (source.invalidated || source.uploadReceived)
      fail(409, "SOURCE_ALREADY_ACTIVE", "Upload changed during transfer.");
    // Hold only verification results so that wizard sessions can persist without raw file bytes.
    try {
      verifyUpload(source, bytes);
      source.summary.validation = { ok: true, errors: [] };
    } catch (error) {
      if (!(error instanceof MockApiError)) throw error;
      source.summary.validation = { ok: false, errors: [error.body.code] };
    }
    source.uploadReceived = true;
    this.persist();
  }

  source(project: Project, sourceId: string): MockSource {
    const source = this.sources.get(sourceId);
    if (!source || source.summary.projectId !== project.id)
      fail(404, "SOURCE_NOT_FOUND", "Source was not found.");
    return source;
  }

  describeSource(source: MockSource): SourceDetails {
    const underlay = source.raster && {
      url: new URL(
        `${STORAGE_PATH}/rasters/${source.summary.id}?page=${source.raster.derivedFromPdfPage ?? 1}`,
        this.origin,
      ).href,
      expiresAt: new Date(Date.now() + UPLOAD_TTL_MS).toISOString(),
    };
    return {
      ...source.summary,
      dxfInfo: source.inspected?.dxfInfo,
      pdf: source.pdf,
      raster: source.raster,
      scale: source.scale,
      underlay,
    };
  }

  preview(source: MockSource): LayerPreview {
    if (!source.inspected)
      fail(409, "SOURCE_NOT_READY", "DXF preview is not ready.");
    return source.inspected.layerPreview;
  }

  hasRaster(sourceId: string) {
    return Boolean(this.sources.get(sourceId)?.raster);
  }

  private currentSource(project: Project, source: MockSource) {
    if (project.currentSourceId !== source.summary.id)
      fail(409, "SOURCE_NOT_READY", "This is no longer the active source.");
  }

  complete(project: Project, source: MockSource) {
    if (source.completionJobId) {
      this.currentSource(project, source);
      return { jobId: source.completionJobId };
    }
    requireStatus(project, "draft");
    if (
      !source.uploadReceived ||
      source.invalidated ||
      !source.summary.validation
    ) {
      fail(
        409,
        "UPLOAD_NOT_FOUND",
        "Upload the file before completing the source.",
      );
    }
    const error = source.summary.validation.errors[0];
    if (error || source.rejected) {
      source.rejected = true;
      this.persist();
      fail(
        error === "UPLOAD_SIZE_MISMATCH" ? 422 : 415,
        error ?? "UPLOAD_FAILED",
        "Uploaded file did not pass verification.",
      );
    }
    const sourceId = source.summary.id;
    project.currentSourceId = sourceId;
    this.setStatus(project, "source_uploaded");
    const identity = {
      jobId: resourceId("job"),
      projectId: project.id,
      sourceId,
      baseVersion: null,
    };
    const kind = source.summary.kind;
    const payload: JobPayload =
      kind === "pdf"
        ? { ...identity, kind: "pdf-rasterize", page: 1 }
        : {
            ...identity,
            kind: kind === "dxf" ? "dxf-inspect" : "image-inspect",
          };
    source.completionJobId = payload.jobId;
    return this.enqueue(project, payload, "source_uploaded");
  }

  page(project: Project, source: MockSource, page: number) {
    this.currentSource(project, source);
    requireStatus(project, "source_review");
    if (!source.pdf)
      fail(409, "SOURCE_NOT_READY", "PDF page information is not available.");
    if (page > source.pdf.pageCount)
      fail(
        422,
        "PDF_PAGE_OUT_OF_RANGE",
        "Page number exceeds the PDF page count.",
      );
    return this.enqueue(
      project,
      {
        jobId: resourceId("job"),
        kind: "pdf-rasterize",
        projectId: project.id,
        sourceId: source.summary.id,
        page,
        baseVersion: null,
      },
      "source_review",
    );
  }

  normalize(
    project: Project,
    source: MockSource,
    normalize: NormalizeSourceRequest,
  ) {
    this.currentSource(project, source);
    requireStatus(project, "source_review");
    const layers = source.inspected?.dxfInfo.layers;
    if (!layers) fail(409, "SOURCE_NOT_READY", "Inspect the DXF first.");
    if (
      layers.some(({ name }) => !Object.hasOwn(normalize.layerMap, name)) ||
      Object.keys(normalize.layerMap).some(
        (name) => !layers.some((layer) => layer.name === name),
      ) ||
      !Object.values(normalize.layerMap).includes("wall")
    ) {
      fail(
        422,
        "INVALID_REQUEST",
        "Confirm every inspected layer and choose at least one wall layer.",
      );
    }
    return this.enqueue(
      project,
      {
        jobId: resourceId("job"),
        kind: "dxf-normalize",
        projectId: project.id,
        sourceId: source.summary.id,
        normalize,
        baseVersion: null,
      },
      "source_review",
    );
  }

  reset(project: Project) {
    if (project.status === "ready_for_design")
      fail(409, "INVALID_TRANSITION", "Project is ready for design.");
    for (const source of this.sources.values()) {
      if (source.summary.projectId === project.id && !source.completionJobId)
        source.invalidated = true;
    }
    delete project.currentSourceId;
    delete project.currentFloorplanVersionId;
    delete project.currentJobId;
    this.setStatus(project, "draft");
    this.persist();
    return project;
  }

  calibrate(
    project: Project,
    source: MockSource,
    input: CalibrateSourceRequest,
  ): FloorplanVersion {
    this.currentSource(project, source);
    requireStatus(project, "source_review");
    if (!source.raster)
      fail(409, "SOURCE_NOT_READY", "Raster underlay is not ready.");
    const { pointA, pointB, realDistanceMm } = input;
    for (const { x, y } of [pointA, pointB]) {
      if (
        x < 0 ||
        x > source.raster.widthPx ||
        y < 0 ||
        y > source.raster.heightPx
      ) {
        fail(
          422,
          "INVALID_REQUEST",
          "Calibration points must be inside the raster.",
        );
      }
    }
    const scale =
      realDistanceMm / Math.hypot(pointA.x - pointB.x, pointA.y - pointB.y);
    if (!Number.isFinite(scale) || scale <= 0)
      fail(
        422,
        "INVALID_REQUEST",
        "Calibration scale is outside the supported range.",
      );
    source.scale = { mmPerPx: scale, method: "user_two_point" };
    const version = this.publish(
      project,
      source.summary.id,
      {
        schemaVersion: 1,
        units: "mm",
        levels: [
          {
            id: "level_ground",
            name: "Ground Floor",
            index: 0,
            elevationMm: 0,
            ceilingHeightMm: null,
            nodes: [],
            walls: [],
            openings: [],
            rooms: [],
            structural: [],
            underlay: {
              assetKey: source.raster.rasterKey,
              scale,
              origin: { x: 0, y: 0 },
              rotationDeg: 0,
              opacity: 0.6,
            },
          },
        ],
      },
      "system",
    );
    this.setStatus(project, "layout_review");
    this.persist();
    return version;
  }

  private currentVersion(project: Project): FloorplanVersion | undefined {
    return project.currentFloorplanVersionId
      ? this.versions.get(project.currentFloorplanVersionId)
      : undefined;
  }

  floorplan(project: Project): FloorplanVersion {
    const floorplan = this.currentVersion(project);
    if (!floorplan)
      fail(
        404,
        "FLOORPLAN_NOT_FOUND",
        "This project has no current floorplan.",
      );
    return floorplan;
  }

  private expectVersion(project: Project, baseVersion: number) {
    const current = this.currentVersion(project);
    if (current?.version !== baseVersion) {
      fail(
        409,
        "VERSION_CONFLICT",
        "Reload the current version before trying again.",
        { currentVersion: current?.version ?? null },
      );
    }
    return current;
  }

  listVersions(project: Project) {
    const items = [...this.versions.values()]
      .filter(({ projectId }) => projectId === project.id)
      .sort((a, b) => b.version - a.version)
      .map(
        ({
          id,
          projectId,
          sourceId,
          version,
          parentVersionId,
          createdBy,
          changeNote,
          createdAt,
        }) =>
          floorplanVersionMetadataSchema.parse({
            id,
            projectId,
            sourceId,
            version,
            parentVersionId,
            createdBy,
            changeNote,
            createdAt,
          }),
      );
    return { items };
  }

  private publish(
    project: Project,
    sourceId: string,
    document: FloorplanDocument,
    createdBy: FloorplanVersion["createdBy"],
    changeNote?: string,
  ): FloorplanVersion {
    const previous = this.currentVersion(project);
    const latest = this.listVersions(project).items[0];
    const version: FloorplanVersion = {
      id: resourceId("version"),
      projectId: project.id,
      sourceId,
      version: (latest?.version ?? 0) + 1,
      parentVersionId: previous?.id,
      createdBy,
      changeNote,
      createdAt: now(),
      document,
    };
    this.versions.set(version.id, version);
    project.currentFloorplanVersionId = version.id;
    return version;
  }

  save(project: Project, input: CreateFloorplanVersionRequest) {
    const current = this.expectVersion(project, input.baseVersion);
    if (!EDIT_STATUSES.has(project.status))
      fail(
        409,
        "INVALID_TRANSITION",
        "Floorplan is not editable at this stage.",
      );
    const parsed = parseFloorplanDocument(input.document);
    if (!parsed.success)
      fail(
        422,
        parsed.error.code,
        "Floorplan references or fields are invalid.",
      );
    const document = deriveMockRooms(parsed.data, current.document);
    delete project.currentJobId;
    const version = this.publish(
      project,
      current.sourceId,
      document,
      "user",
      input.changeNote,
    );
    this.setStatus(
      project,
      project.status === "layout_review" ? "layout_review" : "model_review",
    );
    this.persist();
    return version;
  }

  validate(project: Project, { baseVersion, stage }: ValidateFloorplanRequest) {
    const version = this.expectVersion(project, baseVersion);
    if (stage === "final")
      requireStatus(
        project,
        "model_review",
        "validation_failed",
        "ready_for_design",
      );
    else
      requireStatus(
        project,
        "layout_review",
        "model_review",
        "validation_failed",
        "ready_for_design",
      );
    const prior = version.validation?.[stage];
    if (prior) return prior;
    const active = project.currentJobId
      ? this.jobs.get(project.currentJobId)
      : undefined;
    if (active && ACTIVE_JOB_STATUSES.has(active.record.status)) {
      if (
        active.payload.kind === "validate" &&
        active.payload.stage === stage &&
        active.payload.baseVersion === baseVersion
      ) {
        return { jobId: active.record.id };
      }
      fail(409, "INVALID_TRANSITION", "Wait for the active job.");
    }
    return this.enqueue(project, {
      jobId: resourceId("job"),
      kind: "validate",
      projectId: project.id,
      sourceId: version.sourceId,
      baseVersion,
      stage,
    });
  }

  transition(project: Project, { to }: TransitionProjectRequest) {
    if (project.status === to) return project;
    requireStatus(
      project,
      to === "model_review" ? "layout_review" : "model_review",
    );
    const stage = to === "model_review" ? "review" : "final";
    const validation = this.floorplan(project).validation?.[stage];
    if (!validation)
      fail(
        409,
        "VALIDATION_REQUIRED",
        "Validate the current floorplan version.",
      );
    if (!validation.report.passed)
      fail(409, "VALIDATION_FAILED", "Resolve blocking validation issues.");
    this.setStatus(project, to);
    this.persist();
    return project;
  }

  job(project: Project, jobId: string): MockJob {
    const job = this.jobs.get(jobId);
    if (!job || job.record.projectId !== project.id)
      fail(404, "JOB_NOT_FOUND", "Job was not found.");
    return job;
  }

  private isCurrent(project: Project, job: MockJob) {
    return (
      project.currentJobId === job.record.id &&
      project.currentSourceId === job.payload.sourceId &&
      (this.currentVersion(project)?.version ?? null) ===
        job.payload.baseVersion
    );
  }

  retry(project: Project, job: MockJob, failedAttempt: number) {
    const { id, kind, projectId, sourceId, attempts, createdAt, status } =
      job.record;
    if (project.currentJobId !== id || project.currentSourceId !== sourceId)
      fail(409, "STALE_JOB", "Job inputs are no longer current.");
    if (
      attempts > failedAttempt ||
      (attempts === failedAttempt && status === "queued")
    )
      return { jobId: id };
    if (!this.isCurrent(project, job))
      fail(409, "STALE_JOB", "Job inputs are no longer current.");
    if (
      attempts !== failedAttempt ||
      status !== "failed" ||
      !job.record.retryable
    ) {
      fail(409, "JOB_NOT_RETRYABLE", "Job cannot be retried.");
    }
    job.record = {
      id,
      kind,
      projectId,
      sourceId,
      attempts,
      createdAt,
      status: "queued",
      progress: 0,
    };
    if (job.recoverTo) this.setStatus(project, "processing");
    this.persist();
    this.schedule(job);
    return { jobId: id };
  }

  private enqueue(
    project: Project,
    payload: JobPayload,
    recoverTo?: ProjectStatus,
  ) {
    const { jobId, projectId, sourceId, kind } = payload;
    const job: MockJob = {
      payload,
      recoverTo,
      record: {
        id: jobId,
        projectId,
        sourceId,
        kind,
        status: "queued",
        progress: 0,
        attempts: 0,
        createdAt: now(),
      },
    };
    this.jobs.set(jobId, job);
    project.currentJobId = jobId;
    if (recoverTo) this.setStatus(project, "processing");
    this.persist();
    this.emit({ type: "job.progress", projectId, jobId, progress: 0 });
    this.schedule(job);
    return { jobId };
  }

  private schedule(job: MockJob) {
    const interval = this.options.jobDelayMs ?? 60;
    setTimeout(() => {
      const { record } = job;
      if (!ACTIVE_JOB_STATUSES.has(record.status)) return;
      if (record.status === "queued") {
        job.record = {
          ...record,
          status: "running",
          progress: 50,
          attempts: record.attempts + 1,
          startedAt: now(),
        };
        this.persist();
        this.emit({
          type: "job.progress",
          projectId: record.projectId,
          jobId: record.id,
          progress: 50,
        });
      }
      setTimeout(() => this.finish(job), interval);
    }, interval);
  }

  private finish(job: MockJob) {
    const { record, payload } = job;
    if (record.status !== "running") return;
    const project = this.project(record.projectId);
    const current = this.isCurrent(project, job);
    try {
      if (!current) fail(409, "STALE_JOB", "Job inputs are no longer current.");
      if (
        this.options.failOnce?.includes(payload.kind) &&
        !this.failedOnce.has(payload.kind)
      ) {
        this.failedOnce.add(payload.kind);
        fail(503, "JOB_FAILED", "An injected mock worker failure occurred.");
      }
      const result = this.process(project, payload);
      job.record = {
        ...record,
        status: "done",
        progress: 100,
        finishedAt: now(),
        result,
      };
      this.persist();
      this.emit({ type: "job.done", projectId: project.id, jobId: record.id });
    } catch (error) {
      const body: ErrorBody =
        error instanceof MockApiError
          ? error.body
          : { code: "INTERNAL_ERROR", message: "Mock worker failed." };
      job.record = {
        ...record,
        status: "failed",
        error: body,
        retryable: current,
        finishedAt: now(),
      };
      if (current && job.recoverTo) this.setStatus(project, job.recoverTo);
      this.persist();
      this.emit({
        type: "job.failed",
        projectId: project.id,
        jobId: record.id,
      });
    }
  }

  private process(project: Project, payload: JobPayload): JobResult {
    const source = this.source(project, payload.sourceId);
    switch (payload.kind) {
      case "cad-process":
        throw new MockApiError(501, {
          code: "NOT_IMPLEMENTED",
          message: "CAD V2 requires the real worker.",
        });
      case "dxf-inspect":
        source.inspected = inspectMockDxf(this.fixture, payload.sourceId);
        this.setStatus(project, "source_review");
        return { kind: payload.kind, ...source.inspected };
      case "image-inspect":
      case "pdf-rasterize": {
        const page =
          payload.kind === "pdf-rasterize" ? payload.page : undefined;
        source.raster = {
          widthPx: MOCK_RASTER_WIDTH,
          heightPx: MOCK_RASTER_HEIGHT,
          derivedFromPdfPage: page,
          rasterKey: `${payload.sourceId}/raster-${page ?? 1}.png`,
        };
        this.setStatus(project, "source_review");
        if (payload.kind === "image-inspect")
          return { kind: payload.kind, raster: source.raster };
        source.pdf = { pageCount: MOCK_PDF_PAGES };
        return { kind: payload.kind, pdf: source.pdf, raster: source.raster };
      }
      case "dxf-normalize": {
        const { document, normalizationReport } = normalizeMockDxf(
          this.fixture,
          payload.normalize,
        );
        if (source.inspected) {
          source.inspected.dxfInfo.units = payload.normalize.units;
          source.inspected.dxfInfo.unitSource = "user";
        }
        const published = this.publish(
          project,
          payload.sourceId,
          document,
          "system",
        );
        this.setStatus(project, "layout_review");
        return {
          kind: payload.kind,
          floorplanVersionId: published.id,
          version: published.version,
          normalizationReport,
        };
      }
      case "validate": {
        const { stage, baseVersion } = payload;
        const version = this.expectVersion(project, baseVersion);
        const report = validateMockFloorplan(version.document, stage);
        const validation: VersionValidation = {
          floorplanVersionId: version.id,
          version: baseVersion,
          stage,
          report,
          createdAt: now(),
        };
        version.validation = { ...version.validation, [stage]: validation };
        if (stage === "final" && !report.passed)
          this.setStatus(project, "validation_failed");
        return { kind: payload.kind, validation };
      }
      case "source-validate":
        return {
          kind: payload.kind,
          validation: source.summary.validation ?? {
            ok: false,
            errors: ["UPLOAD_NOT_FOUND"],
          },
        };
    }
  }
}

export const mockUploadPath = `${STORAGE_PATH}/uploads/:sourceId`;
export const mockRasterPath = `${STORAGE_PATH}/rasters/:sourceId`;
