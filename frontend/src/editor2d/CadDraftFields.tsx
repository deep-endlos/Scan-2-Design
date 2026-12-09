import { useState } from "react";
import {
  CAD_V3_LEVEL_DATUM,
  type CadEditableDraft,
  type CadVerticalEvidence,
} from "@scan-design/shared";
import type { PlanSelection } from "./commands";

type Level = CadEditableDraft["level"];
type Opening = Level["openings"][number];
type Structure = Level["structural"][number];
const openingKinds = ["door", "window", "arch", "opening"] as const;

export const unknownCadElevation: CadVerticalEvidence = {
  status: "unknown",
  reason: "no_elevation_data",
  sourceRefs: [],
};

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
        key={JSON.stringify(structure)}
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
        const bottomMm = number("bottom");
        const topMm = number("top");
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
            "Enter a bottom and top measured from the level floor. The top must be above the bottom.",
          );
          return;
        }
        if (opening) {
          const kind =
            openingKinds.find((kind) => kind === data.get("kind")) ??
            opening.kind;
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
          const next = { ...feature, vertical: elevation(false) };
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
          return {
            status: "user_confirmed",
            datum: CAD_V3_LEVEL_DATUM,
            bottomMm,
            topMm,
            confirmationId: crypto.randomUUID(),
            sourceRefs: moved ? [] : vertical.sourceRefs,
          };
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
          {known
            ? "Elevation is relative to the level floor."
            : vertical.status === "unknown"
              ? "Vertical dimensions are unknown."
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
                <select name="kind" defaultValue={opening.kind}>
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
          <label>
            Bottom (mm)
            <input
              name="bottom"
              type="number"
              step="any"
              defaultValue={known ? vertical.bottomMm : undefined}
            />
          </label>
          <label>
            Top (mm)
            <input
              name="top"
              type="number"
              step="any"
              defaultValue={known ? vertical.topMm : undefined}
            />
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        <button type="submit">Apply dimensions</button>
        {"geometry" in feature &&
          (["confirmed", "dismissed"] as const).map((status) => (
            <button
              key={status}
              type="button"
              disabled={feature.status === status}
              onClick={() =>
                onChange({
                  ...level,
                  structural: level.structural.map((item) =>
                    item.id === feature.id ? { ...item, status } : item,
                  ),
                })
              }
            >
              {status === "confirmed" ? "Confirm structure" : "Dismiss"}
            </button>
          ))}
      </fieldset>
    </form>
  );
}
