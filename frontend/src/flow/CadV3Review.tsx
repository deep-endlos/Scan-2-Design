import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cadExtractionOverridesSchema } from "@scan-design/shared";
import type {
  ApiRequestBody,
  CadExtractionOverrides,
  JobResultFor,
} from "@scan-design/shared";
import type { CadSourceView } from "../cad-source";

type Review = Extract<
  JobResultFor<"cad-process">["outcome"],
  { status: "review_required" }
>;
type Choices = ApiRequestBody<"extractCad">;
type Region = NonNullable<CadExtractionOverrides["regionWcs"]>;
type Reason = Review["reasons"][number];

/** Plain-language headings. Internal review codes never reach the user. */
const headings: Record<Reason, string> = {
  AMBIGUOUS_REGION: "Choose the floor plan",
  // The engine could not tell which lines are walls. It does not identify
  // the kind of drawing, so the copy must not claim it is not a floor plan.
  AMBIGUOUS_ROLE: "We couldn't tell what this drawing shows",
  AMBIGUOUS_UNITS: "Which unit was this drawing made in?",
  AMBIGUOUS_WALL_MODE: "How are the walls drawn?",
  INCOMPLETE_TOPOLOGY: "We couldn't find the walls",
  AMBIGUOUS_OPENING: "We need a little help with this drawing",
  MISSING_DIMENSION: "We need a little help with this drawing",
  AMBIGUOUS_ROOM_LABEL: "We need a little help with this drawing",
};
const priority: Reason[] = [
  "AMBIGUOUS_ROLE",
  "AMBIGUOUS_UNITS",
  "AMBIGUOUS_REGION",
  "INCOMPLETE_TOPOLOGY",
  "AMBIGUOUS_WALL_MODE",
  "AMBIGUOUS_OPENING",
  "MISSING_DIMENSION",
  "AMBIGUOUS_ROOM_LABEL",
];
const units = [
  ["mm", "Millimetres"],
  ["cm", "Centimetres"],
  ["m", "Metres"],
  ["in", "Inches"],
  ["ft", "Feet"],
] as const;
const roles = ["wall", "door", "window", "column", "beam", "ignore"] as const;
const roleNames: Record<(typeof roles)[number], string> = {
  wall: "Walls",
  door: "Doors",
  window: "Windows",
  column: "Columns",
  beam: "Beams",
  ignore: "Ignore",
};

const sameRegion = (a?: Region, b?: Region) =>
  !!a &&
  !!b &&
  a.min.x === b.min.x &&
  a.min.y === b.min.y &&
  a.max.x === b.max.x &&
  a.max.y === b.max.y;

