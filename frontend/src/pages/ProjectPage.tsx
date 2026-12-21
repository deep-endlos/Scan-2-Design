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
import { validateFloorplan } from "@scan-design/shared/geometry";
import { cadSceneDependencies } from "@scan-design/shared/scene";
import { errorMessage, request } from "../api/client";
import { nestlikeLoginUrl } from "../api/nestlike";
import { type PlanSelection } from "../editor2d";
import type { CadSourceView } from "../cad-source";
import { CadDrawingPanel } from "../flow/CadDrawingPanel";

import { CadDraftReview } from "../flow/CadDraftReview";
import { SourceReview } from "../flow/SourceReview";
import { DraftLayoutChoice } from "../flow/DraftLayoutChoice";
import { ScannerDialog } from "../flow/ScannerHandoff";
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
const Studio = lazy(() => import("../studio/Studio"));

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
            {nestlikeLoginUrl && (
              <a className="button" href={nestlikeLoginUrl} target="_blank" rel="noopener noreferrer">
                Sign in to NestLIKE
              </a>
            )}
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
  const initialStudio = useRef(studioRoute);
  const [selection, setSelection] = useState<PlanSelection | null>(null);
  const [issuePoint, setIssuePoint] = useState<Point>();
  const [pending, setPending] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [scanOpen, setScanOpen] = useState(false);
  const [drawing, setDrawing] = useState<{
    view: CadSourceView;
    access: CadArtifactAccess;
  } | null>(null);
  const [drawingLayer, setDrawingLayer] = useState<HTMLElement | null>(null);
  const [cameraLink, setCameraLink] = useState(true);
  const [modelSpace, setModelSpace] = useState(false);
  const lastCamera=useRef<CadPlanCamera | undefined>(undefined);
  const [cadCamera, setCadCamera] = useState<CadPlanCamera>();
  const [imported, setImported] = useState<{
    sourceId: string;
    report: NormalizationReport;
  }>();
  const actionLock = useRef(false);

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
    setView(status==="ready_for_design"&&!initialStudio.current?"layout":undefined);
    setDrawingOpen(false);
    lastCamera.current=undefined;
    setCameraLink(true);
  }, [sourceId]);

  useEffect(() => {
    setCadCamera(undefined);
    if (!matchingDrawing || !registration) return;
    let unsubscribe: (() => void) | undefined;
    const updateLayout = () => {
      unsubscribe?.();
      const viewport = matchingDrawing.view.modelViewport;
      setModelSpace(!!viewport);
      if (!viewport || !cameraLink) {
        setCadCamera(undefined);
        return;
      }
      if(lastCamera.current)viewport.setCamera(toCadSourceCamera(lastCamera.current,registration));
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
    setSelection(issue.ref ? { ...issue.ref } : null);
    setIssuePoint(issue.point && { ...issue.point });
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(".fp-pixi")
        ?.focus({ preventScroll: true }),
    );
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

  const editorVisible = step === "layout" || (!!save.draft && !version);
  useEffect(() => {
    if (!editorVisible || !publishedCad) return;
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

  useEffect(()=>{if(cadCamera)lastCamera.current=cadCamera},[cadCamera]);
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
    if (!view?.modelViewport || !factor || !cameraLink) {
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
  const modelVisible =
    (step === "model" && (!!review?.report.passed || approved)) ||
    (step === "studio" && approved);
  const mayInspectModel =
    !!saved && hasModelStage && status !== "ready_for_design";

  if (
    save.base &&
    editorDocument &&
    (status !== "processing" || job?.kind === "validate")
  ) {
    return (
      <Suspense fallback={<p role="status">Opening floor plan...</p>}>
        <Studio
          key={sourceId}
          projectId={id}
          approvedVersion={approved?saved?.id:undefined}
          designing={approved&&step==="studio"}
          switchMode={design=>setView(design?undefined:"layout")}
          name={project.name}
          save={save}
          camera={cadCamera}
          sync={syncPlanCamera}
          lines={snapLines}
          layer={drawingLayer}
          underlayUrl={underlayUrl}
          modelReview={status === "model_review"}
          focus={selection}
          issue={issuePoint}
          source={
            isCad && sourceId ? (
              <CadDrawingPanel
                key={sourceId}
                projectId={id}
                sourceId={sourceId}
                onReady={setDrawing}
                onDrawingLayer={setDrawingLayer}
                onTrace={undefined}
                busy={busy}
                onExtract={() => {}}
              />
            ) : null
          }
          review={
            <>
              {pending && <p role="status">{pending}</p>}
              {actionError && <p role="alert">{actionError}</p>}
              {syncError && (
                <button onClick={() => void refresh()}>
                  {syncError} &middot; Retry
                </button>
              )}
              {job && <JobStatus job={job} retry={retry} busy={!!pending} />}
              {dirty && <p>Save your changes before validating.</p>}
              {underlay && (
                <button onClick={sourceQueries.refresh}>
                  Refresh underlay link
                </button>
              )}
              {saved && status !== "ready_for_design" && (
                <>
                  {cad && !cad.dimensionsConfirmed ? (
                    <button disabled={busy} onClick={confirmDimensions}>
                      Confirm reviewed CAD dimensions
                    </button>
                  ) : !review?.report.passed ? (
                    <button
                      className="fp-review"
                      disabled={busy || cadBlocked}
                      onClick={() => validate("review")}
                    >
                      Run layout validation
                    </button>
                  ) : status === "layout_review" ? (
                    <button
                      className="fp-review"
                      disabled={busy}
                      onClick={() => transition("model_review")}
                    >
                      Generate 3D model
                    </button>
                  ) : final?.report.passed ? (
                    <button
                      className="fp-review"
                      disabled={busy}
                      onClick={() => transition("ready_for_design")}
                    >
                      Continue to Design Studio
                    </button>
                  ) : (
                    <button
                      className="fp-review"
                      disabled={busy}
                      onClick={() => validate("final")}
                    >
                      Run final validation
                    </button>
                  )}
                </>
              )}
              {approved && <p>Validation passed. Open Design Studio from the toolbar.</p>}
              <button
                type="button"
                disabled={busy || dirty}
                onClick={() => setScanOpen(true)}
              >
                Scan house
              </button>
              {scanOpen && (
                <ScannerDialog id={id} replacing onClose={() => setScanOpen(false)} />
              )}
              {cadBlocked && (
                <p>
                  Review the suggested dimensions and structural elevations
                  before validation.
                </p>
              )}
              {final && (
                <ValidationReport validation={final} onIssue={showIssue} />
              )}
              {review && (
                <ValidationReport validation={review} onIssue={showIssue} />
              )}
              {currentImport && <ImportSummary report={currentImport} />}
              {publishedCad && (
                <details>
                  <summary>
                    Original drawing checks (
                    {publishedCad.importChecks?.length ?? 0})
                  </summary>
                  {publishedCad.importChecks?.map((key) => (
                    <p key={key}>{importAdvice[key]}</p>
                  ))}
                </details>
              )}
              {draftJunctions.map((issue, i) => (
                <button key={i} onClick={() => showIssue(issue)}>
                  {issue.message}
                </button>
              ))}
              {cadDraft && publishedCad && (
                <CadDraftReview
                  projectId={id}
                  sourceId={publishedCad.traceRef.sourceId}
                  originVersionId={publishedCad.traceRef.floorplanVersionId}
                  view={matchingDrawing?.view}
                  draft={cadDraft}
                  onSelect={select}
                  onLocate={(p) => {
                    select(null);
                    setIssuePoint({ ...p });
                  }}
                  onReject={
                    saved && !busy && status === "layout_review"
                      ? () => {
                          if (
                            confirm(
                              "Return to layer selection? Saved versions stay in project history.",
                            )
                          )
                            void act("Opening layer selection...", () =>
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
                      : undefined
                  }
                />
              )}
              {saved?.cadV3 && (
                <button
                  disabled={busy}
                  onClick={() => void save.save(saved.cadV3!.draft)}
                >
                  Save CAD draft
                </button>
              )}
              {status !== "ready_for_design" && (
                <button disabled={busy || dirty} onClick={uploadAgain}>
                  Upload again
                </button>
              )}
            </>
          }
        />
      </Suspense>
    );
  }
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
        <DraftLayoutChoice id={id} onSubmitted={refresh} />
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
      </div>
      {step !== "studio" && !directCad && modelVisible && saved && (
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
