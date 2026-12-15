import { cadOpeningFit } from "@scan-design/shared/scene";
import { useEffect, useMemo, useState } from "react";
import {
  CAD_V3_LEVEL_DATUM,
  type CadEditableDraft,
  type CadVerticalEvidence,
} from "@scan-design/shared";
import type { PlanSelection } from "./commands";
import {
  assumeDefault,
  cadDesignDefaults,
  enteredRange,
  reconfirmation,
  suggestedRange,
  verticalOrigin,
  verticalOriginLabel,
} from "./cad-dimension-suggestions";

type Level = CadEditableDraft["level"];
type Opening = Level["openings"][number];
type Structure = Level["structural"][number];
const openingKinds = ["door", "window", "arch", "opening"] as const;

export const unknownCadElevation: CadVerticalEvidence = {
  status: "unknown",
  reason: "no_elevation_data",
  sourceRefs: [],
};

/**
 * One action accepts every pending suggested dimension (openings, columns and
 * beams) as assumptions under a single shared confirmation ID. The same action
 * reconfirms accepted defaults that a ceiling change made stale, at the
 * policy's value for the new ceiling.
 */
export function CadDimensionSuggestions({
  level,
  onChange,
}: {
  level: Level;
  onChange: (level: Level) => void;
}) {
  const { openings, structural, walls, ceilingHeightMm } = level;
  const pending = useMemo(() => {
    const heights = new Map(
      walls.map((wall) => [wall.id, wall.heightMm ?? ceilingHeightMm]),
    );
    const features = [
      ...openings,
      ...structural.filter(({ status }) => status !== "dismissed"),
    ];
    return features.flatMap((feature) => {
      const fresh = suggestedRange(feature, ceilingHeightMm);
      const stale = fresh
        ? undefined
        : reconfirmation(feature, ceilingHeightMm);
      const proposal = fresh ?? stale?.proposal;
      if (!fresh && !stale) return [];
      const height =
        "wallId" in feature ? heights.get(feature.wallId) : undefined;
      return [
        {
          id: feature.id,
          sourceRefs: feature.vertical.sourceRefs,
          proposal,
          reconfirm: !!stale,
          fits: !!proposal && (height == null || proposal.topMm <= height),
        },
      ];
    });
  }, [openings, structural, walls, ceilingHeightMm]);
  if (!pending.length) return null;
  const eligible = pending.flatMap(({ fits, proposal, ...item }) =>
    fits && proposal ? [{ ...item, proposal }] : [],
  );
  const stale = pending.filter(({ reconfirm }) => reconfirm);
  const fresh = pending.length - stale.length;
  const defaults = cadDesignDefaults;
  const hasStructure = structural.some(({ status }) => status !== "dismissed");
  return (
    <section className="notice" aria-label="Suggested dimensions">
      {fresh > 0 && (
        <p>
          Heights are not in a 2D drawing, so we suggest standard values: doors{" "}
          {defaults.doorHeightMm} mm high, windows {defaults.windowHeightMm} mm
          high on a {defaults.windowSillMm} mm sill
          {hasStructure
            ? `, columns floor to ceiling and beams ${defaults.beamDepthMm} mm deep below the ceiling`
            : ""}
          . They are saved as suggested defaults, and you can change any of them
          later.
        </p>
      )}
      {stale.length > 0 && (
        <p>
          The ceiling height changed. {stale.length}{" "}
          {stale.length === 1 ? "suggested height" : "suggested heights"} you
          accepted for the previous ceiling need reconfirming before 3D. Values
          you entered or that were measured stay as they are.
        </p>
      )}
      <button
        type="button"
        disabled={!eligible.length}
        onClick={() => {
          const confirmationId = crypto.randomUUID();
          const accepted = new Map(
            eligible.map(({ id, proposal, sourceRefs }) => [
              id,
              assumeDefault(proposal, sourceRefs, confirmationId),
            ]),
          );
          const apply = <T extends Opening | Structure>(feature: T): T => {
            const vertical = accepted.get(feature.id);
            return vertical ? { ...feature, vertical } : feature;
          };
          onChange({
            ...level,
            openings: openings.map(apply),
            structural: structural.map(apply),
          });
        }}
      >
        {fresh > 0
          ? "Accept all suggested dimensions"
          : "Reconfirm suggested dimensions"}
      </button>
      {eligible.length < pending.length && (
        <p>
          No standard height fits some openings under this ceiling. Enter their
          heights individually.
        </p>
      )}
    </section>
  );
}

