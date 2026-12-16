import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  type FloorplanVersion,
  type Job,
  type NormalizationReport,
  type Point,
  type ProjectDetails,
  type ValidationReport as Report,
  type ValidationStage,
  type CadArtifactAccess,
  type CadPlanCamera,
  projectCadDraft,
  toCadPlanCamera,
  toCadSourceCamera,
} from "@scan-design/shared";
import {
  detectRooms,
  suggestStructural,
  validateFloorplan,
} from "@scan-design/shared/geometry";
import { cadSceneDependencies } from "@scan-design/shared/scene";
import { errorMessage, request } from "../api/client";
import { PlanEditor, type PlanSelection } from "../editor2d";
import type { CadSourceView } from "../cad-source";
import { CadDrawingPanel } from "../flow/CadDrawingPanel";
import { CadModelPreview } from "../flow/CadModelPreview";
import { CadDraftReview } from "../flow/CadDraftReview";
import { SourceReview } from "../flow/SourceReview";
import { UploadStep } from "../flow/UploadStep";
import { ValidationReport } from "../flow/ValidationReport";
import {
  activeJob,
  jobLabel,
  persistedStep,
  statusLabel,
  steps,
} from "../flow/status";
import { useAutosave } from "../state/useAutosave";
import { useProject } from "../state/useProject";
import { useSource } from "../state/useSource";

const ModelPreview = lazy(() => import("../flow/ModelPreview"));
const geometry = { detectRooms, suggestStructural };
const cadGeometry = { detectRooms };
const importAdvice = {
  scale: "Scale was inferred. Verify a known length before tracing.",
  faces: "Use two faces or a closed outline for each wall.",
  thickness: "Check walls outside the supported 75 to 400 mm range.",
  alignment:
    "Check diagonal segments. Automatic recognition expects axis-aligned walls.",
  closure: "Check loose wall ends and gaps. Use Repair area or Trace over CAD.",
  rooms:
    "Some room labels or dimensions do not match enclosed spaces. Check the boundaries.",
  openings: "Check unresolved doors and windows against the original symbols.",
  inferred:
    "Some wall runs or thicknesses were estimated. Verify them against the drawing.",
};
type ReviewStep = "layout" | "model" | "validation";

function JobStatus({
  job,
  retry,
  busy,
}: {
  job: Job;
  retry: () => void;
  busy: boolean;
}) {
  if (job.status === "failed") {
    return (
      <div className="notice error" role="alert">
        <strong>{jobLabel[job.kind]} failed</strong>
        <p>{job.error.message}</p>
        {job.retryable && (
          <button type="button" onClick={retry} disabled={busy}>
            Retry processing
          </button>
        )}
      </div>
    );
  }
  if (!activeJob(job)) return null;
  return (
    <div className="panel progress-area">
      <span role="status">
        {jobLabel[job.kind]} ·{" "}
        {job.status === "queued" ? "Queued" : `${job.progress}%`}
      </span>
      <progress
        aria-label={jobLabel[job.kind]}
        max={100}
        value={job.status === "queued" ? undefined : job.progress}
      />
    </div>
  );
}

