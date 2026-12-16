import { lazy, Suspense, useMemo } from "react";
import type { CadEditableDraft } from "@scan-design/shared";
import type { DrawTool } from "./cad-tools";
import type { PlanSelection } from "./commands";
import { prepareCadPreview, previewDimensions } from "../flow/cad-preview";
const Preview = lazy(() => import("../flow/ModelPreview"));

const tools: Record<DrawTool, [string, string]> = {
  line: [
    "Straight wall",
    "M5 12 30 5 35 9 35 27 10 34 5 30Z M10 34V16L35 9M5 12L10 16",
  ],
  pair: [
    "CAD wall",
    "M4 10L36 3 M4 34L36 27 M8 18L32 13V21L8 26Z M5 22H1 M39 17H35",
  ],
  rectangle: [
    "Room",
    "M4 12L25 5L36 12V28L15 35L4 28Z M4 12L15 19 36 12M15 19V35M10 12L24 8L30 12L16 16Z",
  ],
  arc: ["Arc wall", "M5 10Q25 22 34 4L37 8V26Q25 42 5 30Z M5 14Q26 27 37 8"],
  outdoor: [
    "Outdoor area",
    "M3 27L15 14L36 17L25 30Z M15 14V7L36 10V17M15 7L3 20V27",
  ],
  partition: [
    "Partition",
    "M5 14L32 6L35 8V26L8 34L5 32Z M8 34V16L35 8 M19 13V30",
  ],
  door: ["Door", "M9 35V5H31V35Z M12 35V8H28V35 M15 21H19"],
  window: [
    "Window",
    "M5 8H35V32H5Z M8 11H32V29H8Z M20 11V29 M5 32L2 35H38L35 32",
  ],
  opening: ["Opening", "M6 35V5H34V35H29V10H11V35Z"],
  arch: ["Arch", "M6 35V17A14 14 0 0 1 34 17V35H29V17A9 9 0 0 0 11 17V35Z"],
  column: ["Column", "M12 9L19 4H29V31L22 36H12Z M12 9H22L29 4 M22 9V36"],
  beam: ["Beam", "M3 17L10 11H37V22L30 28H3Z M3 17H30L37 11 M30 17V28"],
};
const categories: [string, DrawTool[]][] = [
  ["Draw walls", ["line", "pair", "rectangle", "arc", "partition", "outdoor"]],
  ["Doors & windows", ["door", "window", "opening", "arch"]],
  ["Structures", ["column", "beam"]],
];
export function DrawPalette({
  active,
  choose,
  snap,
  toggle,
  count,
}: {
  active: DrawTool | null;
  choose: (t: DrawTool) => void;
  snap: boolean;
  toggle: () => void;
  count: number;
}) {
  return (
    <nav className="draw-palette" aria-label="Floor plan tools">
      <h2>Floor plan</h2>
      <label>
        <input
          type="checkbox"
          checked={snap}
          onChange={toggle}
          disabled={!count}
        />{" "}
        Snap to CAD
      </label>
      {categories.map(([title, items]) => (
        <section key={title}>
          <h3>{title}</h3>
          <div>
            {items.map((t) => (
              <button
                type="button"
                key={t}
                aria-pressed={active === t}
                disabled={t === "pair" && !count}
                onClick={() => choose(t)}
              >
                <svg
                  viewBox="0 0 40 40"
                  width="38"
                  height="38"
                  aria-hidden="true"
                >
                  <path
                    d={tools[t][1]}
                    stroke="currentColor"
                    strokeWidth="1.25"
                    strokeLinejoin="round"
                    fill={t === "window" ? "#d6ebfa" : "#d5dbe2"}
                    fillRule="evenodd"
                  />
                </svg>
                {tools[t][0]}
              </button>
            ))}
          </div>
        </section>
      ))}
      <small>
        {count
          ? count.toLocaleString() + " CAD segments"
          : "Link a model view to snap"}
        <br />
        Esc to select
      </small>
    </nav>
  );
}
export function LivePlan({
  draft,
  selection,
  select,
}: {
  draft: CadEditableDraft;
  selection: PlanSelection | null;
  select: (s: PlanSelection) => void;
}) {
  const result = useMemo(
    () =>
      prepareCadPreview(draft, previewDimensions(draft), "preview_only", true),
    [draft],
  );
  return (
    <div className="draw-live">
      <small>Live sketch &middot; suggested heights until confirmed</small>
      {result.ok ? (
        <Suspense fallback={<p>Building preview...</p>}>
          <Preview
            document={result.document}
            cadDraft={result.draft}
            selection={selection}
            onSelect={select}
          />
        </Suspense>
      ) : (
        <p>{result.message}</p>
      )}
    </div>
  );
}
