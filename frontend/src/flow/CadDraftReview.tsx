import { useEffect, useMemo, useRef } from "react";
import type { CadSourceView } from "../cad-source";
import { isDerivedSourceRef } from "@scan-design/shared";
import type {
  CadEditableDraft,
  CadStoredEvidence,
  Point,
} from "@scan-design/shared";
import { cadSceneDependencies } from "@scan-design/shared/scene";
import { useCadTrace } from "./useCadTrace";
import type { PlanSelection } from "../editor2d";

type Trace = CadStoredEvidence["trace"];
type SourceRef = Trace["elements"][number]["sourceRefs"][number];

function refKey({ handle, insertPath }: SourceRef) {
  return [
    ...insertPath.map(
      ({ handle, row, column }) => `${handle}[${row},${column}]`,
    ),
    handle,
  ].join("/");
}

function indexEvidence(trace: Trace, level: CadEditableDraft["level"]) {
  const retained = new Set(
    [...level.walls, ...level.openings, ...level.structural].map(
      ({ id }) => id,
    ),
  );
  const byCandidate = new Map<string, PlanSelection | null>();
  const bySource = new Map<string, PlanSelection | null>();
  for (const element of trace.elements) {
    if (!retained.has(element.id)) continue;
    const selection = { type: element.kind, id: element.id };
    for (const id of [element.id, ...element.candidateIds])
      index(byCandidate, id, selection);
    for (const ref of element.sourceRefs)
      index(bySource, refKey(ref), selection);
  }
  return { byCandidate, bySource };

  function index(
    map: Map<string, PlanSelection | null>,
    key: string,
    item: PlanSelection,
  ) {
    const old = map.get(key);
    if (old === undefined) map.set(key, item);
    else if (old?.id !== item.id) map.set(key, null);
  }
}

function uniqueMatch(
  index: Map<string, PlanSelection | null>,
  keys: Iterable<string>,
) {
  let result: PlanSelection | undefined;
  for (const key of keys) {
    const item = index.get(key);
    if (item === null || (item && result && result.id !== item.id)) return;
    if (item) result = item;
  }
  return result;
}

