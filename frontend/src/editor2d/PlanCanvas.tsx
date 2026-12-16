import { useState } from "react";
import { createPortal } from "react-dom";
import type {
  CadEditableDraft,
  CadPlanCamera,
  Level,
  Point,
} from "@scan-design/shared";
import type { PlanSelection } from "./commands";
import { Plan } from "../studio/Plan";
import { pick, selectionFor, arcMoves } from "../studio/model";
import "../studio/studio.css";
import "./editor.css";
export interface PlanCanvasProps {
  overlay?: HTMLElement | null | undefined;
  level: Level;
  cadLevel?: CadEditableDraft["level"] | undefined;
  underlayUrl?: string | undefined;
  height?: number | undefined;
  selection?: PlanSelection | null;
  onSelect?: (selection: PlanSelection | null) => void;
  onPlanClick?: (point: Point, mmPerScreenPixel: number) => void;
  onPlanHover?: (point: Point, mmPerScreenPixel: number) => void;
  onMoveNode?: (id: string, point: Point) => void;
  /** Several nodes moved as one edit, such as a curved wall reshaped. */
  onMoveNodes?: (moves: { id: string; point: Point }[]) => void;
  invalidGuide?: boolean;
  guide?: Point | undefined;
  path?: Point[] | undefined;
  draftWall?: { start: Point; end: Point } | null;
  issuePoint?: Point | undefined;
  mode?: "select" | "pan" | "wall";
  cadCamera?: CadPlanCamera | undefined;
  onCadCameraChange?: ((camera: CadPlanCamera) => void) | undefined;
}

export function PlanCanvas(p: PlanCanvasProps) {
  const [dimensions, dims] = useState(true),
    [labels, names] = useState(true),
    [grid, setGrid] = useState(true),
    [opacity, fade] = useState(35);
  const { overlay, level } = p;
  const canvas = (
    <div
      className={[
        "fp-view",
        dimensions ? "" : "fp-no-dims",
        labels ? "" : "fp-no-names",
      ].join(" ")}
      style={
        overlay
          ? {
              position: "absolute",
              inset: 0,
              background: "rgba(240,245,250," + (1 - opacity / 100) + ")",
            }
          : { height: p.height ?? 520 }
      }
    >
      <Plan
        level={level}
        cadLevel={p.cadLevel}
        mini={false}
        tool={p.mode === "wall" ? "line" : p.mode === "pan" ? "pan" : "select"}
        selected={p.selection?.id}
        points={[]}
        lines={[]}
        trace={!!overlay}
        camera={p.cadCamera}
        sync={(c) => p.onCadCameraChange?.(c)}
        underlayUrl={p.underlayUrl}
        grid={grid}
        issue={p.issuePoint}
        external={p}
        click={(point, r) => {
          if (p.mode === "wall") p.onPlanClick?.(point, r / 9);
          else
            p.onSelect?.(
              selectionFor(
                level,
                pick(level, point, r, p.cadLevel),
                p.cadLevel,
              ),
            );
        }}
        move={(id, point) => {
          const moves = arcMoves(level, id, point);
          if (moves && p.onMoveNodes) p.onMoveNodes(moves);
          else if (level.nodes.some((n) => n.id === id))
            p.onMoveNode?.(id, point);
        }}
      />
    </div>
  );
  return (
    <section className="sd2d-view" aria-label="Plan canvas">
      <div className="sd2d-actions">
        <button onClick={() => setGrid(!grid)}>Grid</button>
        <button onClick={() => dims(!dimensions)}>Dimensions</button>
        <button onClick={() => names(!labels)}>Room labels</button>
        {overlay && (
          <label>
            CAD opacity
            <input
              type="range"
              value={opacity}
              onChange={(e) => fade(+e.target.value)}
            />
          </label>
        )}
      </div>
      {overlay ? createPortal(canvas, overlay) : canvas}
    </section>
  );
}
