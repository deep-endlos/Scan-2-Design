import { useEffect, useRef, type ReactNode } from "react";
import {
  cadDraftDependencies,
  type CadEditableDraft,
  type Level,
} from "@scan-design/shared";
import type { PlanSelection } from "../editor2d/commands";
import "./room-review.css";

export function pendingReview(cad: CadEditableDraft | undefined, level: Level) {
  const current = cad?.level ?? level;
  const alerts = current.structural.filter(
    (item) => item.status === "suggested",
  );
  const missing: PlanSelection[] = [];
  if (cad) {
    const { openingElevationIds, structuralElevationIds } =
      cadDraftDependencies(cad);
    for (const id of openingElevationIds) missing.push({ type: "opening", id });
    for (const id of structuralElevationIds)
      missing.push({ type: "structural", id });
  }
  const ceiling =
    current.ceilingHeightMm === null &&
    (current.walls.length > 0 || alerts.length > 0);
  return {
    ceiling,
    missing,
    alerts: alerts.length,
    columns: alerts.filter((item) => item.kind === "column").length,
    total: Number(ceiling) + missing.length + alerts.length,
  };
}

export function RoomReview({
  pending,
  close,
  inspect,
  children,
}: {
  pending: ReturnType<typeof pendingReview>;
  close: () => void;
  inspect: (selection: PlanSelection) => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="fp-room-review fp-checks"
      role="dialog"
      aria-labelledby="room-review-title"
      onCancel={close}
    >
      <header>
        <h2 id="room-review-title">Review before room detection</h2>
        <p>
          Check the heights and structural alerts first. The plan recalculates
          rooms after each decision.
        </p>
        {pending.columns > 0 && (
          <p className="fp-column-note">
            Some rooms may be missing until you confirm full-height columns
            where walls meet. Dismiss any incorrect suggestions.
          </p>
        )}
      </header>
      <div className="fp-review-steps">
        {children}
        {!pending.ceiling && pending.missing.length > 0 && (
          <button type="button" onClick={() => inspect(pending.missing[0]!)}>
            Review heights individually ({pending.missing.length})
          </button>
        )}
      </div>
      <footer>
        <span>{pending.total} pending</span>
        <button type="button" onClick={close}>
          Review later
        </button>
      </footer>
    </dialog>
  );
}
