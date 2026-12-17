import type { Opening } from "@scan-design/shared";
import { useState } from "react";
import { dimensions, makeNiche, type NicheDimensions } from "./niche";

const fields: [keyof NicheDimensions, string][] = [
  ["widthMm", "Width"],
  ["depthMm", "Depth"],
  ["heightMm", "Height"],
  ["archHeightMm", "Arch height"],
  ["count", "Niche number"],
  ["spacingMm", "Niche spacing"],
  ["sillHeightMm", "Distance from floor"],
];

export function NicheFields({
  value,
  change,
}: {
  value: NicheDimensions;
  change: (d: NicheDimensions) => void;
}) {
  return (
    <>
      {fields.map(([key, title]) => (
        <label key={key}>
          {title}
          {key !== "count" ? " (mm)" : ""}
          <input
            type="number"
            min={
              ["sillHeightMm", "archHeightMm", "spacingMm"].includes(key)
                ? 0
                : 1
            }
            step={key === "count" ? 1 : "any"}
            max={key === "count" ? 20 : undefined}
            value={value[key]}
            onChange={(e) =>
              change({ ...value, [key]: Number(e.target.value) })
            }
          />
        </label>
      ))}
      <p>Height is per niche. Multiple niches stack vertically.</p>
    </>
  );
}

export function NicheInspector({
  opening,
  save,
  remove,
}: {
  opening: Opening;
  save: (opening: Opening) => void;
  remove: () => void;
}) {
  const [value, change] = useState(() => dimensions(opening));
  const [offset, setOffset] = useState(opening.offsetMm);
  const [side, setSide] = useState(opening.niche!.side);
  return (
    <form
      className="fp-tool"
      onSubmit={(e) => {
        e.preventDefault();
        save(makeNiche(value, opening.id, opening.wallId, offset, side));
      }}
    >
      <h3>Niche</h3>
      <NicheFields value={value} change={change} />
      <label>
        Wall offset (mm)
        <input
          type="number"
          step="any"
          min={0}
          value={offset}
          onChange={(e) => setOffset(Number(e.target.value))}
        />
      </label>
      <div>
        Wall face {side}{" "}
        <button type="button" onClick={() => setSide(side === "A" ? "B" : "A")}>
          Flip side
        </button>
      </div>
      <button type="submit">Apply niche</button>
      <button type="button" onClick={remove}>
        Delete niche
      </button>
    </form>
  );
}