/** Columns and beams found in the drawing, confirmed together in one step. */
export function CadStructuralAlerts({
  level,
  onChange,
  onSelect,
}: {
  level: Level;
  onChange: (level: Level) => void;
  onSelect: (selection: PlanSelection) => void;
}) {
  const suggested = level.structural.filter(
    ({ status }) => status === "suggested",
  );
  if (!suggested.length) return null;
  const count = (kind: Structure["kind"]) =>
    suggested.filter((item) => item.kind === kind).length;
  const describe = (kind: Structure["kind"], name: string) => {
    const n = count(kind);
    return n ? `${n} possible ${name}${n === 1 ? "" : "s"}` : undefined;
  };
  const found = [describe("column", "column"), describe("beam", "beam")]
    .filter(Boolean)
    .join(" and ");
  return (
    <section className="notice" aria-label="Structural alerts">
      <p>
        We found {found}. Confirm them to include them in the 3D model, or
        select one to change or dismiss it. These come from the drawing and are
        not a structural survey.
      </p>
      <ul className="issue-list">
        {suggested.map(({ id, kind }, index) => (
          <li key={id}>
            <button
              type="button"
              className="text-button"
              onClick={() => onSelect({ type: "structural", id })}
            >
              {kind === "beam" ? "Beam" : "Column"} {index + 1}
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() =>
          onChange({
            ...level,
            structural: level.structural.map((item) =>
              item.status === "suggested"
                ? { ...item, status: "confirmed" }
                : item,
            ),
          })
        }
      >
        Confirm all structural alerts
      </button>
    </section>
  );
}

function OriginMarker({
  feature,
  ceilingHeightMm,
}: {
  feature: Opening | Structure;
  ceilingHeightMm: number | null;
}) {
  const origin = verticalOrigin(feature, ceilingHeightMm);
  return (
    <span className="cad-origin" data-origin={origin}>
      {verticalOriginLabel[origin]}
    </span>
  );
}

export function CadDraftFields({
  level,
  selection,
  onPreview,
  onChange,
}: {
  level: Level;
  selection: PlanSelection | null;
  onPreview?: (opening?: Opening) => void;
  onChange: (level: Level) => void;
}) {
  const opening =
    selection?.type === "opening" &&
    level.openings.find(({ id }) => id === selection.id);
  if (opening)
    return (
      <CadFeatureFields
        key={JSON.stringify(opening)}
        onPreview={onPreview}
        feature={opening}
        level={level}
        onChange={onChange}
      />
    );
  const structure =
    selection?.type === "structural" &&
    level.structural.find(({ id }) => id === selection.id);
  if (structure)
    return (
      <CadFeatureFields
        key={JSON.stringify([
          structure,
          structure.vertical.status === "unknown"
            ? level.ceilingHeightMm
            : null,
        ])}
        feature={structure}
        level={level}
        onChange={onChange}
      />
    );
  return null;
}

function CadFeatureFields({
  onPreview,
  feature,
  level,
  onChange,
}: {
  feature: Opening | Structure;
  onPreview?: ((opening?: Opening) => void) | undefined;
  level: Level;
  onChange: (level: Level) => void;
}) {
  const opening = "wallId" in feature ? feature : undefined;
  const { vertical } = feature;
  const known =
    vertical.status !== "unknown" && vertical.datum === CAD_V3_LEVEL_DATUM;
  const measured = known && vertical.status === "measured";
  const [kind, setKind] = useState(opening?.kind);
  const suggested = suggestedRange(
    opening && kind ? { ...opening, kind } : feature,
    level.ceilingHeightMm,
  );
  const initial = known ? vertical : suggested;
  const [error, setError] = useState<string>();
  const [preview, setPreview] = useState<Opening>();
  useEffect(() => () => onPreview?.(), [onPreview]);
  const candidate = preview ?? opening;
  const fit = useMemo(
    () => candidate && cadOpeningFit(level, candidate),
    [level, candidate],
  );
  const conflict = fit && (fit.outside || fit.conflicts.length > 0);
  function updatePreview(form: HTMLFormElement, snap = false) {
    if (!opening) return;
    setError(undefined);
    const data = new FormData(form);
    const offsetMm = Number(data.get(snap ? "position" : "offset"));
    const widthMm = Number(data.get("width"));
    const nextKind =
      openingKinds.find((k) => k === data.get("kind")) ?? opening.kind;
    if (
      !Number.isFinite(offsetMm) ||
      !(widthMm > 0) ||
      !Number.isFinite(widthMm)
    ) {
      setPreview(undefined);
      onPreview?.();
      return;
    }
    const bottomMm =
      nextKind === "window"
        ? Number(data.get("sill") ?? cadDesignDefaults.windowSillMm)
        : known && nextKind === opening.kind
          ? vertical.bottomMm
          : 0;
    const height = Number(data.get("height"));
    const next = {
      ...opening,
      kind: nextKind,
      offsetMm,
      widthMm,
      vertical:
        height > 0 && Number.isFinite(bottomMm + height)
          ? enteredRange({ bottomMm, topMm: bottomMm + height }, [])
          : unknownCadElevation,
    };
    if (snap) {
      const fix = cadOpeningFit(level, next)?.fix;
      if (fix && fix.widthMm === widthMm) next.offsetMm = fix.offsetMm;
      const input = form.elements.namedItem("offset");
      if (input instanceof HTMLInputElement)
        input.value = String(next.offsetMm);
    }
    setPreview(next);
    onPreview?.(next);
  }
  return (
    <form
      onChange={(event) => updatePreview(event.currentTarget)}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const number = (field: string) => {
          const value = data.get(field);
          return typeof value === "string" && value.trim()
            ? Number(value)
            : undefined;
        };
        const bottomMm = opening
          ? kind === "window"
            ? number("sill")
            : known && opening.kind === kind
              ? vertical.bottomMm
              : 0
          : number("bottom");
        const heightMm = opening ? number("height") : undefined;
        const topMm = opening
          ? bottomMm === undefined || heightMm === undefined
            ? undefined
            : bottomMm + heightMm
          : number("top");
        const confirming =
          (event.nativeEvent as SubmitEvent).submitter?.getAttribute(
            "value",
          ) === "confirm";
        if (
          (bottomMm !== undefined || topMm !== undefined) &&
          (bottomMm === undefined ||
            topMm === undefined ||
            !Number.isFinite(bottomMm) ||
            !Number.isFinite(topMm) ||
            topMm <= bottomMm ||
            (opening && bottomMm < 0))
        ) {
          setError(
            opening
              ? "Enter a positive height and a sill at or above the floor."
              : "Enter a bottom and top relative to the floor. The top must be above the bottom.",
          );
          return;
        }
        if (opening && kind) {
          const offsetMm = number("offset")!;
          const widthMm = number("width")!;
          const clearance = cadOpeningFit(level, {
            ...opening,
            offsetMm,
            widthMm,
            vertical:
              bottomMm !== undefined && topMm !== undefined
                ? enteredRange({ bottomMm, topMm }, [])
                : vertical,
          });
          if (clearance?.conflicts.length) {
            setError(
              "Move the opening clear of the highlighted elements or apply the suggested fix.",
            );
            return;
          }
          const wall = level.walls.find(({ id }) => id === opening.wallId)!;
          const a = level.nodes.find(({ id }) => id === wall.startNodeId)!;
          const b = level.nodes.find(({ id }) => id === wall.endNodeId)!;
          const wallHeight = wall.heightMm ?? level.ceilingHeightMm;
          if (
            offsetMm + widthMm > Math.hypot(a.x - b.x, a.y - b.y) + 1e-6 ||
            (topMm !== undefined &&
              wallHeight !== null &&
              topMm > wallHeight) ||
            level.openings.some(
              (other) =>
                other.id !== opening.id &&
                other.wallId === opening.wallId &&
                offsetMm < other.offsetMm + other.widthMm - 1e-6 &&
                other.offsetMm < offsetMm + widthMm - 1e-6,
            )
          ) {
            setError(
              "The opening must fit within its wall and clear adjacent openings.",
            );
            return;
          }
          const moved =
            opening.kind !== kind ||
            opening.offsetMm !== offsetMm ||
            opening.widthMm !== widthMm;
          const { swing, ...placement } = opening;
          const next = {
            ...placement,
            kind,
            ...(kind === "door" && swing ? { swing } : {}),
            offsetMm,
            widthMm,
            vertical: elevation(moved),
          };
          onChange({
            ...level,
            openings: level.openings.map((item) =>
              item.id === next.id ? next : item,
            ),
          });
        } else if ("geometry" in feature) {
          const next = {
            ...feature,
            vertical: elevation(false),
            status: confirming ? ("confirmed" as const) : feature.status,
          };
          onChange({
            ...level,
            structural: level.structural.map((item) =>
              item.id === next.id ? next : item,
            ),
          });
        }
        setError(undefined);

        function elevation(moved: boolean): CadVerticalEvidence {
          if (bottomMm === undefined || topMm === undefined)
            return moved ? unknownCadElevation : vertical;
          if (
            !moved &&
            vertical.status !== "unknown" &&
            vertical.datum === CAD_V3_LEVEL_DATUM &&
            bottomMm === vertical.bottomMm &&
            topMm === vertical.topMm
          )
            return vertical;
          if (measured && moved) return unknownCadElevation;
          // A value submitted for one feature is the user's own, even when
          // it equals the policy default.
          return enteredRange(
            { bottomMm, topMm },
            moved ? [] : vertical.sourceRefs,
          );
        }
      }}
    >
      <fieldset>
        <legend>
          {feature.kind === "opening"
            ? "Opening"
            : feature.kind[0]!.toUpperCase() + feature.kind.slice(1)}
        </legend>
        <p>
          <OriginMarker
            feature={feature}
            ceilingHeightMm={level.ceilingHeightMm}
          />{" "}
          {measured
            ? "Measured in the source drawing."
            : known
              ? vertical.status === "assumed"
                ? reconfirmation(feature, level.ceilingHeightMm)
                  ? "A standard value you accepted for the previous ceiling. Reconfirm the suggested dimensions, or enter the real value."
                  : "A standard value you accepted. Enter a different value if you know the real one."
                : "Dimensions you entered, relative to the floor."
              : vertical.status === "unknown"
                ? suggested
                  ? "Source elevations are unknown. Suggested design dimensions are provisional."
                  : "Source elevations are unknown."
                : `Source elevation uses the ${vertical.datum} datum. Confirm elevations relative to the level floor.`}
        </p>
        {"geometry" in feature && feature.confidence === undefined && (
          <p>Source confidence unavailable.</p>
        )}
        <div className="sd2d-fields">
          {opening && (
            <>
              <label>
                Opening type
                <select
                  name="kind"
                  value={kind}
                  onChange={(event) =>
                    setKind(
                      openingKinds.find(
                        (value) => value === event.currentTarget.value,
                      ),
                    )
                  }
                >
                  {openingKinds.map((kind) => (
                    <option key={kind} value={kind}>
                      {kind[0]!.toUpperCase() + kind.slice(1)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Offset (mm)
                <input
                  name="offset"
                  type="number"
                  min="0"
                  step="any"
                  required
                  defaultValue={opening.offsetMm}
                />
              </label>
              <label>
                Width (mm)
                <input
                  name="width"
                  type="number"
                  min="0.000001"
                  step="any"
                  required
                  defaultValue={opening.widthMm}
                />
              </label>
            </>
          )}
          {opening ? (
            <>
              <label>
                Opening height (mm)
                <input
                  key={kind}
                  name="height"
                  type="number"
                  step="any"
                  readOnly={measured}
                  defaultValue={initial && initial.topMm - initial.bottomMm}
                />
              </label>
              {kind === "window" && (
                <label>
                  Sill (mm)
                  <input
                    name="sill"
                    type="number"
                    step="any"
                    readOnly={measured}
                    defaultValue={
                      opening.kind === "window"
                        ? initial?.bottomMm
                        : cadDesignDefaults.windowSillMm
                    }
                  />
                </label>
              )}
            </>
          ) : (
            <>
              <label>
                Bottom (mm)
                <input
                  name="bottom"
                  type="number"
                  step="any"
                  readOnly={measured}
                  defaultValue={initial?.bottomMm}
                />
              </label>
              <label>
                Top (mm)
                <input
                  name="top"
                  type="number"
                  step="any"
                  readOnly={measured}
                  defaultValue={initial?.topMm}
                />
              </label>
            </>
          )}
        </div>
        {opening && fit && candidate && (
          <div className="sd2d-clearance" data-conflict={!!conflict}>
            <label>
              Position along wall
              <input
                type="range"
                name="position"
                min={0}
                max={Math.max(0, fit.length - candidate.widthMm)}
                step="any"
                value={candidate.offsetMm}
                onChange={(event) => {
                  event.stopPropagation();
                  updatePreview(event.currentTarget.form!, true);
                }}
                disabled={candidate.widthMm > fit.maxWidth}
              />
            </label>
            <div role="status">
              <strong>Maximum width {fit.maxWidth} mm</strong> on this wall
              <div>{fit.atOffset} mm available at this offset</div>
              {conflict && (
                <p>
                  {fit.outside ? "Extends past the wall. " : ""}
                  {fit.conflicts.length > 0 &&
                    "Overlaps " +
                      [...new Set(fit.conflicts.map((c) => c.kind))].join(
                        ", ",
                      ) +
                      ". "}{" "}
                  {fit.fix
                    ? "Suggested offset " +
                      fit.fix.offsetMm +
                      " mm and width " +
                      fit.fix.widthMm +
                      " mm."
                    : "No clear span remains. Choose a different wall."}
                </p>
              )}
            </div>
            {conflict && fit.fix && (
              <button
                type="button"
                onClick={(event) => {
                  const form = event.currentTarget.form!;
                  const offset = form.elements.namedItem("offset");
                  const width = form.elements.namedItem("width");
                  if (
                    !fit.fix ||
                    !(offset instanceof HTMLInputElement) ||
                    !(width instanceof HTMLInputElement)
                  )
                    return;
                  offset.value = String(fit.fix.offsetMm);
                  width.value = String(fit.fix.widthMm);
                  updatePreview(form);
                  form.requestSubmit();
                }}
              >
                Apply fix
              </button>
            )}
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <button type="submit">Apply dimensions</button>
        {"geometry" in feature && (
          <>
            <button
              type="submit"
              value="confirm"
              disabled={feature.status === "confirmed"}
            >
              Confirm structure
            </button>
            <button
              type="button"
              disabled={feature.status === "dismissed"}
              onClick={() =>
                onChange({
                  ...level,
                  structural: level.structural.map((item) =>
                    item.id === feature.id
                      ? { ...item, status: "dismissed" }
                      : item,
                  ),
                })
              }
            >
              Dismiss
            </button>
          </>
        )}
      </fieldset>
    </form>
  );
}