function ImportSummary({ report }: { report: NormalizationReport }) {
  return (
    <details
      className="panel import-summary"
      open={report.warnings.length > 0 || undefined}
    >
      <summary>DXF extraction results</summary>
      <p>
        {report.counts.walls} walls · {report.counts.openings} openings ·{" "}
        {report.counts.structuralHints} structural suggestions ·{" "}
        {report.droppedEntities} skipped entities
      </p>
      {report.warnings.length > 0 && (
        <ul>
          {report.warnings.map((warning, index) => (
            <li key={`${warning.code}:${index}`}>
              {warning.layer ? `${warning.layer} · ` : ""}
              {warning.message}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

interface RouteProps {
  id: string;
  studioRoute: boolean;
  onStudioPath: (studio: boolean) => void;
  onDirty: (dirty: boolean) => void;
}

export function ProjectPage({ id, ...route }: RouteProps) {
  const { snapshot, error, refresh, connected } = useProject(id);
  if (!snapshot) {
    return (
      <section className="panel project-loading">
        <h1>{error ? "Project unavailable" : "Opening project…"}</h1>
        {error && (
          <div role="alert">
            <p>{error}</p>
            <button type="button" onClick={() => void refresh()}>
              Try again
            </button>
          </div>
        )}
      </section>
    );
  }
  return (
    <ProjectFlow
      {...route}
      project={snapshot.project}
      version={snapshot.version}
      refresh={refresh}
      syncError={error}
      connected={connected}
    />
  );
}

function ProjectFlow({
  project,
  version,
  refresh,
  syncError,
  connected,
  studioRoute,
  onStudioPath,
  onDirty,
}: Omit<RouteProps, "id"> & {
  project: ProjectDetails;
  version: FloorplanVersion | undefined;
  refresh: () => Promise<void>;
  syncError: string | undefined;
  connected: boolean;
}) {
  const {
    id,
    status,
    currentSourceId: sourceId,
    currentSource,
    currentJob: job,
  } = project;
  const [view, setView] = useState<ReviewStep>();
  const [selection, setSelection] = useState<PlanSelection | null>(null);
  const [issuePoint, setIssuePoint] = useState<Point>();
  const [pending, setPending] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [drawing, setDrawing] = useState<{
    view: CadSourceView;
    access: CadArtifactAccess;
  } | null>(null);
  const [drawingLayer, setDrawingLayer] = useState<HTMLElement | null>(null);
  const [cameraLink, setCameraLink] = useState(true);
  const [modelSpace, setModelSpace] = useState(false);
  const [cadCamera, setCadCamera] = useState<CadPlanCamera>();
  const [imported, setImported] = useState<{
    sourceId: string;
    report: NormalizationReport;
  }>();
  const actionLock = useRef(false);
  const editorSection = useRef<HTMLElement>(null);
  const measuredCadJob = useRef<string | undefined>(undefined);
  const save = useAutosave(id, version, refresh, !!pending);
  const cad = save.base?.cad;
  const publishedCad = save.base?.cadV3;
  const cadDraft =
    save.draft && "frame" in save.draft ? save.draft : publishedCad?.draft;
  const isCad =
    !!sourceId &&
    (job?.kind === "cad-process" ||
      (publishedCad ?? cad)?.registration.sourceId === sourceId);
  const cadResult =
    job?.status === "done" && job.result.kind === "cad-process"
      ? job.result.outcome
      : undefined;
  const registration = (publishedCad ?? cad)?.registration;
  const matchingDrawing =
    drawing &&
    registration?.sourceId === sourceId &&
    drawing.access.sourceId === registration?.sourceId &&
    drawing.access.artifact.sha256 === registration?.dxfSha256
      ? drawing
      : null;
  const sourceQueries = useSource(
    project,
    (status === "source_review" && !isCad) ||
      !!version?.document.levels.some((level) => level.underlay),
  );
  const { source } = sourceQueries;
  const normalizing = status === "processing" && job?.kind === "dxf-normalize";
  const isProcessing =
    activeJob(job) ||
    status === "processing" ||
    (status === "source_uploaded" && job?.status !== "failed");
  const saved =
    !save.draft && save.base?.id === version?.id && !syncError
      ? version
      : undefined;
  const review = saved?.validation?.review;
  const persistedCadDraft =
    publishedCad || cad?.importedForRepair ? save.base?.document : undefined;
  const draftJunctions = useMemo(
    () =>
      persistedCadDraft && !review
        ? validateFloorplan(persistedCadDraft, {
            stage: "review",
            cadStructures: publishedCad?.draft.level.structural,
            requireRoomAgreement: true,
          }).issues.filter(
            (issue) =>
              issue.code === "OPEN_ROOM_LOOP" && issue.severity === "error",
          )
        : [],
    [persistedCadDraft, publishedCad, review],
  );
  const final = saved?.validation?.final;
  const approved = status === "ready_for_design" && !!final?.report.passed;
  const hasModelStage =
    status === "model_review" ||
    status === "validation_failed" ||
    status === "ready_for_design";
  const directCad = !!cadDraft && status === "layout_review" && isCad;
  const defaultStep = directCad
    ? publishedCad?.importChecks?.length === 0 && !!cadDraft?.level.rooms.length
      ? "model"
      : "layout"
    : final && status === "model_review"
      ? "validation"
      : normalizing
        ? "source"
        : persistedStep(status);
  const step =
    save.draft && status === "ready_for_design"
      ? "layout"
      : view && save.base && (view === "layout" || hasModelStage || directCad)
        ? view
        : defaultStep;
  const [drawingOpen, setDrawingOpen] = useState(false);
  const canToggleDrawing = isCad && !!save.base && step === "model";
  const showCadSource =
    isCad &&
    ((canToggleDrawing && drawingOpen) ||
      status === "source_review" ||
      (!!save.base && step === "layout") ||
      (!save.base && job?.status === "failed"));
  const busy = !!pending || isProcessing;
  const cadDocument = useMemo(
    () => cadDraft && projectCadDraft(cadDraft),
    [cadDraft],
  );
  const editorDocument =
    cadDocument ??
    (save.draft && "levels" in save.draft ? save.draft : save.base?.document);
  const cadBlocked =
    cadDraft &&
    Object.values(cadSceneDependencies(cadDraft)).some((ids) => ids.length > 0);
  const underlay = editorDocument?.levels[0]?.underlay;
  const underlayUrl =
    underlay && source?.raster?.rasterKey === underlay.assetKey
      ? source.underlay?.url
      : undefined;
  const currentImport =
    job?.status === "done" && job.result.kind === "dxf-normalize"
      ? job.result.normalizationReport
      : imported?.sourceId === sourceId
        ? imported?.report
        : undefined;

  useEffect(() => {
    if (job?.status === "done" && job.result.kind === "dxf-normalize") {
      setImported({
        sourceId: job.sourceId,
        report: job.result.normalizationReport,
      });
    }
  }, [job]);

  const dirty = !!save.draft;
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  useEffect(() => {
    setSelection(null);
    setIssuePoint(undefined);
    setView(undefined);
    setDrawingOpen(false);
    setCameraLink(true);
  }, [sourceId]);

  useEffect(() => {
    setCadCamera(undefined);
    if (!showCadSource || !matchingDrawing || !registration) return;
    let unsubscribe: (() => void) | undefined;
    const updateLayout = () => {
      unsubscribe?.();
      const viewport = matchingDrawing.view.modelViewport;
      setModelSpace(!!viewport);
      if (!viewport || !cameraLink) {
        setCadCamera(undefined);
        return;
      }
      setCadCamera(toCadPlanCamera(viewport.getCamera(), registration));
      unsubscribe = viewport.onCameraChange((camera) =>
        setCadCamera(toCadPlanCamera(camera, registration)),
      );
    };
    updateLayout();
    const stop = matchingDrawing.view.onLayoutChange(updateLayout);
    return () => {
      stop();
      unsubscribe?.();
    };
  }, [matchingDrawing, registration, cameraLink, showCadSource]);

  useEffect(() => {
    const showStudio = step === "studio" && approved;
    if (studioRoute !== showStudio) onStudioPath(showStudio);
  }, [approved, onStudioPath, step, studioRoute]);

  async function act(label: string, operation: () => Promise<unknown>) {
    if (actionLock.current) return;
    actionLock.current = true;
    setActionError(undefined);
    setPending(label);
    try {
      await operation();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      await refresh();
      actionLock.current = false;
      setPending(undefined);
    }
  }

  function uploadAgain() {
    if (
      window.confirm(
        "Replace the current source? Saved versions will stay in project history.",
      )
    ) {
      void act("Resetting the source…", () =>
        request("resetSource", { params: { id } }),
      );
    }
  }

  function retry() {
    if (job?.status !== "failed") return;
    void act("Retrying the job…", () =>
      request("retryJob", {
        params: { id, jobId: job.id },
        body: { failedAttempt: job.attempts },
      }),
    );
  }

  function select(next: PlanSelection | null) {
    setSelection(next);
    setIssuePoint(undefined);
  }

  function navigate(next: ReviewStep) {
    setView(next);
    setActionError(undefined);
  }

  function showIssue(issue: Report["issues"][number]) {
    setView("layout");
    setSelection(issue.ref ?? null);
    setIssuePoint(issue.point);
    requestAnimationFrame(() => {
      editorSection.current?.scrollIntoView({ block: "start" });
      editorSection.current?.focus({ preventScroll: true });
    });
  }

  function validate(stage: ValidationStage) {
    if (!saved) return;
    if (stage === "final") setView("validation");
    void act(
      stage === "review"
        ? "Requesting layout validation…"
        : "Requesting final validation…",
      () =>
        request("validateFloorplan", {
          params: { id },
          body: { baseVersion: saved.version, stage },
        }),
    );
  }

  function confirmDimensions() {
    if (!saved?.cad || saved.cad.dimensionsConfirmed) return;
    void act("Saving the CAD dimension review…", () =>
      request("createFloorplanVersion", {
        params: { id },
        body: {
          baseVersion: saved.version,
          document: saved.document,
          confirmCadDimensions: true,
        },
      }),
    );
  }

  function transition(to: "model_review" | "ready_for_design") {
    if (!saved) return;
    void act(
      to === "model_review"
        ? "Opening the 3D model…"
        : "Opening Design Studio…",
      async () => {
        await request("transitionProject", { params: { id }, body: { to } });
        setView(undefined);
      },
    );
  }

  const selectedWall =
    selection?.type === "wall"
      ? editorDocument?.levels
          .flatMap((level) => level.walls)
          .find((wall) => wall.id === selection.id)
      : undefined;
  const editorVisible = step === "layout" || (!!save.draft && !version);
  useEffect(() => {
    if (!editorVisible || !publishedCad || !editorSection.current) return;
    const origin = publishedCad.traceRef.jobId;
    if (measuredCadJob.current === origin) return;
    const frame = requestAnimationFrame(() => {
      measuredCadJob.current = origin;
      performance.mark("cad-v3-layout-mounted", { detail: { jobId: origin } });
      if (job?.id !== origin || job.status !== "done") return;
      const start = Date.parse(job.finishedAt) - performance.timeOrigin;
      if (start >= 0 && start <= performance.now())
        performance.measure("cad-v3-publication-to-layout", {
          start,
          end: performance.now(),
          detail: { jobId: origin },
        });
    });
    return () => cancelAnimationFrame(frame);
  }, [editorVisible, job, publishedCad]);

  function syncPlanCamera(camera: CadPlanCamera) {
    if (!registration || !matchingDrawing?.view.modelViewport || !cameraLink)
      return;
    setCadCamera(camera);
    matchingDrawing.view.modelViewport.setCamera(
      toCadSourceCamera(camera, registration),
    );
  }

  const [snapLines, setSnapLines] = useState<{ a: Point; b: Point }[]>([]);
  useEffect(() => {
    const view = matchingDrawing?.view;
    const factor = registration?.measurement.mmPerDrawingUnit;
    if (!modelSpace || !view?.modelViewport || !factor || !cameraLink) {
      setSnapLines([]);
      return;
    }
    const scale = ({ x, y }: Point) => ({ x: x * factor, y: y * factor });
    const update = () =>
      setSnapLines(
        view.modelViewport
          ? (view.getSnapLines?.() ?? []).map(({ a, b }) => ({
              a: scale(a),
              b: scale(b),
            }))
          : [],
      );
    update();
    return view.onLayersChange(update);
  }, [matchingDrawing, registration, modelSpace, cameraLink]);
  const [toolDock, setToolDock] = useState<HTMLDivElement | null>(null);
  const modelVisible =
    (step === "model" && (!!review?.report.passed || approved)) ||
    (step === "studio" && approved);
  const mayInspectModel =
    !!saved && hasModelStage && status !== "ready_for_design";

  return (
    <article className="project-workspace">
      <div className="project-heading">
        <div>
          <p className="eyebrow">Project workspace</p>
          <h1>{project.name}</h1>
        </div>
        <span className={approved ? "badge good" : "badge"}>
          {status === "ready_for_design" && !approved
            ? dirty
              ? "Edits pending"
              : "Checking status"
            : directCad && step === "model"
              ? "CAD preview"
              : statusLabel[status]}
        </span>
      </div>
      <nav aria-label="Project workflow" className="workflow">
        <ol>
          {steps.map(([stage, label], index) => {
            const canOpen =
              (stage === "layout" && !!save.base) ||
              (stage === "model" &&
                (mayInspectModel ||
                  approved ||
                  (directCad && !!cadDraft?.level.rooms.length))) ||
              (stage === "validation" && mayInspectModel);
            const content = (
              <>
                <span aria-hidden="true">
                  {String(index + 1).padStart(2, "0")}
                </span>
                {label}
              </>
            );
            return (
              <li
                key={label}
                aria-current={step === stage ? "step" : undefined}
              >
                {canOpen && stage !== step ? (
                  <button type="button" onClick={() => navigate(stage)}>
                    {content}
                  </button>
                ) : (
                  <span>{content}</span>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
      {syncError && (
        <div className="notice error" role="alert">
          {syncError}{" "}
          <button type="button" onClick={() => void refresh()}>
            Refresh project state
          </button>
        </div>
      )}
      {pending && (
        <p className="notice" role="status">
          {pending}
        </p>
      )}
      {actionError && (
        <p className="notice error" role="alert">
          {actionError}
        </p>
      )}
      {isProcessing && !connected && (
        <p className="connection-note" role="status">
          Reconnecting to live updates. Checking progress automatically.
        </p>
      )}
      {job && <JobStatus job={job} retry={retry} busy={!!pending} />}
      {isProcessing && !job && (
        <p role="status">Waiting for processing to start…</p>
      )}
      {status === "draft" && !save.draft && (
        <UploadStep id={id} onSubmitted={refresh} />
      )}
      {status === "source_review" && !isCad && source && (
        <SourceReview
          key={`${source.id}:${source.raster?.rasterKey ?? "dxf"}`}
          source={source}
          busy={busy}
          normalize={(body) =>
            void act("Requesting DXF extraction…", () =>
              request("normalizeSource", {
                params: { id, sourceId: source.id },
                body,
              }),
            )
          }
          selectPage={(page) =>
            void act("Requesting the PDF page…", () =>
              request("selectPdfPage", {
                params: { id, sourceId: source.id },
                body: { page },
              }),
            )
          }
          calibrate={(body) =>
            void act("Saving the calibration…", () =>
              request("calibrateSource", {
                params: { id, sourceId: source.id },
                body,
              }),
            )
          }
          renewUnderlay={sourceQueries.refresh}
        />
      )}
      {status === "source_review" &&
        !isCad &&
        !source &&
        !sourceQueries.error && <p role="status">Loading source details…</p>}
      {sourceQueries.error && (
        <div className="notice error" role="alert">
          {sourceQueries.error}{" "}
          <button type="button" onClick={sourceQueries.refresh}>
            Reload source preview
          </button>
        </div>
      )}
      {currentSource && status !== "source_review" && (
        <p className="source-name">
          Source <strong>{currentSource.originalName}</strong>
        </p>
      )}
      {canToggleDrawing && (
        <button
          type="button"
          aria-expanded={drawingOpen}
          onClick={() => setDrawingOpen((open) => !open)}
        >
          {drawingOpen ? "Hide CAD drawing" : "View CAD drawing"}
        </button>
      )}
      <div className={isCad ? "cad-comparison" : undefined}>
        {editorVisible && isCad && (
          <div className="cad-tool-dock" ref={setToolDock} />
        )}
        {showCadSource && sourceId && (
          <section
            className="panel cad-source-panel"
            hidden={!!editorDocument && !editorVisible && !canToggleDrawing}
            aria-label="CAD source"
          >
            <CadDrawingPanel
              key={sourceId}
              projectId={id}
              sourceId={sourceId}
              onReady={setDrawing}
              onDrawingLayer={setDrawingLayer}
              onTrace={
                status === "source_review" && job && !save.base
                  ? (unit) =>
                      void act("Starting manual trace...", () =>
                        request("startCadTrace", {
                          params: { id, sourceId },
                          body: { unit, jobId: job.id },
                        }),
                      )
                  : undefined
              }
              review={
                cadResult?.status === "review_required" ? cadResult : undefined
              }
              reviewId={job?.id}
              busy={busy}
              onExtract={(body) =>
                void act("Requesting CAD extraction…", () =>
                  request("extractCad", { params: { id, sourceId }, body }),
                )
              }
              onUploadAgain={
                status !== "ready_for_design" && !dirty && !pending
                  ? uploadAgain
                  : undefined
              }
            />
          </section>
        )}
        {editorDocument && (
          <div className="cad-plan-pane">
            <div className="save-bar" role="status">
              {save.phase === "saving"
                ? "Saving…"
                : save.phase === "unsaved"
                  ? "Unsaved changes"
                  : save.phase === "failed"
                    ? navigator.onLine
                      ? "Save failed"
                      : "Offline · changes unsaved"
                    : save.phase === "conflict"
                      ? "Save conflict"
                      : `Saved · version ${save.base?.version}`}
            </div>
            {save.phase === "failed" && (
              <div className="notice error" role="alert">
                <p>{save.error}</p>
                <div className="actions">
                  <button type="button" onClick={() => void save.save()}>
                    Retry save
                  </button>
                  <button type="button" onClick={save.downloadDraft}>
                    Download unsaved draft
                  </button>
                </div>
              </div>
            )}
            {save.phase === "conflict" && (
              <div className="notice error" role="alert">
                <strong>
                  The server floor plan changed while you were editing.
                </strong>
                <p>
                  {save.error ??
                    (save.latest === undefined
                      ? "Looking up the current server version…"
                      : "Your draft is still open. Download a copy before loading the server version if you want to keep it.")}
                </p>
                <div className="actions">
                  <button type="button" onClick={save.downloadDraft}>
                    Download unsaved draft
                  </button>
                  {save.latest !== undefined ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          window.confirm(
                            "Replace the unsaved draft with the current project state?",
                          )
                        ) {
                          select(null);
                          save.useServerVersion();
                        }
                      }}
                    >
                      Load server version
                    </button>
                  ) : (
                    <button type="button" onClick={() => void refresh()}>
                      Refresh project state
                    </button>
                  )}
                </div>
              </div>
            )}
            {(!directCad || editorVisible) && (
              <section
                className="panel editor-panel"
                hidden={!editorVisible}
                tabIndex={-1}
                ref={editorSection}
                aria-labelledby="layout-heading"
              >
                <h2 id="layout-heading">Review the 2D layout</h2>
                {publishedCad && (
                  <div className="cad-check" role="status">
                    <div className="section-heading">
                      <strong>
                        {publishedCad.importChecks?.length === 0
                          ? "CAD checks passed"
                          : "CAD import needs review"}
                      </strong>
                      {directCad && (
                        <button
                          type="button"
                          disabled={!cadDraft?.level.rooms.length}
                          onClick={() => navigate("model")}
                        >
                          Preview in 3D
                        </button>
                      )}
                    </div>
                    {!cadDraft?.level.rooms.length && (
                      <p>
                        No closed room was found. Trace a loop or join the wall
                        ends to enable the preview.
                      </p>
                    )}
                    <p>
                      {cadDraft?.level.rooms.length} enclosed spaces /{" "}
                      {cadDraft?.level.walls.length} walls /{" "}
                      {cadDraft?.level.openings.length} openings
                    </p>
                    {!!publishedCad.importChecks?.length && (
                      <details
                        open={
                          save.base?.id ===
                          publishedCad.traceRef.floorplanVersionId
                        }
                      >
                        <summary>
                          Original drawing checks (
                          {publishedCad.importChecks.length})
                        </summary>
                        <ul>
                          {publishedCad.importChecks.map((key) => (
                            <li key={key}>{importAdvice[key]}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                )}
                {cad && <p role="status">CAD V2 layout</p>}
                {(cad?.importedForRepair || draftJunctions.length > 0) &&
                  !review?.report.passed && (
                    <div className="notice">
                      <p role="status">
                        This CAD draft may have missing or disconnected walls
                        and openings. Compare it with the source drawing, repair
                        the layout, and pass validation to generate 3D.
                      </p>
                      {draftJunctions.length > 0 && (
                        <details>
                          <summary>
                            Required wall corrections ({draftJunctions.length})
                          </summary>
                          <ul className="issue-list">
                            {draftJunctions.map((issue, index) => (
                              <li key={`${issue.code}:${index}`}>
                                {issue.point || issue.ref ? (
                                  <button
                                    type="button"
                                    className="text-button"
                                    onClick={() => showIssue(issue)}
                                  >
                                    {issue.message}
                                  </button>
                                ) : (
                                  issue.message
                                )}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </div>
                  )}
                {registration && (
                  <label className="cad-link">
                    <input
                      type="checkbox"
                      checked={
                        cameraLink &&
                        !!matchingDrawing?.view.modelViewport &&
                        modelSpace
                      }
                      disabled={!matchingDrawing || !modelSpace}
                      onChange={(event) =>
                        setCameraLink(event.currentTarget.checked)
                      }
                    />
                    Link Model and plan views
                  </label>
                )}
                <p>
                  {underlay
                    ? "Trace the walls over the calibrated image and close each room."
                    : "Check extracted walls and openings against your drawing."}{" "}
                  Confirm ceiling height, resolve structural suggestions, and
                  assign room types.
                </p>
                <p className="connection-note">
                  Structural suggestions are for layout review. Have structural
                  decisions verified by a qualified professional.
                </p>
                {underlay && (
                  <button type="button" onClick={sourceQueries.refresh}>
                    Refresh underlay link
                  </button>
                )}
                {selectedWall && (
                  <p className="selection-detail">
                    Selected wall ·{" "}
                    {selectedWall.source.kind === "dxf"
                      ? "Extracted from DXF"
                      : selectedWall.source.kind === "trace"
                        ? "Manually traced"
                        : "Manually drawn"}
                  </p>
                )}
                {underlay &&
                !underlayUrl &&
                !save.draft &&
                !sourceQueries.error ? (
                  <p role="status">Loading the calibrated underlay…</p>
                ) : (
                  <PlanEditor
                    key={`${id}:${save.base?.sourceId}`}
                    document={editorDocument}
                    snapLines={snapLines}
                    toolDock={toolDock}
                    onChange={save.edit}
                    {...(save.acknowledgedDraft
                      ? { acknowledgedDraft: save.acknowledgedDraft }
                      : {})}
                    {...(isCad
                      ? { height: 620, wallSource: "trace" as const }
                      : {})}
                    geometry={isCad ? cadGeometry : geometry}
                    drawingLayer={
                      matchingDrawing && modelSpace && cameraLink
                        ? drawingLayer
                        : null
                    }
                    cadDraft={cadDraft}
                    onCadChange={save.edit}
                    {...(cad ? { cadDimensions: true } : {})}
                    cadCamera={
                      matchingDrawing && cameraLink && modelSpace
                        ? cadCamera
                        : undefined
                    }
                    onCadCameraChange={syncPlanCamera}
                    {...(underlayUrl ? { underlayUrl } : {})}
                    selection={selection}
                    onSelect={select}
                    {...(issuePoint ? { issuePoint } : {})}
                  />
                )}
                {cadDraft && publishedCad && (
                  <CadDraftReview
                    key={publishedCad.traceRef.floorplanVersionId}
                    projectId={id}
                    sourceId={publishedCad.traceRef.sourceId}
                    originVersionId={publishedCad.traceRef.floorplanVersionId}
                    view={
                      modelSpace && cameraLink
                        ? matchingDrawing?.view
                        : undefined
                    }
                    draft={cadDraft}
                    onSelect={select}
                    onLocate={(point) => {
                      select(null);
                      setIssuePoint(point);
                      if (cadCamera)
                        syncPlanCamera({
                          ...cadCamera,
                          centerMm: point,
                          mmPerCssPixel: Math.min(15, cadCamera.mmPerCssPixel),
                        });
                      editorSection.current?.scrollIntoView({ block: "start" });
                    }}
                    onReject={
                      saved && !busy && status === "layout_review"
                        ? () => {
                            if (
                              window.confirm(
                                "Return to layer selection? Saved versions will stay in project history.",
                              )
                            ) {
                              void act("Opening layer selection…", () =>
                                request("extractCad", {
                                  params: {
                                    id,
                                    sourceId: publishedCad.traceRef.sourceId,
                                  },
                                  body: {
                                    engine: "v3",
                                    rejectVersionId: saved.id,
                                  },
                                }),
                              );
                            }
                          }
                        : undefined
                    }
                  />
                )}
              </section>
            )}
          </div>
        )}
      </div>
      {editorVisible && currentImport && (
        <ImportSummary report={currentImport} />
      )}
      {editorVisible && saved && status !== "ready_for_design" && (
        <div className="actions">
          {saved.cadV3 && (
            <button
              type="button"
              disabled={busy || save.phase !== "saved"}
              onClick={() => void save.save(saved.cadV3!.draft)}
            >
              Save CAD draft
            </button>
          )}
          {saved.cad && !saved.cad.dimensionsConfirmed && (
            <div className="notice">
              <p>
                CAD opening heights, window sills and structural elevations are
                provisional. Review and adjust them in Plan properties.
              </p>
              <button type="button" disabled={busy} onClick={confirmDimensions}>
                Confirm reviewed CAD dimensions
              </button>
            </div>
          )}
          {!review && (!saved.cad || saved.cad.dimensionsConfirmed) && (
            <button
              type="button"
              className="primary"
              disabled={busy || cadBlocked}
              onClick={() => validate("review")}
            >
              Run layout validation
            </button>
          )}
          {review?.report.passed && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() =>
                status === "layout_review"
                  ? transition("model_review")
                  : navigate("model")
              }
            >
              {status === "layout_review"
                ? "Generate 3D model"
                : "Return to 3D model"}
            </button>
          )}
        </div>
      )}
      {editorVisible && approved && (
        <div className="actions">
          <button
            type="button"
            className="primary"
            onClick={() => setView(undefined)}
          >
            Return to Design Studio
          </button>
        </div>
      )}
      {editorVisible && review && (
        <ValidationReport validation={review} onIssue={showIssue} />
      )}
      {editorVisible && final && !final.report.passed && (
        <ValidationReport validation={final} onIssue={showIssue} />
      )}
      {directCad && step === "model" && cadDraft && (
        <>
          <CadModelPreview
            key={save.base?.id}
            traceRef={publishedCad?.traceRef}
            draft={cadDraft}
            disabled={busy || !saved || save.phase !== "saved"}
            selection={selection}
            select={select}
            edit={() => navigate("layout")}
            save={(next) => void save.save(next)}
            review={review}
            validate={() => validate("review")}
            advance={() => transition("model_review")}
          />
          {review && !review.report.passed && (
            <ValidationReport validation={review} onIssue={showIssue} />
          )}
        </>
      )}
      {step === "model" && !directCad && (
        <section className="panel" aria-labelledby="model-heading">
          <h2 id="model-heading">Review the 3D model</h2>
          <p>
            {modelVisible
              ? `Showing saved version ${saved?.version}. Orbit the model and select surfaces to inspect them in 2D.`
              : "Save and validate the current 2D layout to build its 3D model."}
          </p>
          <div className="actions">
            <button type="button" onClick={() => navigate("layout")}>
              Fix in 2D
            </button>
            {modelVisible && !approved && (
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() =>
                  final ? navigate("validation") : validate("final")
                }
              >
                Run final validation
              </button>
            )}
            {approved && (
              <button
                type="button"
                className="primary"
                onClick={() => setView(undefined)}
              >
                Open Design Studio
              </button>
            )}
          </div>
        </section>
      )}
      {step === "validation" && (
        <>
          <section className="panel">
            <h2>Validate your model</h2>
            <p>
              Final validation checks geometry, ceiling height, room types, and
              structural decisions for the current saved version.
            </p>
            <div className="actions">
              <button type="button" onClick={() => navigate("layout")}>
                Fix in 2D
              </button>
              <button type="button" onClick={() => navigate("model")}>
                Back to 3D model
              </button>
              {final?.report.passed ? (
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => transition("ready_for_design")}
                >
                  Continue to Design Studio
                </button>
              ) : (
                !final && (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !review?.report.passed}
                    onClick={() => validate("final")}
                  >
                    Run final validation
                  </button>
                )
              )}
            </div>
          </section>
          {final && <ValidationReport validation={final} onIssue={showIssue} />}
        </>
      )}
      {step === "studio" && (
        <section className="panel">
          <h2>Design Studio</h2>
          {approved ? (
            <p>
              {project.name} · Validated floor plan, version {saved?.version}.
              Review the model or return to the layout to make corrections.
            </p>
          ) : (
            <p role="status">Checking the approved floor plan…</p>
          )}
          <button type="button" onClick={() => navigate("layout")}>
            Return to 2D layout
          </button>
        </section>
      )}
      {!directCad && modelVisible && saved && (
        <div className="model-panel">
          <Suspense fallback={<p role="status">Loading the 3D viewer…</p>}>
            <ModelPreview
              document={saved.document}
              cadDraft={saved.cadV3?.draft}
              selection={selection}
              onSelect={select}
            />
          </Suspense>
        </div>
      )}
      {sourceId && status !== "ready_for_design" && (
        <footer className="workflow-footer">
          <button
            type="button"
            disabled={dirty || !!pending}
            onClick={uploadAgain}
          >
            Upload again
          </button>
        </footer>
      )}
    </article>
  );
}
