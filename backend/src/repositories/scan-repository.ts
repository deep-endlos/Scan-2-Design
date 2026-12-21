import { derivativeKey } from "../storage/upload.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  cadStoredEvidenceSchema,
  floorplanVersionSchema,
  jobResultSchema,
  parseFloorplanDocument,
  projectCadDraft,
} from "@scan-design/shared";
import type {
  CalibrateFloorplanInput,
  CadPublicationRepository,
  CadPublishedDraft,
  CreateProjectRequest,
  ErrorBody,
  FloorplanPublication,
  FloorplanRepository,
  FloorplanVersion,
  FloorplanVersionMetadata,
  Job,
  JobAttempt,
  JobPayload,
  JobResult,
  NormalizeSourceRequest,
  PatchProjectRequest,
  Project,
  ProjectDetails,
  ProjectEvent,
  ProjectStatus,
  Publication,
  SaveFloorplanInput,
  SaveCadDraftInput,
  SourceRecord,
  SourceScope,
  TransitionProjectRequest,
  ValidationRepository,
  ValidationStage,
  VersionValidation,
  WorkerRepository,
  WorkerResult,
} from "@scan-design/shared";
import { ApiError, conflict, invalidTransition } from "../api/errors.js";
import { canTransition } from "../api/transitions.js";
import { scanStatusOf } from "../scan/record.js";
import { emit } from "../queues/events.js";
import type { ProjectEvents } from "../queues/events.js";
import type {
  Database,
  DataSession,
  JobRecord,
  ProjectRecord,
} from "./database.js";
import {
  assertCad3DDependencies,
  buildCadEvidence,
  cadImportChecks,
  prepareCadDraftEdit,
  validateCadPublication,
} from "./cad-publication.js";
import { completeCadValidation } from "./cad-validation.js";

type NewSourceJob =
  | { kind: "dxf-normalize"; normalize: NormalizeSourceRequest }
  | Pick<
      Extract<JobPayload, { kind: "cad-process" }>,
      "kind" | "overrides" | "editableDraft" | "engine"
    >
  | { kind: "pdf-rasterize"; page: number };
type RequestResult<T> = { project: Project; value: T };
type TransactionAction<T> = (
  db: DataSession,
  record: ProjectRecord,
) => Promise<RequestResult<T>>;
const stale = { outcome: "stale" } as const;
const now = () => new Date().toISOString();

function requireTransition(status: ProjectStatus | null): ProjectStatus {
  if (!status) throw invalidTransition();
  return status;
}

export async function currentVersion(db: DataSession, project: Project) {
  if (!project.currentFloorplanVersionId) return null;
  return db.get("floorplan_versions", {
    _id: project.currentFloorplanVersionId,
    projectId: project.id,
  });
}

export function reportId(floorplanVersionId: string, stage: ValidationStage) {
  return floorplanVersionId + "-" + stage;
}

async function putJob(db: DataSession, record: JobRecord) {
  const { job } = record;
  await db.put(
    "jobs",
    job.id,
    {
      projectId: job.projectId,
      active: job.status === "queued" || job.status === "running",
    },
    record,
  );
}

function jobBase(job: Job) {
  const {
    id,
    projectId,
    sourceId,
    kind,
    createdAt,
    attempts,
    progress,
    startedAt,
  } = job;
  return {
    id,
    projectId,
    sourceId,
    kind,
    createdAt,
    attempts,
    progress,
    ...(startedAt ? { startedAt } : {}),
  };
}

async function newJob(db: DataSession, payload: JobPayload, initial = false) {
  const job: Job = {
    id: payload.jobId,
    sourceId: payload.sourceId,
    projectId: payload.projectId,
    kind: payload.kind,
    createdAt: now(),
    attempts: 0,
    status: "queued",
    progress: 0,
  };
  const record = { job, payload, dispatchPending: true, initial };
  await putJob(db, record);
  return record;
}

async function matchingJob(
  db: DataSession,
  project: Project,
  payload: JobPayload,
) {
  const stored = await db.get("jobs", {
    _id: payload.jobId,
    projectId: project.id,
  });
  if (!stored || !isDeepStrictEqual(stored.payload, payload)) return null;
  const version = await currentVersion(db, project);
  return {
    stored,
    version,
    active:
      project.currentSourceId === payload.sourceId &&
      project.currentJobId === payload.jobId &&
      (version?.version ?? null) === payload.baseVersion,
  };
}

export async function insertVersion(
  db: DataSession,
  record: ProjectRecord,
  sourceId: string,
  publication: FloorplanPublication,
  parent: FloorplanVersion | null,
  cad?: FloorplanVersion["cad"],
  cadV3?: CadPublishedDraft,
  id = randomUUID(),
) {
  const parsed = parseFloorplanDocument(publication.document);
  if (!parsed.success)
    throw new ApiError(
      422,
      parsed.error.code,
      "The floorplan failed integrity checks.",
    );
  const version: FloorplanVersion = {
    createdBy: publication.createdBy,
    ...(publication.changeNote ? { changeNote: publication.changeNote } : {}),
    document: parsed.data,
    ...(cad ? { cad } : {}),
    ...(cadV3 ? { cadV3 } : {}),
    id,
    projectId: record.project.id,
    sourceId,
    version: record.sequence + 1,
    createdAt: now(),
    ...(parent ? { parentVersionId: parent.id } : {}),
  };
  floorplanVersionSchema.parse(version);
  await db.put(
    "floorplan_versions",
    version.id,
    { projectId: version.projectId, version: version.version },
    version,
  );
  record.sequence = version.version;
  return version;
}

import { starterPlan } from "@scan-design/shared/geometry";

