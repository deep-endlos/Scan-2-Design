import { lazy, Suspense, useMemo, useState } from "react";
import {
  CAD_DESIGN_DEFAULTS,
  roomTypeSchema,
  type CadEditableDraft,
  type CadTraceRef,
  type VersionValidation,
} from "@scan-design/shared";
import { useCadTrace } from "./useCadTrace";
import type { PlanSelection } from "../editor2d";
import {
  CadDraftFields,
  CadStructuralAlerts,
} from "../editor2d/CadDraftFields";
import {
  prepareCadPreview,
  previewDimensions,
  roomsWithoutAccess,
  type PreviewDimensions,
} from "./cad-preview";

const ModelPreview = lazy(() => import("./ModelPreview"));
const fields = [
  ["ceilingHeightMm", "Ceiling height"],
  ["doorHeightMm", "Door height"],
  ["windowHeightMm", "Window height"],
  ["windowSillMm", "Window sill"],
] as const;

function WallEvidence({
  trace,
  walls,
  select,
  selection,
}: {
  trace: ReturnType<typeof useCadTrace>;
  walls: CadEditableDraft["level"]["walls"];
  select: (next: PlanSelection) => void;
  selection: PlanSelection | null;
}) {
  const { state, retry } = trace;
  if (!state) return null;
  if ("error" in state)
    return (
      <p role="alert">
        Wall evidence unavailable.{" "}
        <button type="button" onClick={retry}>
          Retry
        </button>
      </p>
    );
  const inferred = new Set(
    state.trace.trace.elements
      .filter(
        (item) => item.kind === "wall" && item.thicknessBasis === "nominal",
      )
      .map((item) => item.id),
  );
  const retained = walls.filter((wall) => inferred.has(wall.id));
  if (!retained.length) return null;
  return (
    <details className="notice">
      <summary>Check estimated wall thickness ({retained.length})</summary>
      <p>
        These segments used an estimated thickness at import. Select a segment
        to highlight it, then check its width and any missing openings in 2D.
      </p>
      <div className="actions">
        {retained.map(({ id, thicknessMm }, index) => (
          <button
            type="button"
            key={id}
            aria-pressed={selection?.type === "wall" && selection.id === id}
            onClick={() => select({ type: "wall", id })}
          >
            Segment {index + 1} · {Math.round(thicknessMm)} mm
          </button>
        ))}
      </div>
    </details>
  );
}

