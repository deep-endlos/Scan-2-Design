import { useEffect, useMemo, useRef, useState } from "react";
import { cadExtractionOverridesSchema } from "@scan-design/shared";
import type {
  CadArtifactAccess,
  CadExtractionOverrides,
  ApiRequestBody,
  JobResultFor,
} from "@scan-design/shared";
import { errorMessage, request } from "../api/client";
import {
  CadSourceViewer,
  createCadArtifactSource,
  type CadSourceView,
} from "../cad-source";
import { CadV3Review } from "./CadV3Review";

type Review = Extract<
  JobResultFor<"cad-process">["outcome"],
  { status: "review_required" }
>;
type Choices = ApiRequestBody<"extractCad">;

export function CadDrawingPanel({
  projectId,
  sourceId,
  onReady,
  onDrawingLayer,
  onTrace,
  review,
  reviewId,
  onExtract,
  onUploadAgain,
  busy,
}: {
  projectId: string;
  sourceId: string;
  onDrawingLayer: (el: HTMLElement | null) => void;
  onTrace:
    ((unit: ApiRequestBody<"startCadTrace">["unit"]) => void) | undefined;
  onReady: (
    drawing: { view: CadSourceView; access: CadArtifactAccess } | null,
  ) => void;
  review?: Review | undefined;
  reviewId?: string | undefined;
  onExtract: (choices: Choices) => void;
  /** Confirms and replaces the current source. */
  onUploadAgain?: (() => void) | undefined;
  busy: boolean;
}) {
  const [access, setAccess] = useState<CadArtifactAccess>();
  const [view, setView] = useState<CadSourceView | null>(null);
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [traceUnit, setTraceUnit] =
    useState<ApiRequestBody<"startCadTrace">["unit"]>();
  useEffect(() => {
    onDrawingLayer(
      view
        ? (viewport?.querySelector<HTMLElement>(".cad-source__drawing") ?? null)
        : null,
    );
    return () => onDrawingLayer(null);
  }, [onDrawingLayer, view, viewport]);

  const selected = access?.sourceId === sourceId ? access : undefined;
  const source = useMemo(
    () =>
      selected
        ? createCadArtifactSource(selected, (signal) =>
            request("getCadArtifact", {
              params: { id: projectId, sourceId },
              signal,
            }),
          )
        : null,
    [projectId, sourceId, selected],
  );

  useEffect(() => {
    const controller = new AbortController();
    void request("getCadArtifact", {
      params: { id: projectId, sourceId },
      signal: controller.signal,
    })
      .then((value) => {
        if (value.sourceId !== sourceId)
          throw new Error(
            "The verified artifact belongs to a different source.",
          );
        if (!controller.signal.aborted) setAccess(value);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      });
    return () => controller.abort();
  }, [projectId, sourceId, retry]);

  useEffect(() => {
    onReady(view && selected ? { view, access: selected } : null);
    return () => onReady(null);
  }, [onReady, selected, view]);

  return (
    <div className="cad-drawing-panel">
      <h3>Source drawing</h3>
      {error && (
        <p role="alert">
          {error}{" "}
          <button
            type="button"
            onClick={() => {
              setError(undefined);
              setRetry((value) => value + 1);
            }}
          >
            Retry source
          </button>
        </p>
      )}
      {!selected && !error && (
        <p role="status">Requesting the verified drawing…</p>
      )}
      {review && (
        <div className="cad-check" role="status">
          <strong>Automatic import paused</strong>
          <p>
            Check the drawing options below, trace over the CAD drawing at its
            real scale, or upload a cleaner plan.
          </p>
        </div>
      )}
      <div
        ref={(element) => {
          container.current = element;
          setViewport(element);
        }}
        className="cad-drawing-viewport"
      >
        {source && <CadSourceViewer source={source} onViewChange={setView} />}
      </div>
      {onTrace && view && (
        <details className="cad-trace-start">
          <summary>Trace manually from the CAD drawing</summary>
          <p>
            Start an empty layout with the original drawing underneath. Confirm
            the drawing unit first.
          </p>
          <label>
            Drawing unit
            <select
              value={traceUnit ?? ""}
              onChange={(event) =>
                setTraceUnit(
                  (event.target.value || undefined) as typeof traceUnit,
                )
              }
            >
              <option value="">Choose a unit</option>
              <option value="mm">Millimetres</option>
              <option value="cm">Centimetres</option>
              <option value="m">Metres</option>
              <option value="in">Inches</option>
              <option value="ft">Feet</option>
            </select>
          </label>
          <button
            type="button"
            disabled={!traceUnit || busy}
            onClick={() => traceUnit && onTrace(traceUnit)}
          >
            Start tracing
          </button>
        </details>
      )}
      {review?.v3 && (
        <CadV3Review
          key={reviewId}
          review={review}
          view={view}
          viewport={viewport}
          busy={busy}
          onExtract={onExtract}
          onFallback={onExtract}
          onUploadAgain={onUploadAgain}
        />
      )}
      {review && !review.v3 && (
        <CadChoices
          key={reviewId}
          review={review}
          view={view}
          busy={busy}
          onExtract={onExtract}
          visibleRegion={() => {
            const frame = container.current?.querySelector("iframe");
            if (
              !frame ||
              !view?.modelViewport ||
              frame.clientWidth <= 0 ||
              frame.clientHeight <= 0
            )
              return;
            return {
              min: view.cssToDrawing({ x: 0, y: frame.clientHeight }),
              max: view.cssToDrawing({ x: frame.clientWidth, y: 0 }),
            };
          }}
        />
      )}
    </div>
  );
}

