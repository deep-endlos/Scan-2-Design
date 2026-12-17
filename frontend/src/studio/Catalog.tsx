import { useState } from "react";

const groups = [
  [
    "Draw room",
    [
      ["Straight wall", "line"],
      ["Rect wall", "rect"],
      ["Arc wall", "arc"],
      ["Outdoor area", "outdoor"],
    ],
  ],
  [
    "Doors and windows",
    [
      ["Door", "single", "double", "sliding"],
      ["Window", "normal", "linear", "french"],
      ["Bay window", "bay"],
      ["Opening", "opening", "arch"],
    ],
  ],
  [
    "Structures",
    [
      ["Column", "square", "round"],
      ["Beam", "beam"],
      ["Staircase", "straight", "u-stair", "l-stair", "steps", "ramp"],
      ["Floor opening", "void"],
      ["Niche","niche"],
      ["Partition wall", "partition", "l-wall", "u-wall", "box-wall"],
    ],
  ],
] as const;
export const labels = {
  select: "Select",
  normal: "Normal window",
  pan: "Pan",
  pair: "CAD wall",
  outdoor: "Outdoor area",
  line: "Straight wall",
  rect: "Rect wall",
  arc: "Arc wall",
  single: "Single door",
  double: "Double door",
  sliding: "Sliding door",
  linear: "Linear window",
  french: "French window",
  bay: "Bay window",
  opening: "Standard opening",
  arch: "Arch opening",
  square: "Square column",
  round: "Circle column",
  beam: "Beam",
  straight: "Straight stairs",
  "u-stair": "U-shaped stairs",
  "l-stair": "L-shaped stairs",
  steps: "Steps",
  ramp: "Ramp",
  niche: "Niche",
  void: "Floor opening",
  partition: "Straight partition",
  "l-wall": "L-shaped partition",
  "u-wall": "U-shaped partition",
  "box-wall": "Rectangular partition",
};
export type Tool = keyof typeof labels;
const icons: Partial<Record<Tool, string>> = {
  niche: "M6 13h36v34H6zM6 13l8-7h36v34l-8 7V13l8-7M14 20h20v20H14zM14 40l5-5h15M19 35V20",
  normal: "M8 11h40v34H8zM11 14h34v28H11ZM28 14v28",
  outdoor: "M5 42V18L18 6H48V26H30V42ZM30 26L44 42H30",
  line: "M8 15h33v31H8z M8 15l7-7h33v31l-7 7V15l7-7",
  rect: "M6 20h34v26H6zM6 20 17 8h34v26L40 46V20L51 8M14 17l6-6h23l-6 6z",
  arc: "M6 21Q42 24 39 8Q51 8 49 19V36Q49 49 6 45ZM6 21Q48 30 49 15",
  single: "M14 48V7h28v41zM17 46V10h22v36ZM20 30h6",
  linear: "M8 11h40v34H8zM11 14h34v28H11ZM28 14v28",
  bay: "M6 14l7-6h37v29l-7 8H6z M6 14h37v31M43 14l7-6M6 37h37l7-7M18 14v23M31 14v23",
  opening:
    "M7 46V10h38v36h-9V28a10 10 0 0 0-20 0v18zM7 10l5-5h38v36l-5 5V10l5-5",
  square: "M18 13h15v36H18zM18 13l6-6h15v36l-6 6V13l6-6",
  beam: "M4 25h40v13H4z M4 25l7-7h40v13l-7 7V25l7-7",
  straight:
    "M4 39h8v-7h8v-7h8v-7h8v-7h14v8L20 49H4zM12 39l8 10M20 32l8 9M28 25l8 9M36 18l8 9",
  void: "M4 40 20 17h32L36 40zM11 36l12-15h22L33 36z",
  partition:
    "M6 20 17 9h32v26l-9 11H6zM6 20h34v26M40 20l9-11M11 20l8-8h23l-7 8",
};
function SymbolIcon({ tool }: { tool: Tool }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 56 56">
      <path
        d={icons[tool]}
        stroke="#465263"
        strokeWidth="1.4"
        fillRule="evenodd"
        fill={tool === "linear" || tool === "bay" ? "#cde7fc" : "#c7cdd5"}
        strokeLinejoin="round"
      />
    </svg>
  );
}
export function Catalog({
  tool,
  choose,
}: {
  tool: Tool;
  choose: (t: Tool) => void;
}) {
  const [menu, setMenu] = useState<{ key: string; x: number; y: number }>();
  return (
    <aside
      className="fp-library"
      onMouseLeave={() => setMenu(undefined)}
      onKeyDown={(e) => {
        if (e.key === "Escape") setMenu(undefined);
      }}
      onScroll={() => setMenu(undefined)}
    >
      <h2>Floor plan</h2>
      {groups.map(([title, tiles]) => (
        <details open key={title}>
          <summary>{title}</summary>
          <div className="fp-tiles">
            {tiles.map(([name, key, ...rest]) => {
              const options: Tool[] = [key, ...rest];
              function open(el: HTMLElement) {
                const r = el.getBoundingClientRect();
                setMenu(
                  rest.length
                    ? {
                        key,
                        x: r.right - 2,
                        y: Math.min(
                          r.top,
                          window.innerHeight - options.length * 43 - 18,
                        ),
                      }
                    : undefined,
                );
              }
              return (
                <div
                  key={key}
                  onMouseEnter={(e) => open(e.currentTarget)}
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget))
                      setMenu(undefined);
                  }}
                >
                  <button
                    aria-pressed={options.includes(tool)}
                    onClick={(e) =>
                      rest.length ? open(e.currentTarget) : choose(key)
                    }
                  >
                    <SymbolIcon tool={key} />
                    {name}
                    {rest.length > 0 && <i />}
                  </button>
                  {menu?.key === key && (
                    <div
                      className="fp-menu"
                      style={{ left: menu.x, top: menu.y }}
                    >
                      {options.map((t) => (
                        <button
                          key={t}
                          aria-pressed={tool === t}
                          onClick={() => {
                            choose(t);
                            setMenu(undefined);
                          }}
                        >
                          <SymbolIcon tool={key} />
                          {labels[t]}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </details>
      ))}
    </aside>
  );
}