export function CadModelPreview({
  traceRef,
  draft,
  disabled,
  selection,
  select,
  edit,
  save,
  review,
  validate,
  advance,
}: {
  traceRef: CadTraceRef | undefined;
  draft: CadEditableDraft;
  disabled: boolean;
  selection: PlanSelection | null;
  select: (next: PlanSelection) => void;
  edit: () => void;
  save: (next: CadEditableDraft) => void;
  review: VersionValidation | undefined;
  validate: () => void;
  advance: () => void;
}) {
  const [values, setValues] = useState<PreviewDimensions>(() =>
    previewDimensions(draft),
  );
  const result = useMemo(
    () => prepareCadPreview(draft, values),
    [draft, values],
  );
  const level = draft.level;
  const unconnectedRooms = roomsWithoutAccess(level);
  const doors = level.openings.filter((o) => o.kind === "door").length;
  const windows = level.openings.filter((o) => o.kind === "window").length;
  const otherOpenings = level.openings.length - doors - windows;
  const features = [...level.openings, ...level.structural];
  const selectedRoom = level.rooms.find((room) => room.id === selection?.id);
  const suggested = level.structural.some(
    (item) => item.status === "suggested",
  );
  const customizable = (kind: string) =>
    level.openings.some(
      (o) =>
        o.kind === kind &&
        (o.vertical.status === "unknown" || o.vertical.status === "assumed"),
    );
  const trace = useCadTrace(
    traceRef?.projectId ?? "",
    traceRef?.sourceId ?? "",
    traceRef?.floorplanVersionId ?? "",
  );
  const findings =
    trace.state && "trace" in trace.state
      ? trace.state.trace.trace.unresolved
      : [];
  const missing = findings.filter((f) => f.code === "REVIEW_ROOM_SIZE").length;
  const partial =
    missing > 0 ||
    findings.some((f) =>
      [
        "REVIEW_PARTIAL_PLAN",
        "REVIEW_ROOM_LABEL",
        "REVIEW_OPENING_TAG",
      ].includes(f.code),
    );
  const dangling = result.ok
    ? result.issues.filter((i) => i.code === "DANGLING_WALL").length
    : 0;
  function commit() {
    const confirmed = prepareCadPreview(draft, values, crypto.randomUUID());
    if (confirmed.ok && confirmed.changed) save(confirmed.draft);
  }
  return (
    <section className="cad-direct" aria-label="CAD model preview">
      <div>
        <div className="section-heading">
          <h2>
            {!result.ok
              ? "Check your floor plan"
              : partial || dangling >= 5
                ? "Partial model"
                : "3D preview"}
          </h2>
          <button type="button" onClick={edit}>
            Edit in 2D
          </button>
        </div>
        <p className="cad-counts">
          {level.rooms.length} enclosed rooms · {level.walls.length} wall
          segments · {doors} doors · {windows} windows
          {otherOpenings > 0 &&
            ` · ${otherOpenings} other opening${otherOpenings === 1 ? "" : "s"}`}
        </p>
        {partial && (
          <p className="notice">
            This preview includes only recovered geometry. Compare the room
            boundaries in 2D before continuing.
          </p>
        )}
        {result.ok ? (
          <div className="model-panel">
            <Suspense fallback={<p role="status">Building the 3D preview…</p>}>
              <ModelPreview
                document={result.document}
                cadDraft={result.draft}
                selection={selection}
                onSelect={select}
              />
            </Suspense>
          </div>
        ) : (
          <div className="notice error" role="alert">
            <p>{result.message}</p>
            <p>
              Check the heights or compare the layout with your original
              drawing. For missing walls, try a clean, single-floor DXF.
            </p>
          </div>
        )}
        {result.ok && unconnectedRooms.length > 0 && (
          <div className="notice">
            <p>
              No doorway detected for{" "}
              {unconnectedRooms.length === 1 ? "this space" : "these spaces"}.
              Check access against the drawing in 2D.
            </p>
            <div className="actions">
              {unconnectedRooms.map((room) => (
                <button
                  type="button"
                  key={room.id}
                  onClick={() => select({ type: "room", id: room.id })}
                >
                  {room.label || "Room " + (level.rooms.indexOf(room) + 1)}
                </button>
              ))}
            </div>
          </div>
        )}
        {result.ok && traceRef && (
          <WallEvidence
            trace={trace}
            walls={level.walls}
            selection={selection}
            select={select}
          />
        )}
        {partial && (
          <p className="notice" role="status">
            {missing > 0
              ? "Unmatched room sizes at import: " + missing + ". "
              : ""}
            Check the partial extraction against the drawing. Locate unresolved
            areas in the 2D extraction history.
          </p>
        )}
        {dangling > 0 && (
          <p className="notice" role="status">
            {dangling} unconnected wall ends. Open spaces may have no floor.
            Check these edges against the source in 2D.
          </p>
        )}
        {result.ok && result.issues.some((i) => i.code !== "DANGLING_WALL") && (
          <details className="notice">
            <summary>Other layout warnings</summary>
            {result.issues
              .filter((i) => i.code !== "DANGLING_WALL")
              .map((i, index) => (
                <p key={index}>{i.message}</p>
              ))}
          </details>
        )}
      </div>
      <aside className="panel cad-heights">
        <h3>Model dimensions</h3>
        <p>
          Preview values in millimetres. Measured and individually entered
          heights stay unchanged.
        </p>
        {fields.map(([key, label]) => {
          if (
            key !== "ceilingHeightMm" &&
            !customizable(key === "doorHeightMm" ? "door" : "window")
          )
            return null;
          return (
            <label key={key}>
              {label}
              <input
                type="number"
                min={key === "windowSillMm" ? 0 : 1}
                step="any"
                value={Number.isFinite(values[key]) ? values[key] : ""}
                disabled={disabled}
                onChange={(event) =>
                  setValues({
                    ...values,
                    [key]: event.currentTarget.valueAsNumber,
                  })
                }
              />
            </label>
          );
        })}
        {level.structural.some((s) => s.status !== "dismissed") && (
          <p>
            Missing column heights follow the ceiling. Suggested beams extend{" "}
            {CAD_DESIGN_DEFAULTS.beamDepthMm} mm below it.
          </p>
        )}
        {result.ok && result.changed ? (
          <>
            <p>Suggested dimensions are temporary until you save them.</p>
            <button
              type="button"
              className="primary"
              disabled={disabled}
              onClick={commit}
            >
              Save dimensions
            </button>
          </>
        ) : (
          result.ok &&
          !suggested && (
            <button
              type="button"
              className="primary"
              disabled={disabled}
              onClick={review?.report.passed ? advance : validate}
            >
              {review?.report.passed
                ? "Continue to model review"
                : "Validate saved model"}
            </button>
          )
        )}
        {result.ok && !result.changed && (
          <fieldset className="cad-inspector" disabled={disabled}>
            <label>
              Inspect an element
              <select
                value={selection?.type === "wall" ? "" : (selection?.id ?? "")}
                onChange={(event) => {
                  const id = event.currentTarget.value;
                  if (!id) return;
                  select({
                    id,
                    type: level.rooms.some((r) => r.id === id)
                      ? "room"
                      : level.openings.some((o) => o.id === id)
                        ? "opening"
                        : "structural",
                  });
                }}
              >
                <option value="" disabled>
                  Pick in 3D or choose here
                </option>
                {level.rooms.map((room, i) => (
                  <option key={room.id} value={room.id}>
                    {room.label || "Room " + (i + 1)} ·{" "}
                    {(room.areaSqMm / 1e6).toFixed(1)} m²
                  </option>
                ))}
                {features.map((item, i) => (
                  <option key={item.id} value={item.id}>
                    {item.kind} {i + 1}
                  </option>
                ))}
              </select>
            </label>
            {selectedRoom && (
              <label>
                Room type
                <select
                  value={selectedRoom.type ?? ""}
                  onChange={(event) => {
                    const type = roomTypeSchema.parse(
                      event.currentTarget.value,
                    );
                    save({
                      ...draft,
                      level: {
                        ...level,
                        rooms: level.rooms.map((room) =>
                          room.id === selectedRoom.id
                            ? { ...room, type }
                            : room,
                        ),
                      },
                    });
                  }}
                >
                  <option value="" disabled>
                    Choose room type
                  </option>
                  {roomTypeSchema.options.map((type) => (
                    <option key={type} value={type}>
                      {type.replaceAll("_", " ")}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <CadDraftFields
              level={level}
              selection={selection}
              onChange={(next) => save({ ...draft, level: next })}
            />
          </fieldset>
        )}
        {result.ok && !result.changed && suggested && (
          <fieldset disabled={disabled}>
            <CadStructuralAlerts
              level={level}
              onChange={(next) => save({ ...draft, level: next })}
              onSelect={select}
            />
          </fieldset>
        )}
        {!result.ok && (
          <button
            type="button"
            onClick={() => setValues(previewDimensions(draft))}
          >
            Reset preview dimensions
          </button>
        )}
        <p>
          Save dimensions to adjust individual openings and room types here. Use
          Edit in 2D for walls and source comparison.
        </p>
      </aside>
    </section>
  );
}