export function CadDraftReview({
  projectId,
  sourceId,
  originVersionId,
  view,
  draft,
  onSelect,
  onLocate,
  onReject,
}: {
  projectId: string;
  sourceId: string;
  originVersionId: string;
  view?: CadSourceView | undefined;
  draft: CadEditableDraft;
  onSelect: (selection: PlanSelection) => void;
  onLocate: (point: Point) => void;
  onReject?: (() => void) | undefined;
}) {
  const { state, retry } = useCadTrace(projectId, sourceId, originVersionId);

  const dependencies = cadSceneDependencies(draft);
  const dimensions = [
    {
      ids: dependencies.openingElevationIds,
      type: "opening",
      message: "Review opening height",
    },
    {
      ids: draft.level.structural
        .filter(
          ({ id, status }) =>
            status === "suggested" ||
            dependencies.structuralElevationIds.includes(id),
        )
        .map(({ id }) => id),
      type: "structural",
      message: "Review structural suggestion",
    },
    {
      ids: dependencies.structuralProjectionIds,
      type: "structural",
      message: "Inspect unsupported structural footprint",
    },
  ] as const;
  const trace = state && "trace" in state ? state.trace.trace : undefined;
  // Keep the selected option centered on first open and on resume.
  // Repeated autosaves and subsequent manual camera changes must not refit.
  const fitted = useRef<CadSourceView | null>(null);
  useEffect(() => {
    if (
      !view?.modelViewport ||
      !trace?.selected.regionWcs ||
      fitted.current === view
    )
      return;
    // The CAD viewer can restore the full-sheet camera during overlay setup.
    // Fit once after camera changes settle, then leave navigation to the user.
    let timer: number;
    const scheduleFit = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        unsubscribe();
        if (!view.modelViewport) return;
        const { min, max } = trace.selected.regionWcs;
        const gutter = Math.max(max.x - min.x, max.y - min.y) * 0.045;
        view.fitRegion({
          min: { x: min.x - gutter, y: min.y - gutter },
          max: { x: max.x + gutter, y: max.y + gutter },
        });
        fitted.current = view;
      }, 250);
    };
    const unsubscribe = view.modelViewport.onCameraChange(scheduleFit);
    scheduleFit();
    return () => {
      unsubscribe();
      window.clearTimeout(timer);
    };
  }, [view, trace]);
  const unresolvedAreas =
    trace?.unresolved.filter(
      (f) =>
        f.pointMm &&
        [
          "REVIEW_OPENING_TAG",
          "REVIEW_ROOM_LABEL",
          "REVIEW_ROOM_SIZE",
        ].includes(f.code),
    ) ?? [];
  const evidence = useMemo(
    () => trace && indexEvidence(trace, draft.level),
    [trace, draft.level],
  );
  // Legacy and R12 drawings may have no entity handles. Their source links
  // use derived references, which locate an entity only approximately.
  const approximate = useMemo(
    () =>
      !!trace &&
      trace.elements.some(({ sourceRefs }) =>
        sourceRefs.some(isDerivedSourceRef),
      ),
    [trace],
  );
  const kinds = new Map(
    [...draft.level.openings, ...draft.level.structural].map(({ id, kind }) => [
      id,
      kind,
    ]),
  );
  return (
    <>
      {trace &&
        (trace.strategy === "geometry" || trace.strategy === "confirmed") && (
          <div className="notice">
            <p role="status">
              Assisted CAD draft. Compare the recognized walls and openings with
              the source drawing before generating 3D.
            </p>
            {onReject && (
              <button type="button" onClick={onReject}>
                Choose the layers myself
              </button>
            )}
          </div>
        )}
      {unresolvedAreas.length > 0 && (
        <details className="notice" open>
          <summary>
            Check these areas from the import ({unresolvedAreas.length})
          </summary>
          <div className="actions">
            {unresolvedAreas.map((f, i) => (
              <button
                type="button"
                key={i}
                onClick={() => onLocate(f.pointMm!)}
              >
                Locate{" "}
                {f.code === "REVIEW_OPENING_TAG"
                  ? "opening"
                  : f.code === "REVIEW_ROOM_SIZE"
                    ? "room size"
                    : "room label"}{" "}
                {i + 1}
              </button>
            ))}
          </div>
        </details>
      )}
      {approximate && (
        <p className="notice" role="note">
          This drawing has no entity handles, so links to the source drawing are
          approximate.
        </p>
      )}
      {dimensions.some(({ ids }) => ids.length > 0) && (
        <details className="notice" open>
          <summary>Vertical dimensions and structural review</summary>
          <ul className="issue-list">
            {dimensions.flatMap(({ ids, type, message }) =>
              ids.map((id) => {
                const kind = kinds.get(id);
                return (
                  <li key={id}>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => onSelect({ type, id })}
                    >
                      {message} {kind ? `(${kind})` : ""}
                    </button>
                  </li>
                );
              }),
            )}
          </ul>
        </details>
      )}
      <details className="notice">
        <summary>
          Extraction history{" "}
          {trace ? `(${trace.unresolved.length} findings)` : ""}
        </summary>
        {!state && <p role="status">Loading extraction evidence…</p>}
        {state && "error" in state && (
          <>
            <p role="alert">{state.error}</p>
            <button type="button" onClick={retry}>
              Retry
            </button>
          </>
        )}
        {trace && evidence && (
          <ul className="issue-list">
            {trace.unresolved.map((finding, index) => {
              const refs = new Set(finding.sourceRefs.map(refKey));
              const item =
                uniqueMatch(evidence.byCandidate, finding.candidateIds) ??
                uniqueMatch(evidence.bySource, refs);
              return (
                <li key={`${finding.code}:${index}`}>
                  {finding.code === "REVIEW_ROOM_SIZE"
                    ? "Room size does not match a recovered room"
                    : finding.code === "REVIEW_OPENING_TAG"
                      ? "Opening tag needs review"
                      : finding.code === "REVIEW_PARTIAL_PLAN"
                        ? "Partial plan from measured wall pairs"
                        : finding.code === "UNRESOLVED_WINDOW_SPAN"
                          ? "Unresolved window span"
                          : finding.code === "REVIEW_NON_BUILDING_GEOMETRY" ||
                              finding.code === "REVIEW_CASEWORK_OR_FURNITURE"
                            ? "Optional review of excluded geometry"
                            : finding.code.toLowerCase().replaceAll("_", " ")}
                  {refs.size > 0 && (
                    <> · DXF {Array.from(refs).slice(0, 4).join(", ")}</>
                  )}
                  {item && (
                    <button type="button" onClick={() => onSelect(item)}>
                      Select plan element
                    </button>
                  )}
                  {finding.pointMm && (
                    <button
                      type="button"
                      onClick={() => onLocate(finding.pointMm!)}
                    >
                      Locate on plan
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </details>
    </>
  );
}
