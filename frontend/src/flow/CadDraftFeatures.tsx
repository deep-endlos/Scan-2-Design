import type { CadEditableDraft } from "@scan-design/shared";
import type { PlanSelection } from "../editor2d";

export function CadDraftFeatures({
  level,
  selection,
  onSelect,
}: {
  level: CadEditableDraft["level"];
  selection: PlanSelection | null;
  onSelect: (selection: PlanSelection) => void;
}) {
  const counts = new Map<string, number>();
  const features = [
    ...level.openings.map((item) => ({ ...item, type: "opening" as const })),
    ...level.structural.map((item) => ({
      ...item,
      type: "structural" as const,
    })),
  ];
  if (features.length === 0) return null;
  return (
    <details>
      <summary>Draft openings and structure</summary>
      <ul className="issue-list">
        {features.map(({ id, type, kind, vertical }) => {
          const count = (counts.get(kind) ?? 0) + 1;
          counts.set(kind, count);
          const name = kind[0]!.toUpperCase() + kind.slice(1);
          return (
            <li key={id}>
              <button
                type="button"
                className="text-button"
                aria-pressed={selection?.type === type && selection.id === id}
                onClick={() => onSelect({ type, id })}
              >
                {name} {count}
              </button>
              {vertical.status === "unknown" && " · Elevation unknown"}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