async function initializeDrawing(
  db: DataSession,
  record: ProjectRecord,
  starter: NonNullable<CreateProjectRequest["starter"]>,
): Promise<Project> {
  const sourceId = "draw_" + randomUUID();
  const version = await insertVersion(
    db,
    record,
    sourceId,
    {
      document: starterPlan(starter),
      createdBy: "system",
      changeNote: "Draw from " + starter,
    },
    null,
  );
  record.drawStarter = starter;
  return {
    ...record.project,
    source: "draw",
    status: "layout_review",
    currentSourceId: sourceId,
    currentFloorplanVersionId: version.id,
  };
}

export class ScanRepository
  implements
    CadPublicationRepository,
    FloorplanRepository,
    ValidationRepository,
    WorkerRepository
{
  constructor(
    private readonly db: Database,
    private readonly events: ProjectEvents,
  ) {}

  /** Serializes work that must not interleave with other project writes. */
  withProjectLock<T>(
    projectId: string,
    action: TransactionAction<T>,
  ): Promise<T> {
    return this.change(projectId, action);
  }

  getScan({ projectId, scanId }: { projectId: string; scanId: string }) {
    return this.db.get("scans", { _id: scanId, projectId });
  }

  listActiveScans() {
    return this.db.list("scans", { active: true });
  }

  publishEvent(event: ProjectEvent) {
    return emit(this.events, event);
  }

  private async change<T>(
    projectId: string,
    action: TransactionAction<T>,
  ): Promise<T> {
    const result = await this.db.transaction(projectId, async (db) => {
      const record = await db.get("projects", { _id: projectId });
      if (!record)
        throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found.");
      const { project, value } = await action(db, record);
      if (record.project !== project) project.updatedAt = now();
      await db.put(
        "projects",
        projectId,
        { createdAt: project.createdAt },
        { ...record, project },
      );
      return {
        value,
        status:
          project.status !== record.project.status ? project.status : undefined,
      };
    });
    if (result.status)
      await emit(this.events, {
        type: "status.changed",
        projectId,
        status: result.status,
      });
    return result.value;
  }

  async createProject(input: CreateProjectRequest, ownerAccountId?: string) {
    const { starter, ...details } = input;
    const project: Project = {
      ...details,
      id: randomUUID(),
      source: "upload",
      status: "draft",
      createdAt: now(),
      updatedAt: now(),
    };
    if (starter) {
      return this.db.transaction(project.id, async (db) => {
        const record: ProjectRecord = { project, sequence: 0, ownerAccountId };
        record.project = await initializeDrawing(db, record, starter);
        await db.put(
          "projects",
          project.id,
          { createdAt: project.createdAt },
          record,
        );
        return record.project;
      });
    }
    await this.db.put(
      "projects",
      project.id,
      { createdAt: project.createdAt },
      { project, sequence: 0, ownerAccountId },
    );
    return project;
  }

  startDrawing(
    projectId: string,
    starter: NonNullable<CreateProjectRequest["starter"]>,
  ) {
    return this.change(projectId, async (db, record) => {
      const { project } = record;
      if (
        project.source === "draw" &&
        project.currentSourceId &&
        record.drawStarter === starter
      )
        return { project, value: project };
      if (
        project.status !== "draft" ||
        project.currentSourceId ||
        project.currentFloorplanVersionId ||
        project.currentJobId
      )
        throw invalidTransition("This project already has a layout.");
      const [scan] = await db.list("scans", { projectId, active: true });
      if (scan && scanStatusOf(scan) !== "expired")
        throw new ApiError(
          409,
          "SCAN_STATE_CONFLICT",
          "A house scan is in progress for this project.",
        );
      // A staged upload can be abandoned while the project is still a draft.
      // Its later completion is fenced by the pending source pointer.
      delete record.pendingSourceId;
      const updated = await initializeDrawing(db, record, starter);
      return { project: updated, value: updated };
    });
  }

  async listProjects(
    page: number,
    pageSize: number,
    ownerAccountId?: string | null,
    withoutLayout = false,
  ) {
    const offset = (page - 1) * pageSize;
    const owned =
      ownerAccountId === undefined
        ? {}
        : {
            ownerAccountId: ownerAccountId ?? { $exists: false as const },
          };
    // Null also matches an absent field.
    const scope = withoutLayout
      ? { ...owned, currentSourceId: null, currentFloorplanVersionId: null }
      : owned;
    const [rows, total] = await Promise.all([
      Number.isSafeInteger(offset)
        ? this.db.list("projects", scope, {
            offset,
            limit: pageSize,
            order: "createdAt",
          })
        : [],
      this.db.count("projects", scope),
    ]);
    return { items: rows.map((row) => row.project), page, pageSize, total };
  }

  listScans(projectId: string) {
    return this.db.list("scans", { projectId });
  }

  async getProject({
    projectId,
    ownerAccountId,
  }: {
    projectId: string;
    ownerAccountId?: string | null;
  }) {
    return (
      (
        await this.db.get("projects", {
          _id: projectId,
          ...(ownerAccountId === undefined
            ? {}
            : {
                ownerAccountId: ownerAccountId ?? { $exists: false as const },
              }),
        })
      )?.project ?? null
    );
  }

  async getDetails(project: Project): Promise<ProjectDetails> {
    const projectId = project.id;
    const [source, job] = await Promise.all([
      project.currentSourceId && project.source === "upload"
        ? this.getSource({ projectId, sourceId: project.currentSourceId })
        : null,
      project.currentJobId
        ? this.getJob({ projectId, jobId: project.currentJobId })
        : null,
    ]);
    return {
      ...project,
      ...(source ? { currentSource: source.summary } : {}),
      ...(job ? { currentJob: job.job } : {}),
    };
  }

  patchProject(projectId: string, patch: PatchProjectRequest) {
    return this.change(projectId, async (_db, { project }) => {
      if (project.status === "ready_for_design") throw invalidTransition();
      const updated = { ...project, ...patch };
      return { project: updated, value: updated };
    });
  }

  getSource({ projectId, sourceId }: SourceScope) {
    return this.db.get("sources", { _id: sourceId, projectId });
  }

  getJob({ projectId, jobId }: { projectId: string; jobId: string }) {
    return this.db.get("jobs", { _id: jobId, projectId });
  }

  async getCurrentFloorplan({ projectId }: { projectId: string }) {
    const project = await this.getProject({ projectId });
    const version = project ? await currentVersion(this.db, project) : null;
    return version ? this.withReports(version) : null;
  }

  async getFloorplanVersion({
    projectId,
    version,
  }: {
    projectId: string;
    version: number;
  }) {
    const row = await this.db.get("floorplan_versions", { projectId, version });
    return row ? this.withReports(row) : null;
  }

  async listVersions(projectId: string): Promise<FloorplanVersionMetadata[]> {
    const rows = await this.db.list(
      "floorplan_versions",
      { projectId },
      { order: "version" },
    );
    return rows.map(
      ({
        id,
        projectId,
        sourceId,
        version,
        parentVersionId,
        createdBy,
        createdAt,
        changeNote,
      }) => ({
        id,
        projectId,
        sourceId,
        version,
        parentVersionId,
        createdBy,
        createdAt,
        changeNote,
      }),
    );
  }

  getValidation({
    projectId,
    floorplanVersionId,
    stage,
  }: {
    projectId: string;
    floorplanVersionId: string;
    stage: ValidationStage;
  }) {
    return this.db.get("validation_reports", {
      _id: reportId(floorplanVersionId, stage),
      projectId,
    });
  }

  private async withReports(version: FloorplanVersion) {
    const [review, final] = await Promise.all(
      (["review", "final"] as const).map((stage) =>
        this.getValidation({
          projectId: version.projectId,
          floorplanVersionId: version.id,
          stage,
        }),
      ),
    );
    if (!review && !final) return version;
    return {
      ...version,
      validation: {
        ...(review ? { review } : {}),
        ...(final ? { final } : {}),
      },
    };
  }

  reserveSource(source: SourceRecord) {
    const { id, projectId } = source.summary;
    return this.change(projectId, async (db, record) => {
      if (record.project.status !== "draft")
        throw new ApiError(
          409,
          "SOURCE_ALREADY_ACTIVE",
          "Reset the active source first.",
        );
      await db.put("sources", id, { projectId }, source);
      record.pendingSourceId = id;
      return { project: record.project, value: source };
    });
  }

  async existingUploadJob(scope: SourceScope) {
    const project = await this.getProject(scope);
    if (project?.currentSourceId !== scope.sourceId) return null;
    return this.getJob({ ...scope, jobId: scope.sourceId + "-inspect" });
  }

  completeSource(
    scope: SourceScope,
    verified: NonNullable<SourceRecord["verified"]>,
    engine?: "v3",
  ) {
    const { projectId, sourceId } = scope;
    return this.change(projectId, async (db, record) => {
      const { project } = record;
      const jobId = sourceId + "-inspect";
      if (project.currentSourceId === sourceId) {
        const existing = await db.get("jobs", { _id: jobId, projectId });
        if (existing) return { project, value: existing };
      }
      if (record.pendingSourceId !== sourceId || project.status !== "draft")
        throw new ApiError(
          409,
          "SOURCE_ALREADY_ACTIVE",
          "This upload reservation is no longer active.",
        );
      const source = await db.get("sources", { _id: sourceId, projectId });
      if (!source || Date.parse(source.expiresAt) <= Date.now())
        throw new ApiError(
          409,
          "UPLOAD_FAILED",
          "The upload reservation expired. Request a new upload.",
        );
      const status = requireTransition(
        canTransition(project, null, null, {
          event: "upload_verified",
          validation: verified.validation,
        }),
      );
      const uploaded = {
        ...project,
        currentSourceId: sourceId,
        currentJobId: jobId,
        status,
      };
      const identity = { jobId, projectId, sourceId, baseVersion: null };
      const payload: JobPayload =
        source.summary.kind === "pdf"
          ? { ...identity, kind: "pdf-rasterize", page: 1 }
          : verified.cadArtifact ||
              source.summary.kind === "dwg" ||
              (source.summary.kind === "dxf" && engine === "v3")
            ? {
                ...identity,
                kind: "cad-process",
                ...(engine ? { engine } : {}),
              }
            : {
                ...identity,
                kind:
                  source.summary.kind === "dxf"
                    ? "dxf-inspect"
                    : "image-inspect",
              };
      const value = await newJob(db, payload, true);
      await db.put(
        "sources",
        sourceId,
        { projectId },
        {
          ...source,
          verified,
          summary: { ...source.summary, validation: verified.validation },
        },
      );
      delete record.pendingSourceId;
      return {
        project: {
          ...uploaded,
          status: requireTransition(
            canTransition(uploaded, null, null, {
              event: "job_enqueued",
              initial: true,
            }),
          ),
        },
        value,
      };
    });
  }

  queueSourceJob(
    scope: SourceScope,
    request: NewSourceJob,
    rejectVersionId?: string,
  ) {
    const { projectId, sourceId } = scope;
    return this.change<JobRecord>(projectId, async (db, { project }) => {
      const source = await db.get("sources", { _id: sourceId, projectId });
      if (!source)
        throw new ApiError(404, "SOURCE_NOT_FOUND", "Source not found.");
      if (
        project.currentSourceId !== sourceId ||
        !source.verified ||
        (project.currentFloorplanVersionId &&
          project.currentFloorplanVersionId !== rejectVersionId)
      )
        throw new ApiError(
          409,
          "SOURCE_NOT_READY",
          "The current source is unavailable for processing.",
        );
      if (request.kind === "pdf-rasterize") {
        if (!source.pdf)
          throw new ApiError(
            409,
            "SOURCE_NOT_READY",
            "Inspect a PDF before selecting its page.",
          );
        if (request.page > source.pdf.pageCount)
          throw new ApiError(
            400,
            "PDF_PAGE_OUT_OF_RANGE",
            "This PDF does not contain that page.",
          );
      } else if (request.kind === "cad-process") {
        if (
          (source.summary.kind === "dwg" || source.verified.derivativeKey) &&
          request.engine !== "v3"
        )
          throw new ApiError(
            415,
            "UNSUPPORTED_FORMAT",
            "Converted drawings require CAD V3.",
          );
        if (!source.verified.cadArtifact)
          throw new ApiError(
            409,
            "SOURCE_NOT_READY",
            "A verified CAD artifact is unavailable.",
          );
      } else {
        if (!source.dxfInfo)
          throw new ApiError(
            409,
            "SOURCE_NOT_READY",
            "Inspect a DXF before normalizing.",
          );
        const { layerMap } = request.normalize;
        const layers = new Set(
          source.dxfInfo.layers.map((layer) => layer.name),
        );
        if (
          layers.size !== Object.keys(layerMap).length ||
          Object.keys(layerMap).some((layer) => !layers.has(layer)) ||
          !Object.values(layerMap).includes("wall")
        )
          throw new ApiError(
            400,
            "INVALID_REQUEST",
            "Map each inspected layer and select at least one wall layer.",
          );
      }
      const previous = project.currentJobId
        ? await db.get("jobs", { _id: project.currentJobId, projectId })
        : null;
      const payload: JobPayload = {
        ...request,
        sourceId,
        projectId,
        baseVersion: null,
        jobId: randomUUID(),
      };
      if (rejectVersionId) {
        const version = await currentVersion(db, project);
        const traceId = version?.cadV3?.traceRef.floorplanVersionId;
        const evidence =
          traceId &&
          (await db.get("cad_extraction_evidence", {
            _id: traceId,
            projectId,
          }));
        if (
          request.kind !== "cad-process" ||
          request.engine !== "v3" ||
          version?.id !== rejectVersionId ||
          !evidence ||
          !["geometry", "confirmed"].includes(evidence.trace.strategy ?? "")
        )
          throw new ApiError(
            409,
            "SOURCE_NOT_READY",
            "The current assisted draft changed.",
          );
        const status = requireTransition(
          canTransition(project, version, null, {
            event: "reject_cad_recognition",
          }),
        );
        const value = await newJob(db, payload);
        const updated = { ...project, status, currentJobId: value.job.id };
        delete updated.currentFloorplanVersionId;
        return { project: updated, value };
      }
      if (
        previous &&
        (previous.job.status === "queued" ||
          previous.job.status === "running") &&
        isDeepStrictEqual(previous.payload, {
          ...payload,
          jobId: previous.job.id,
        })
      )
        return { project, value: previous };

      if (request.kind === "cad-process" && request.editableDraft) {
        const previousResult =
          previous?.job.status === "done" ? previous.job.result : undefined;
        if (
          previous?.job.sourceId !== sourceId ||
          previousResult?.kind !== "cad-process" ||
          previousResult.outcome.status !== "review_required" ||
          !previousResult.outcome.reasons.includes("INCOMPLETE_TOPOLOGY")
        )
          throw new ApiError(
            409,
            "SOURCE_NOT_READY",
            "Run extraction before opening an incomplete layout for repair.",
          );
      }

      const status = requireTransition(
        canTransition(project, null, null, {
          event: "job_enqueued",
          initial: false,
        }),
      );
      const value = await newJob(db, payload);
      return {
        project: { ...project, status, currentJobId: value.job.id },
        value,
      };
    });
  }

  resetSource(projectId: string) {
    return this.change(projectId, async (_db, record) => {
      const { project } = record;
      const status = requireTransition(
        canTransition(project, null, null, { event: "reset" }),
      );
      const updated = { ...project, source: "upload" as const, status };
      delete updated.currentSourceId;
      delete updated.currentJobId;
      delete updated.currentFloorplanVersionId;
      delete record.pendingSourceId;
      delete record.drawStarter;
      return { project: updated, value: updated };
    });
  }

  startCadTrace(
    { projectId, sourceId }: SourceScope,
    jobId: string,
    measurement: NonNullable<
      FloorplanVersion["cad"]
    >["registration"]["measurement"],
  ): Promise<Publication<FloorplanVersion>> {
    return this.change<Publication<FloorplanVersion>>(
      projectId,
      async (db, record) => {
        const { project } = record;
        const source = await db.get("sources", { _id: sourceId, projectId });
        const artifact = source?.verified?.cadArtifact;
        if (
          !artifact ||
          project.status !== "source_review" ||
          project.currentSourceId !== sourceId ||
          project.currentJobId !== jobId ||
          project.currentFloorplanVersionId
        )
          return { project, value: stale };
        // A user trace is a new manual version. Never manufacture an engine trace.
        const value = await insertVersion(
          db,
          record,
          sourceId,
          {
            createdBy: "user",
            changeNote: "Started manual CAD trace",
            document: {
              schemaVersion: 1,
              units: "mm",
              levels: [
                {
                  id: "level_" + randomUUID(),
                  name: "Ground Floor",
                  index: 0,
                  elevationMm: 0,
                  ceilingHeightMm: null,
                  nodes: [],
                  walls: [],
                  rooms: [],
                  structural: [],
                  openings: [],
                },
              ],
            },
          },
          null,
          {
            registration: {
              sourceId,
              dxfSha256: artifact.sha256,
              space: "model",
              measurement,
            },
            dimensionsConfirmed: true,
          },
        );
        const updated = { ...project, currentFloorplanVersionId: value.id };
        delete updated.currentJobId;
        updated.status = requireTransition(
          canTransition(updated, value, null, { event: "initial_floorplan" }),
        );
        return { project: updated, value: { outcome: "published", value } };
      },
    );
  }

  calibrateFloorplan(
    input: CalibrateFloorplanInput,
  ): Promise<Publication<FloorplanVersion>> {
    return this.change<Publication<FloorplanVersion>>(
      input.projectId,
      async (db, record) => {
        const { project } = record;
        const { sourceId, scale, rasterKey, document, createdBy, changeNote } =
          input;
        const source = await db.get("sources", {
          _id: sourceId,
          projectId: project.id,
        });
        if (
          project.currentSourceId !== sourceId ||
          source?.raster?.rasterKey !== rasterKey ||
          project.status !== "source_review" ||
          project.currentFloorplanVersionId
        )
          return { project, value: stale };
        const value = await insertVersion(
          db,
          record,
          sourceId,
          { document, createdBy, changeNote },
          null,
        );
        const updated = { ...project, currentFloorplanVersionId: value.id };
        delete updated.currentJobId;
        updated.status = requireTransition(
          canTransition(updated, value, null, { event: "initial_floorplan" }),
        );
        await db.put(
          "sources",
          sourceId,
          { projectId: project.id },
          { ...source, scale },
        );
        return { project: updated, value: { outcome: "published", value } };
      },
    );
  }

  saveFloorplan(
    input: SaveFloorplanInput,
  ): Promise<Publication<FloorplanVersion>> {
    return this.change<Publication<FloorplanVersion>>(
      input.projectId,
      async (db, record) => {
        const { project } = record;
        const current = await currentVersion(db, project);
        if (
          !current ||
          current.version !== input.baseVersion ||
          current.sourceId !== input.sourceId
        )
          throw conflict(current?.version ?? null);
        if (current.cadV3)
          throw new ApiError(
            422,
            "CAD_V3_INVALID_DRAFT",
            "Use the CAD V3 draft save contract for this version.",
          );
        const { document, createdBy, changeNote } = input;
        if (input.confirmCadDimensions && !current.cad)
          throw new ApiError(
            422,
            "INVALID_REQUEST",
            "Dimension confirmation applies to CAD V2 imports.",
          );
        const cad = current.cad && {
          ...current.cad,
          dimensionsConfirmed:
            !!input.confirmCadDimensions ||
            (current.cad.dimensionsConfirmed &&
              document.levels.every((level, index) => {
                const previous = current.document.levels[index];
                return (
                  previous &&
                  level.ceilingHeightMm === previous.ceilingHeightMm &&
                  isDeepStrictEqual(level.openings, previous.openings) &&
                  isDeepStrictEqual(
                    level.structural.map((element) => element.elevation),
                    previous.structural.map((element) => element.elevation),
                  )
                );
              })) ||
            document.levels.every(
              (level) => !level.openings.length && !level.structural.length,
            ),
        };
        const value = await insertVersion(
          db,
          record,
          input.sourceId,
          { document, createdBy, changeNote },
          current,
          cad,
        );
        const status = requireTransition(
          canTransition(project, current, null, {
            event: "edit",
            saved: value,
          }),
        );
        const updated = {
          ...project,
          status,
          currentFloorplanVersionId: value.id,
        };
        delete updated.currentJobId;
        return { project: updated, value: { outcome: "published", value } };
      },
    );
  }

  saveCadDraft(
    input: SaveCadDraftInput,
  ): Promise<Publication<FloorplanVersion>> {
    return this.change<Publication<FloorplanVersion>>(
      input.projectId,
      async (db, record) => {
        const { project } = record;
        const current = await currentVersion(db, project);
        if (
          !current ||
          current.version !== input.baseVersion ||
          current.sourceId !== input.sourceId ||
          project.currentSourceId !== input.sourceId
        )
          throw conflict(current?.version ?? null);
        if (!current.cadV3)
          throw new ApiError(
            422,
            "CAD_V3_INVALID_DRAFT",
            "This version has no CAD V3 draft.",
          );
        const originId = current.cadV3.traceRef.floorplanVersionId;
        const origin =
          originId === current.id
            ? current
            : await db.get("floorplan_versions", {
                _id: originId,
                projectId: project.id,
                sourceId: input.sourceId,
              });
        if (
          !origin?.cadV3 ||
          !isDeepStrictEqual(origin.cadV3.traceRef, current.cadV3.traceRef)
        )
          throw new ApiError(
            500,
            "CAD_V3_LINEAGE_MISMATCH",
            "The original CAD draft could not be resolved.",
          );
        const draft = prepareCadDraftEdit(
          current.cadV3,
          input.draft,
          origin.cadV3.draft,
        );
        const value = await insertVersion(
          db,
          record,
          input.sourceId,
          {
            document: projectCadDraft(draft),
            createdBy: "user",
            changeNote: input.changeNote,
          },
          current,
          undefined,
          { ...current.cadV3, draft },
        );
        const status = requireTransition(
          canTransition(project, current, null, {
            event: "edit",
            saved: value,
          }),
        );
        const updated = {
          ...project,
          status,
          currentFloorplanVersionId: value.id,
        };
        delete updated.currentJobId;
        return { project: updated, value: { outcome: "published", value } };
      },
    );
  }

  async getCadExtractionTrace({
    projectId,
    sourceId,
    floorplanVersionId,
  }: Parameters<CadPublicationRepository["getCadExtractionTrace"]>[0]) {
    const version = await this.db.get("floorplan_versions", {
      _id: floorplanVersionId,
      projectId,
      sourceId,
    });
    if (!version?.cadV3) return null;
    const { traceRef } = version.cadV3;
    const origin = await this.db.get("floorplan_versions", {
      _id: traceRef.floorplanVersionId,
      projectId,
      sourceId,
      version: traceRef.version,
    });
    const row = await this.db.get("cad_extraction_evidence", {
      _id: traceRef.floorplanVersionId,
      projectId,
      sourceId,
    });
    const originJob = await this.db.get("jobs", {
      _id: traceRef.jobId,
      projectId,
      sourceId,
    });
    const parsed = cadStoredEvidenceSchema.safeParse(row);
    const job = originJob?.job;
    if (
      !parsed.success ||
      origin?.parentVersionId ||
      !origin?.cadV3 ||
      !isDeepStrictEqual(origin.cadV3.traceRef, traceRef) ||
      !isDeepStrictEqual(parsed.data.ref, traceRef) ||
      job?.status !== "done" ||
      job.attempts !== traceRef.attempt ||
      job.result.kind !== "cad-process" ||
      job.result.outcome.status !== "extracted" ||
      job.result.outcome.floorplanVersionId !== traceRef.floorplanVersionId ||
      job.result.outcome.version !== traceRef.version
    )
      throw new ApiError(
        500,
        "CAD_V3_LINEAGE_MISMATCH",
        "The immutable CAD evidence could not be resolved.",
      );
    return parsed.data;
  }

  requestValidation(
    projectId: string,
    baseVersion: number,
    stage: ValidationStage,
  ) {
    return this.change<JobRecord | VersionValidation>(
      projectId,
      async (db, { project }) => {
        const current = await currentVersion(db, project);
        if (!current || current.version !== baseVersion)
          throw conflict(current?.version ?? null);
        assertCad3DDependencies(current);
        if (current.cad && !current.cad.dimensionsConfirmed)
          throw new ApiError(
            409,
            "VALIDATION_REQUIRED",
            "Review the provisional CAD opening heights and structural elevations first.",
          );
        const saved = await db.get("validation_reports", {
          _id: reportId(current.id, stage),
          projectId,
        });
        if (saved) return { project, value: saved };
        const allowed =
          stage === "review"
            ? ["layout_review", "model_review", "validation_failed"]
            : ["model_review"];
        if (!allowed.includes(project.status)) throw invalidTransition();
        if (project.currentJobId) {
          const existing = await db.get("jobs", {
            _id: project.currentJobId,
            projectId,
          });
          if (
            existing?.job.status === "queued" ||
            existing?.job.status === "running"
          ) {
            if (
              existing.payload.kind === "validate" &&
              existing.payload.stage === stage &&
              existing.payload.baseVersion === baseVersion
            )
              return { project, value: existing };
            throw invalidTransition(
              "A job is already processing this floorplan.",
            );
          }
        }
        const value = await newJob(db, {
          kind: "validate",
          jobId: randomUUID(),
          projectId,
          sourceId: current.sourceId,
          stage,
          baseVersion,
        });
        return { project: { ...project, currentJobId: value.job.id }, value };
      },
    );
  }

  transition(projectId: string, to: TransitionProjectRequest["to"]) {
    return this.change(projectId, async (db, { project }) => {
      if (project.status === to) return { project, value: project };
      const current = await currentVersion(db, project);
      const stage = to === "model_review" ? "review" : "final";
      const report = current
        ? await db.get("validation_reports", {
            _id: reportId(current.id, stage),
            projectId,
          })
        : null;
      const allowed = canTransition(project, current, report, {
        event: to === "model_review" ? "generate_model" : "design_ready",
      });
      if (!allowed) {
        if (
          project.status !==
          (to === "model_review" ? "layout_review" : "model_review")
        )
          throw invalidTransition();
        if (!report)
          throw new ApiError(
            409,
            "VALIDATION_REQUIRED",
            "Validate the current floorplan first.",
          );
        throw new ApiError(
          409,
          "VALIDATION_FAILED",
          "The current floorplan has unmet validation requirements.",
        );
      }
      const updated = { ...project, status: allowed };
      return { project: updated, value: updated };
    });
  }

  retryJob(projectId: string, jobId: string, failedAttempt: number) {
    return this.change(projectId, async (db, { project }) => {
      const row = await db.get("jobs", { _id: jobId, projectId });
      if (!row) throw new ApiError(404, "JOB_NOT_FOUND", "Job not found.");
      if (
        project.currentJobId === jobId &&
        project.currentSourceId === row.payload.sourceId &&
        row.lastRetryAttempt !== undefined &&
        failedAttempt <= row.lastRetryAttempt
      )
        return { project, value: row };
      const active = await matchingJob(db, project, row.payload);
      if (!active?.active)
        throw new ApiError(
          409,
          "STALE_JOB",
          "This job no longer applies to the current project.",
        );
      if (
        row.job.status !== "failed" ||
        !row.job.retryable ||
        row.job.attempts !== failedAttempt
      )
        throw new ApiError(
          409,
          "JOB_NOT_RETRYABLE",
          "This job attempt cannot be retried.",
        );
      const status =
        row.payload.kind === "validate"
          ? project.status
          : requireTransition(
              canTransition(project, null, null, {
                event: "job_enqueued",
                initial: row.initial,
              }),
            );
      const value: JobRecord = {
        ...row,
        lastRetryAttempt: failedAttempt,
        dispatchPending: true,
        job: { ...jobBase(row.job), progress: 0, status: "queued" },
      };
      delete value.job.startedAt;
      await putJob(db, value);
      return { project: { ...project, status }, value };
    });
  }

  listActiveJobs() {
    return this.db.list("jobs", { active: true });
  }

  markDispatched(payload: JobPayload, generation: number) {
    return this.change(payload.projectId, async (db, { project }) => {
      const match = await matchingJob(db, project, payload);
      if (
        match?.stored.job.status === "queued" &&
        match.stored.job.attempts + 1 === generation
      )
        await putJob(db, { ...match.stored, dispatchPending: false });
      return { project, value: undefined };
    });
  }

  claimJob(
    payload: JobPayload,
    expectedAttempt?: number,
  ): Promise<JobAttempt | null> {
    return this.change(payload.projectId, async (db, { project }) => {
      const match = await matchingJob(db, project, payload);
      if (match?.stored.job.status !== "queued")
        return { project, value: null };
      const { stored } = match;
      const attempts = stored.job.attempts + 1;
      if (expectedAttempt !== undefined && expectedAttempt !== attempts)
        return { project, value: null };
      const base = { ...jobBase(stored.job), startedAt: now(), attempts };
      if (!match.active) {
        await putJob(db, {
          ...stored,
          dispatchPending: false,
          job: {
            ...base,
            status: "failed",
            finishedAt: now(),
            retryable: false,
            error: {
              code: "STALE_JOB",
              message: "The project has moved past this job.",
            },
          },
        });
        return { project, value: null };
      }
      await putJob(db, {
        ...stored,
        dispatchPending: false,
        job: { ...base, status: "running" },
      });
      return { project, value: { payload, attempt: attempts } };
    });
  }

  async updateProgress(attempt: JobAttempt, progress: number) {
    if (!Number.isInteger(progress) || progress < 0 || progress > 100)
      return false;
    const { payload } = attempt;
    const updated = await this.change(
      payload.projectId,
      async (db, { project }) => {
        const match = await matchingJob(db, project, payload);
        if (
          !match?.active ||
          match.stored.job.status !== "running" ||
          match.stored.job.attempts !== attempt.attempt ||
          progress < match.stored.job.progress
        )
          return { project, value: false };
        await putJob(db, {
          ...match.stored,
          job: { ...match.stored.job, progress },
        });
        return { project, value: true };
      },
    );
    if (updated)
      await emit(this.events, {
        type: "job.progress",
        projectId: payload.projectId,
        jobId: payload.jobId,
        progress,
      });
    return updated;
  }

  async publishJob(
    attempt: JobAttempt,
    result: WorkerResult,
  ): Promise<Publication<Job>> {
    const { payload } = attempt;
    const publication = await this.change<Publication<Job>>(
      payload.projectId,
      async (db, record) => {
        const { project } = record;
        const match = await matchingJob(db, project, payload);
        if (match?.stored.job.attempts !== attempt.attempt)
          return { project, value: stale };
        const { stored, version, active } = match;
        if (stored.job.status === "done")
          return {
            project,
            value: { outcome: "already_published", value: stored.job },
          };
        if (stored.job.status !== "running") return { project, value: stale };
        if (!active) {
          const job: Job = {
            ...jobBase(stored.job),
            status: "failed",
            finishedAt: now(),
            error: {
              code: "STALE_JOB",
              message: "The project has moved past this job.",
            },
            retryable: false,
          };
          await putJob(db, { ...stored, job, dispatchPending: false });
          return { project, value: stale };
        }
        if (result.kind !== payload.kind)
          throw new Error("Worker result kind does not match its job.");

        const updated = { ...project };
        let output: JobResult;
        if (result.kind === "validate") {
          let { validation } = result;
          if (
            payload.kind !== "validate" ||
            !version ||
            validation.floorplanVersionId !== version.id ||
            validation.version !== version.version ||
            validation.stage !== payload.stage
          )
            throw new Error(
              "Validation does not match the claimed version and stage.",
            );
          assertCad3DDependencies(version);
          validation = completeCadValidation(version, validation);
          output = jobResultSchema.parse({ ...result, validation });
          await db.put(
            "validation_reports",
            reportId(version.id, validation.stage),
            {
              projectId: project.id,
              version: version.version,
              stage: validation.stage,
            },
            validation,
          );
          if (validation.stage === "final" && !validation.report.passed)
            updated.status = requireTransition(
              canTransition(project, version, validation, {
                event: "final_failed",
              }),
            );
        } else if (result.kind === "cad-process") {
          if ("outcome" in result) {
            output = jobResultSchema.parse(result);
            updated.status = requireTransition(
              canTransition(project, null, null, { event: "source_inspected" }),
            );
          } else if ("publication" in result) {
            let source = await db.get("sources", {
              _id: payload.sourceId,
              projectId: project.id,
            });
            const artifact = result.publication.context.artifact;
            const verified = source?.verified;
            const firstConversion =
              source?.summary.kind === artifact.sourceKind &&
              verified &&
              !verified.cadArtifact;
            if (
              source &&
              firstConversion &&
              artifact.conversion &&
              payload.kind === "cad-process" &&
              payload.engine === "v3"
            ) {
              source = {
                ...source,
                verified: {
                  ...verified,
                  cadArtifact: artifact,
                  derivativeKey: derivativeKey(
                    verified.storageKey,
                    payload.jobId,
                    attempt.attempt,
                    artifact.sha256,
                  ),
                },
              };
            }
            const extracted = validateCadPublication(
              attempt,
              result.publication,
              source,
            );
            if (firstConversion && source)
              await db.put(
                "sources",
                payload.sourceId,
                { projectId: project.id },
                source,
              );
            if (extracted.status === "review_required") {
              output = jobResultSchema.parse({
                kind: result.kind,
                outcome: {
                  status: extracted.status,
                  inspection: extracted.inspection,
                  reasons: extracted.reasons,
                  overrides: extracted.reviewEvidence.overrides,
                  v3: {
                    engineVersion: extracted.engineVersion,
                    evidence: extracted.reviewEvidence,
                  },
                },
              });
              updated.status = requireTransition(
                canTransition(project, null, null, {
                  event: "source_inspected",
                }),
              );
            } else {
              const id = randomUUID();
              const cad: CadPublishedDraft = {
                registration: extracted.registration,
                draft: extracted.draft,
                importChecks: cadImportChecks(extracted),
                traceRef: {
                  schemaVersion: 1,
                  projectId: project.id,
                  sourceId: payload.sourceId,
                  jobId: payload.jobId,
                  attempt: attempt.attempt,
                  floorplanVersionId: id,
                  version: record.sequence + 1,
                  sourceSha256: extracted.trace.sourceSha256,
                },
              };
              const evidence = buildCadEvidence(cad, extracted);
              const floorplan = await insertVersion(
                db,
                record,
                payload.sourceId,
                {
                  document: projectCadDraft(cad.draft),
                  createdBy: "system",
                },
                null,
                undefined,
                cad,
                id,
              );
              await db.put(
                "cad_extraction_evidence",
                id,
                { projectId: project.id },
                evidence,
              );
              updated.currentFloorplanVersionId = floorplan.id;
              updated.status = requireTransition(
                canTransition(updated, floorplan, null, {
                  event: "initial_floorplan",
                }),
              );
              output = jobResultSchema.parse({
                kind: result.kind,
                outcome: {
                  status: "extracted",
                  floorplanVersionId: floorplan.id,
                  version: floorplan.version,
                  ...(extracted.trace.strategy
                    ? { strategy: extracted.trace.strategy }
                    : {}),
                },
              });
            }
          } else {
            const source = await db.get("sources", {
              _id: payload.sourceId,
              projectId: project.id,
            });
            if (
              result.registration.dxfSha256 !==
              source?.verified?.cadArtifact?.sha256
            )
              throw new Error(
                "CAD registration does not match the verified source.",
              );
            const floorplan = await insertVersion(
              db,
              record,
              payload.sourceId,
              result.floorplan,
              null,
              {
                registration: result.registration,
                ...(result.importedForRepair
                  ? { importedForRepair: result.importedForRepair }
                  : {}),
                dimensionsConfirmed: result.floorplan.document.levels.every(
                  (level) => !level.openings.length && !level.structural.length,
                ),
              },
            );
            updated.currentFloorplanVersionId = floorplan.id;
            updated.status = requireTransition(
              canTransition(updated, floorplan, null, {
                event: "initial_floorplan",
              }),
            );
            output = jobResultSchema.parse({
              kind: result.kind,
              outcome: {
                status: "extracted",
                floorplanVersionId: floorplan.id,
                version: floorplan.version,
              },
            });
          }
        } else if (result.kind === "dxf-normalize") {
          const floorplan = await insertVersion(
            db,
            record,
            payload.sourceId,
            result.floorplan,
            null,
          );
          updated.currentFloorplanVersionId = floorplan.id;
          updated.status = requireTransition(
            canTransition(updated, floorplan, null, {
              event: "initial_floorplan",
            }),
          );
          output = jobResultSchema.parse({
            kind: result.kind,
            floorplanVersionId: floorplan.id,
            version: floorplan.version,
            normalizationReport: result.normalizationReport,
          });
        } else {
          output = jobResultSchema.parse(result);
          const source = await db.get("sources", {
            _id: payload.sourceId,
            projectId: project.id,
          });
          if (!source?.verified) throw new Error("Verified source is missing.");
          switch (result.kind) {
            case "dxf-inspect":
              if (result.layerPreview.sourceId !== payload.sourceId)
                throw new Error("Layer preview source mismatch.");
              Object.assign(source, {
                dxfInfo: result.dxfInfo,
                layerPreview: result.layerPreview,
              });
              break;
            case "pdf-rasterize":
              if (
                payload.kind !== "pdf-rasterize" ||
                result.raster.derivedFromPdfPage !== payload.page ||
                payload.page > result.pdf.pageCount
              )
                throw new Error("Raster page mismatch.");
              Object.assign(source, { pdf: result.pdf, raster: result.raster });
              break;
            case "image-inspect":
              source.raster = result.raster;
              break;
            case "source-validate":
              if (!result.validation.ok)
                throw new Error("Rejected source validation must use failJob.");
              break;
          }
          await db.put(
            "sources",
            payload.sourceId,
            { projectId: project.id },
            source,
          );
          updated.status = requireTransition(
            canTransition(project, null, null, { event: "source_inspected" }),
          );
        }
        const job: Job = {
          ...jobBase(stored.job),
          status: "done",
          progress: 100,
          finishedAt: now(),
          result: output,
        };
        await putJob(db, { ...stored, job, dispatchPending: false });
        return {
          project: updated,
          value: { outcome: "published", value: job },
        };
      },
    );
    if (publication.outcome === "published")
      await emit(this.events, {
        type: "job.done",
        projectId: payload.projectId,
        jobId: payload.jobId,
      });
    return publication;
  }

  async failJob(
    attempt: JobAttempt,
    error: ErrorBody,
    retryable: boolean,
  ): Promise<Publication<Job>> {
    const { payload } = attempt;
    const publication = await this.change<Publication<Job>>(
      payload.projectId,
      async (db, { project }) => {
        const match = await matchingJob(db, project, payload);
        if (match?.stored.job.attempts !== attempt.attempt)
          return { project, value: stale };
        const { stored, active } = match;
        if (stored.job.status === "failed")
          return {
            project,
            value: { outcome: "already_published", value: stored.job },
          };
        if (stored.job.status !== "running") return { project, value: stale };
        const failure = active
          ? error
          : ({
              code: "STALE_JOB",
              message: "The project has moved past this job.",
            } as const);
        const job: Job = {
          ...jobBase(stored.job),
          status: "failed",
          error: failure,
          retryable: active && retryable,
          finishedAt: now(),
        };
        await putJob(db, { ...stored, job, dispatchPending: false });
        const updated =
          active && payload.kind !== "validate"
            ? {
                ...project,
                status: requireTransition(
                  canTransition(project, null, null, {
                    event: "source_failed",
                    initial: stored.initial,
                  }),
                ),
              }
            : project;
        return {
          project: updated,
          value: { outcome: "published", value: job },
        };
      },
    );
    if (publication.outcome === "published")
      await emit(this.events, {
        type: "job.failed",
        projectId: payload.projectId,
        jobId: payload.jobId,
      });
    return publication;
  }
}