export function CadV3Review({
  review,
  view,
  viewport,
  busy,
  onExtract,
  onFallback,
  onUploadAgain,
}: {
  review: Review;
  view: CadSourceView | null;
  viewport: HTMLElement | null;
  busy: boolean;
  onExtract: (choices: Choices) => void;
  onFallback: (choices: Choices) => void;
  onUploadAgain?: (() => void) | undefined;
}) {
  const reasons = review.reasons;
  const primary = priority.find((reason) => reasons.includes(reason))!;
  const needsRegion =
    reasons.includes("AMBIGUOUS_REGION") ||
    reasons.includes("INCOMPLETE_TOPOLOGY");
  const needsUnit = reasons.includes("AMBIGUOUS_UNITS");
  const needsMode = reasons.includes("AMBIGUOUS_WALL_MODE");
  const unrecognised = reasons.includes("AMBIGUOUS_ROLE");
  const candidates = useMemo(() => {
    const ranked = review.inspection.candidateRegionsWcs ?? [];
    const suggested = review.inspection.suggestedRegionWcs;
    return ranked.length ? ranked : suggested ? [suggested] : [];
  }, [review.inspection]);
  const previous = review.overrides ?? {};
  const reviewScale =
    unrecognised && !!previous.unit && !previous.manualLayerReview;
  const [region, setRegion] = useState<Region | undefined>(
    previous.regionWcs ??
      (reasons.includes("AMBIGUOUS_REGION") ? candidates[0] : undefined),
  );
  const [drawing, setDrawing] = useState(false);
  const [unit, setUnit] = useState<string>(previous.unit ?? "");
  const [mode, setMode] = useState<string>(previous.wallMode ?? "");
  const [layers, setLayers] = useState<Record<string, string>>(
    previous.layerRoles ?? {},
  );
  const [showLayers, setShowLayers] = useState(false);
  const [error, setError] = useState<string>();
  const chosen = candidates.findIndex((item) => sameRegion(item, region));

  useEffect(() => {
    // Candidate regions are model-space bounds.
    if (needsRegion && view && !view.modelViewport) showModel(view);
  }, [needsRegion, view]);

  function choices(): CadExtractionOverrides | undefined {
    const parsed = cadExtractionOverridesSchema.safeParse({
      ...(unit ? { unit } : {}),
      ...(mode ? { wallMode: mode } : {}),
      ...(region ? { regionWcs: region } : {}),
      ...(Object.keys(layers).length ? { layerRoles: layers } : {}),
    });
    return parsed.success ? parsed.data : undefined;
  }

  function submit() {
    const data = choices();
    if (!data) return setError("Check the options you chose.");
    if (reasons.includes("AMBIGUOUS_REGION") && !region)
      return setError("Click the floor plan to use, or draw the area.");
    if (needsUnit && !unit)
      return setError("Choose the unit the drawing was made in.");
    if (previous.manualLayerReview && !Object.values(layers).includes("wall"))
      return setError("Choose at least one wall layer.");
    if (JSON.stringify(data) === JSON.stringify(previous))
      return setError(
        unrecognised
          ? "Choose which layers hold the walls, or upload another file."
          : "Choose a different area or option, then continue.",
      );
    setError(undefined);
    onExtract({ ...data, engine: "v3" });
  }

  return (
    <form
      className="cad-review-form"
      aria-label="Drawing questions"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <h3>
        {previous.manualLayerReview
          ? "Choose the drawing layers"
          : headings[primary]}
      </h3>
      {unrecognised && (
        <>
          <p>
            We could not tell which lines are walls, so we cannot build a layout
            from this drawing automatically. It may still be a floor plan.
          </p>
          <p>
            If it is a floor plan, choose which layers hold the walls, doors and
            windows. If it is another kind of drawing, such as a structural or
            services layout, upload the architectural floor plan instead.
          </p>
        </>
      )}
      {(needsUnit || reviewScale) && (
        <label>
          {needsUnit
            ? "We could not tell what unit this drawing uses."
            : "Check the drawing unit before retrying wall detection."}{" "}
          <select
            disabled={busy}
            value={unit}
            onChange={(event) => setUnit(event.target.value)}
          >
            <option value="">Choose a unit</option>
            {units.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      {needsMode && (
        <label>
          Each wall is drawn as{" "}
          <select
            disabled={busy}
            value={mode}
            onChange={(event) => setMode(event.target.value)}
          >
            <option value="">Let us decide</option>
            <option value="double_line">two parallel lines</option>
            <option value="centerline">a single line</option>
          </select>
        </label>
      )}
      {needsRegion && (
        <section aria-label="Floor plan area" className="cad-region-choice">
          <p>
            {reasons.includes("AMBIGUOUS_REGION")
              ? candidates.length > 1
                ? "We found more than one drawing on this sheet. Click the floor plan to use."
                : "This sheet holds more than one drawing. Check the suggested floor plan, or draw the area around it."
              : "Draw the area around the floor plan of one level so we can look for its walls again."}
          </p>
          {candidates.length > 0 && (
            <div className="actions" role="group" aria-label="Floor plans">
              {candidates.map((candidate, index) => (
                <button
                  key={index}
                  type="button"
                  aria-pressed={index === chosen}
                  disabled={busy}
                  onClick={() => {
                    setRegion(candidate);
                    setDrawing(false);
                    setError(undefined);
                  }}
                >
                  Floor plan {index + 1}
                  {index === 0 ? " (suggested)" : ""}
                </button>
              ))}
            </div>
          )}
          <div className="actions">
            <button
              type="button"
              aria-pressed={drawing}
              disabled={busy || !view}
              onClick={() => {
                if (view && !view.modelViewport) showModel(view);
                setDrawing(!drawing);
              }}
            >
              {drawing ? "Cancel drawing" : "Draw the area"}
            </button>
          </div>
          <p role="status">
            {drawing
              ? "Drag a rectangle around the floor plan on the drawing."
              : chosen >= 0
                ? `Selected: floor plan ${chosen + 1}.`
                : region
                  ? "Selected: the area you drew."
                  : "No floor plan selected yet."}
          </p>
          {viewport &&
            view &&
            createPortal(
              <RegionOverlay
                viewport={viewport}
                view={view}
                regions={candidates}
                selected={region}
                drawn={chosen < 0 ? region : undefined}
                drawing={drawing}
                onSelect={(next) => {
                  setRegion(next);
                  setDrawing(false);
                  setError(undefined);
                }}
              />,
              viewport,
            )}
        </section>
      )}
      {(showLayers || unrecognised) && (
        <details
          open={showLayers}
          onToggle={(event) =>
            setShowLayers((event.target as HTMLDetailsElement).open)
          }
        >
          <summary>Choose the layers myself</summary>
          <LayerRoles
            review={review}
            layers={layers}
            busy={busy}
            onChange={setLayers}
          />
        </details>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        {!unrecognised ||
        showLayers ||
        (reviewScale && unit !== previous.unit) ? (
          <button className="primary" type="submit" disabled={busy}>
            Continue
          </button>
        ) : null}
        {onUploadAgain && (
          <button
            type="button"
            className={
              unrecognised && !showLayers && !reviewScale
                ? "primary"
                : undefined
            }
            disabled={busy}
            onClick={onUploadAgain}
          >
            Upload another file
          </button>
        )}
      </div>
      <details className="cad-more-options">
        <summary>More options</summary>
        <div className="actions">
          {!needsUnit && !reviewScale && (
            <label>
              Drawing unit{" "}
              <select
                disabled={busy}
                value={unit}
                onChange={(event) => setUnit(event.target.value)}
              >
                <option value="">Detected automatically</option>
                {units.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!needsMode && (
            <label>
              Each wall is drawn as{" "}
              <select
                disabled={busy}
                value={mode}
                onChange={(event) => setMode(event.target.value)}
              >
                <option value="">Let us decide</option>
                <option value="double_line">two parallel lines</option>
                <option value="centerline">a single line</option>
              </select>
            </label>
          )}
        </div>
        {!unrecognised && !showLayers && (
          <button type="button" onClick={() => setShowLayers(true)}>
            Choose the layers myself
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            const data = choices();
            if (data) onFallback({ ...data, engine: "v2" });
          }}
        >
          Try the previous importer
        </button>
      </details>
    </form>
  );
}

function showModel(view: CadSourceView) {
  const model = view.getLayouts().find(({ space }) => space === "model");
  if (model) view.setLayout(model.name);
}

function LayerRoles({
  review,
  layers,
  busy,
  onChange,
}: {
  review: Review;
  layers: Record<string, string>;
  busy: boolean;
  onChange: (layers: Record<string, string>) => void;
}) {
  return (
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
                const next = { ...layers };
                if (target.value) next[name] = target.value;
                else delete next[name];
                onChange(next);
              }}
            >
              <option value="">Detected automatically</option>
              {roles.map((role) => (
                <option key={role} value={role}>
                  {roleNames[role]}
                </option>
              ))}
            </select>
          </label>
        ))}
    </div>
  );
}

type Box = { x: number; y: number; w: number; h: number };

/**
 * Outlines candidate floor plans over the source drawing and lets the user
 * click one, or drag a rectangle in "Draw the area" mode. Positions follow
 * pan and zoom on each animation frame while the question is open.
 */
function RegionOverlay({
  viewport,
  view,
  regions,
  selected,
  drawn,
  drawing,
  onSelect,
}: {
  viewport: HTMLElement;
  view: CadSourceView;
  regions: Region[];
  selected: Region | undefined;
  drawn: Region | undefined;
  drawing: boolean;
  onSelect: (region: Region) => void;
}) {
  const [layout, setLayout] = useState<{ frame: Box; boxes: Box[] }>();
  const [drag, setDrag] = useState<{ a: Box; b: Box }>();
  const fitted = useRef(false);

  useEffect(() => {
    if (fitted.current || !view.modelViewport || regions.length < 2) return;
    fitted.current = true;
    const xs = regions.flatMap(({ min, max }) => [min.x, max.x]);
    const ys = regions.flatMap(({ min, max }) => [min.y, max.y]);
    view.fitRegion({
      min: { x: Math.min(...xs), y: Math.min(...ys) },
      max: { x: Math.max(...xs), y: Math.max(...ys) },
    });
  });

  useEffect(() => {
    let frameId = 0;
    let last = "";
    const tick = () => {
      const iframe = viewport.querySelector("iframe");
      if (iframe && view.modelViewport) {
        try {
          const outer = viewport.getBoundingClientRect();
          const inner = iframe.getBoundingClientRect();
          const next = {
            frame: {
              x: inner.left - outer.left,
              y: inner.top - outer.top,
              w: inner.width,
              h: inner.height,
            },
            boxes: [...regions, ...(drawn ? [drawn] : [])].map(
              ({ min, max }) => {
                const a = view.drawingToCss(min);
                const b = view.drawingToCss(max);
                return {
                  x: Math.min(a.x, b.x),
                  y: Math.min(a.y, b.y),
                  w: Math.abs(b.x - a.x),
                  h: Math.abs(b.y - a.y),
                };
              },
            ),
          };
          const key = JSON.stringify(next);
          if (key !== last) {
            last = key;
            setLayout(next);
          }
        } catch {
          // The view was disposed; the next ready view replaces this overlay.
        }
      } else if (last) {
        last = "";
        setLayout(undefined);
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [viewport, view, regions, drawn]);

  if (!layout) return null;
  const { frame, boxes } = layout;
  const point = (event: React.PointerEvent<HTMLDivElement>): Box => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
      w: 0,
      h: 0,
    };
  };
  return (
    <div
      className="cad-region-overlay"
      data-drawing={drawing || undefined}
      style={{
        left: frame.x,
        top: frame.y,
        width: frame.w,
        height: frame.h,
      }}
      onPointerDown={(event) => {
        if (!drawing) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const a = point(event);
        setDrag({ a, b: a });
      }}
      onPointerMove={(event) => {
        if (drawing && drag) setDrag({ ...drag, b: point(event) });
      }}
      onPointerUp={(event) => {
        if (!drawing || !drag) return;
        const b = point(event);
        setDrag(undefined);
        if (Math.abs(b.x - drag.a.x) < 8 || Math.abs(b.y - drag.a.y) < 8)
          return;
        const p = view.cssToDrawing({ x: drag.a.x, y: drag.a.y });
        const q = view.cssToDrawing({ x: b.x, y: b.y });
        onSelect({
          min: { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y) },
          max: { x: Math.max(p.x, q.x), y: Math.max(p.y, q.y) },
        });
      }}
    >
      {!drawing &&
        boxes.slice(0, regions.length).map((box, index) => (
          <div
            key={index}
            aria-hidden="true"
            className="cad-region-candidate"
            data-selected={sameRegion(regions[index], selected) || undefined}
            data-candidate={index + 1}
            style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
            onClick={() => onSelect(regions[index]!)}
          >
            <span>
              {index + 1}
              {index === 0 ? " · suggested" : ""}
            </span>
          </div>
        ))}
      {!drawing && drawn && boxes[regions.length] && (
        <div
          aria-hidden="true"
          className="cad-region-candidate"
          data-selected
          style={{
            left: boxes[regions.length]!.x,
            top: boxes[regions.length]!.y,
            width: boxes[regions.length]!.w,
            height: boxes[regions.length]!.h,
          }}
        >
          <span>Your area</span>
        </div>
      )}
      {drag && (
        <div
          className="cad-region-drag"
          style={{
            left: Math.min(drag.a.x, drag.b.x),
            top: Math.min(drag.a.y, drag.b.y),
            width: Math.abs(drag.b.x - drag.a.x),
            height: Math.abs(drag.b.y - drag.a.y),
          }}
        />
      )}
    </div>
  );
}