const messages = {
  AMBIGUOUS_UNITS: "Confirm the drawing units.",
  AMBIGUOUS_REGION: "Choose the model-space region containing one floor.",
  AMBIGUOUS_WALL_MODE: "Confirm whether walls use centerlines or paired faces.",
  AMBIGUOUS_ROLE: "Assign the architectural layers.",
  AMBIGUOUS_OPENING: "Review opening layers and nearby walls in the source.",
  MISSING_DIMENSION: "Review missing dimensions in the source.",
  AMBIGUOUS_ROOM_LABEL: "Review room labels in the source.",
  INCOMPLETE_TOPOLOGY: "Review the region and wall layers for a closed layout.",
} satisfies Record<Review["reasons"][number], string>;

function CadChoices({
  review,
  view,
  busy,
  onExtract,
  visibleRegion,
}: {
  review: Review;
  view: CadSourceView | null;
  busy: boolean;
  onExtract: (choices: Choices) => void;
  visibleRegion: () => CadExtractionOverrides["regionWcs"];
}) {
  const [unit, setUnit] = useState<string>(review.overrides?.unit ?? "");
  const [mode, setMode] = useState<string>(review.overrides?.wallMode ?? "");
  const [region, setRegion] = useState(review.overrides?.regionWcs);
  const [layers, setLayers] = useState<Record<string, string>>(
    review.overrides?.layerRoles ?? {},
  );
  const [error, setError] = useState<string>();
  const suggested = review.inspection.suggestedRegionWcs;
  const isV3 = !!review.v3;
  const reasons = review.reasons;
  const reviewArea =
    !isV3 ||
    reasons.some((reason) =>
      ["AMBIGUOUS_REGION", "INCOMPLETE_TOPOLOGY", "AMBIGUOUS_ROLE"].includes(
        reason,
      ),
    );
  const reviewMode = !isV3 || reasons.includes("AMBIGUOUS_WALL_MODE");
  const reviewUnits = !isV3 || reasons.includes("AMBIGUOUS_UNITS");
  const canEditIncomplete = !isV3 && reasons.includes("INCOMPLETE_TOPOLOGY");

  function submit(engine: "v2" | "v3", editableDraft = false) {
    const choices = cadExtractionOverridesSchema.safeParse({
      ...(unit ? { unit } : {}),
      ...(mode ? { wallMode: mode } : {}),
      ...(region ? { regionWcs: region } : {}),
      ...(Object.keys(layers).length ? { layerRoles: layers } : {}),
    });
    if (
      engine === (isV3 ? "v3" : "v2") &&
      reasons.includes("AMBIGUOUS_REGION") &&
      !region
    ) {
      setError("Choose the drawing area first.");
      return;
    }
    if (
      !choices.success ||
      (engine === (isV3 ? "v3" : "v2") &&
        ((reasons.includes("AMBIGUOUS_UNITS") && !unit) ||
          (!isV3 && reasons.includes("AMBIGUOUS_WALL_MODE") && !mode)))
    ) {
      setError("Provide the drawing choices requested above.");
      return;
    }
    if (
      engine === "v3" &&
      JSON.stringify(choices.data) === JSON.stringify(review.overrides ?? {})
    ) {
      setError(
        "Change a drawing choice before running CAD V3 again, or try the CAD V2 fallback.",
      );
      return;
    }
    setError(undefined);
    onExtract({
      ...choices.data,
      engine,
      ...(editableDraft ? { editableDraft: true } : {}),
    });
  }

  return (
    <form
      className="cad-review-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit(isV3 ? "v3" : "v2");
      }}
    >
      <h3>{isV3 ? "CAD V3 extraction review" : "CAD V2 extraction review"}</h3>
      <ul>
        {review.reasons.map((reason) => (
          <li key={reason}>
            {isV3 && reason === "INCOMPLETE_TOPOLOGY"
              ? "No usable wall graph could be published. Tighten the area or check the wall layer roles."
              : messages[reason]}
          </li>
        ))}
      </ul>
      <div className="actions">
        {reviewUnits && (
          <label>
            Drawing units{" "}
            <select
              disabled={busy}
              value={unit}
              onChange={(event) => setUnit(event.target.value)}
            >
              <option value="">Automatic</option>
              {["in", "ft", "mm", "cm", "m"].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
        )}
        {reviewMode && (
          <label>
            Wall representation{" "}
            <select
              disabled={busy}
              value={mode}
              onChange={(event) => setMode(event.target.value)}
            >
              <option value="">Automatic</option>
              <option value="centerline">Centerlines</option>
              <option value="double_line">Paired faces</option>
            </select>
          </label>
        )}
      </div>
      {reviewArea && (
        <>
          <p>
            In Model, pan and zoom to frame one floor, then choose the visible
            area.
          </p>
          <div className="actions">
            {suggested && (
              <button
                type="button"
                disabled={!view || busy}
                onClick={() => {
                  if (view?.modelViewport) view.fitRegion(suggested);
                }}
              >
                Show suggested area
              </button>
            )}
            {suggested && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setRegion(suggested)}
              >
                Use suggested area
              </button>
            )}
            <button
              type="button"
              disabled={!view || busy}
              onClick={() => {
                const visible = visibleRegion();
                if (visible) {
                  setRegion(visible);
                  setError(undefined);
                } else
                  setError(
                    "Switch the source drawing to Model to choose an area.",
                  );
              }}
            >
              Use visible area
            </button>
            {region && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setRegion(undefined)}
              >
                Clear area
              </button>
            )}
          </div>
          {region && (
            <p role="status">
              Selected drawing bounds {region.min.x.toFixed(2)},{" "}
              {region.min.y.toFixed(2)} to {region.max.x.toFixed(2)},{" "}
              {region.max.y.toFixed(2)}
            </p>
          )}
        </>
      )}
      <details>
        <summary>Override layer roles</summary>
        <div className="cad-review-layers">
          {review.inspection.layers
            .filter((layer) => layer.modelEntityCount > 0)
            .map(({ name }) => (
              <label key={name}>
                {name}{" "}
                <select
                  value={layers[name] ?? ""}
                  disabled={busy}
                  onChange={({ target }) => {
                    const value = target.value;
                    setLayers((previous) => {
                      const next = { ...previous };
                      if (value) next[name] = value;
                      else delete next[name];
                      return next;
                    });
                  }}
                >
                  <option value="">Automatic</option>
                  {["wall", "door", "window", "column", "beam", "ignore"].map(
                    (role) => (
                      <option key={role}>{role}</option>
                    ),
                  )}
                </select>
              </label>
            ))}
        </div>
      </details>
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <button className="primary" type="submit" disabled={busy}>
          {isV3 ? "Retry CAD V3 with choices" : "Extract selected floor"}
        </button>
        {isV3 && (
          <button type="button" disabled={busy} onClick={() => submit("v2")}>
            Try CAD V2 fallback
          </button>
        )}
      </div>
      {canEditIncomplete && (
        <div className="actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => submit("v2", true)}
          >
            Edit extracted layout
          </button>
        </div>
      )}
    </form>
  );
}
