import { useMemo, useState } from "react";
import {
  CAD_V3_LEVEL_DATUM,
  type CadEditableDraft,
  type CadVerticalEvidence,
} from "@scan-design/shared";
import type { PlanSelection } from "./commands";
import {
  acceptRange,
  cadDesignDefaults,
  suggestedRange,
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

export function CadOpeningSuggestions({
  level,
  onChange,
}: {
  level: Level;
  onChange: (level: Level) => void;
}) {
  const { openings, walls, ceilingHeightMm } = level;
  const pending = useMemo(() => {
    const heights = new Map(
      walls.map((wall) => [wall.id, wall.heightMm ?? ceilingHeightMm]),
    );
    return openings.flatMap((opening) => {
      const proposal = suggestedRange(opening, ceilingHeightMm);
      const height = heights.get(opening.wallId);
      return proposal
        ? [
            {
              opening,
              proposal,
              fits: height == null || proposal.topMm <= height,
            },
          ]
        : [];
    });
  }, [openings, walls, ceilingHeightMm]);
  if (!pending.length) return null;
  const eligible = pending.filter(({ fits }) => fits);
  const defaults = cadDesignDefaults;
  return (
    <section className="notice" aria-label="Suggested opening dimensions">
      <p>
        Suggested dimensions · Doors {defaults.doorHeightMm} mm high. Windows{" "}
        {defaults.windowHeightMm} mm high with a {defaults.windowSillMm} mm
        sill. These are provisional design values.
      </p>
      <button
        type="button"
        disabled={!eligible.length}
        onClick={() => {
          const accepted = new Map(
            eligible.map(({ opening, proposal }) => [
              opening.id,
              acceptRange(proposal, opening.vertical.sourceRefs),
            ]),
          );
          onChange({
            ...level,
            openings: openings.map((opening) => {
              const vertical = accepted.get(opening.id);
              return vertical ? { ...opening, vertical } : opening;
            }),
          });
        }}
      >
        Accept suggested opening dimensions
      </button>
      {eligible.length < pending.length && (
        <p>Set an individual height for openings below the standard height.</p>
      )}
    </section>
  );
}

export function CadDraftFields({
  level,
  selection,
  onChange,
}: {
  level: Level;
  selection: PlanSelection | null;
  onChange: (level: Level) => void;
}) {
  const opening =
    selection?.type === "opening" &&
    level.openings.find(({ id }) => id === selection.id);
  if (opening)
    return (
      <CadFeatureFields
        key={JSON.stringify(opening)}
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
  feature,
  level,
  onChange,
}: {
  feature: Opening | Structure;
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
  return (
    <form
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
          return acceptRange(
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
          {measured
            ? "Measured in the source drawing."
            : known
              ? "Accepted dimensions relative to the floor."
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
