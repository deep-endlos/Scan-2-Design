import { useLayoutEffect, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import type { CadPlanCamera, Level, Point } from "@scan-design/shared";
import { cameraForCadPlan, planToScreen, screenToPlan } from "./coordinates";
import { repairOptions } from "./cad-repair";
import { closestNode, type EditorCommand } from "./commands";

export function CadRepair({
  layer,
  camera,
  level,
  dispatch,
  onActive,
  issuePoint,
}: {
  onActive: (active: boolean) => void;
  issuePoint: Point | undefined;
  layer: HTMLElement;
  camera: CadPlanCamera;
  level: Level;
  dispatch: (command: EditorCommand) => boolean;
}) {
  const [mode, setMode] = useState<"trace" | "box">();
  useLayoutEffect(() => {
    onActive(Boolean(mode));
    return () => onActive(false);
  }, [mode, onActive]);
  const [start, setStart] = useState<Point>();
  const [cursor, setCursor] = useState<Point>();
  const [box, setBox] = useState<[Point, Point]>();
  const [size, setSize] = useState({
    width: layer.clientWidth,
    height: layer.clientHeight,
  });
  useLayoutEffect(() => {
    const resize = new ResizeObserver(() =>
      setSize({ width: layer.clientWidth, height: layer.clientHeight }),
    );
    resize.observe(layer);
    return () => resize.disconnect();
  }, [layer]);
  const view = cameraForCadPlan(camera, size);
  const screen = (p: Point) => planToScreen(p, view);
  const point = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const p = screenToPlan(
      { x: e.clientX - rect.left, y: e.clientY - rect.top },
      view,
    );
    if (mode !== "trace") return p;
    const snap = Math.min(200, Math.max(10, camera.mmPerCssPixel * 8));
    const node = closestNode(level, p, snap);
    if (node) return { x: node.x, y: node.y };
    if (start && !e.shiftKey) {
      if (Math.abs(p.x - start.x) < snap) p.x = start.x;
      else if (Math.abs(p.y - start.y) < snap) p.y = start.y;
    }
    return p;
  };
  function reset(next?: typeof mode) {
    setStart(undefined);
    setCursor(undefined);
    setBox(undefined);
    setMode(next);
  }
  function add(a: Point, b: Point) {
    if (
      dispatch({
        type: "add-wall",
        a,
        b,
        source: "trace",
        snapMm: 0,
        id: "wall_" + crypto.randomUUID(),
        endIds: ["node_" + crypto.randomUUID(), "node_" + crypto.randomUUID()],
      })
    )
      reset(mode);
  }
  const options = box ? repairOptions(level, ...box) : [];
  const nodes = new Map(level.nodes.map((n) => [n.id, screen(n)]));
  function line(a: Point, b: Point, key: string, color: string) {
    return (
      <line
        key={key}
        x1={a.x}
        y1={a.y}
        x2={b.x}
        y2={b.y}
        stroke={color}
        strokeWidth={3}
      />
    );
  }
  const rect =
    box ??
    (start && cursor && mode === "box"
      ? ([start, cursor] as const)
      : undefined);
  return (
    <>
      <button
        type="button"
        aria-pressed={mode === "trace"}
        onClick={() => reset(mode === "trace" ? undefined : "trace")}
      >
        Trace over CAD
      </button>
      <button
        type="button"
        aria-pressed={mode === "box"}
        onClick={() => reset(mode === "box" ? undefined : "box")}
      >
        Repair area
      </button>
      {mode &&
        createPortal(
          <>
            <svg
              aria-label="CAD repair overlay"
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                cursor: "crosshair",
                touchAction: "none",
              }}
              onPointerDown={(e) => {
                if (e.button !== 0 || !e.isPrimary) return;
                const p = point(e);
                if (mode === "trace" && start) {
                  add(start, p);
                  return;
                }
                if (mode === "box")
                  e.currentTarget.setPointerCapture(e.pointerId);
                setStart(p);
                setCursor(p);
                setBox(undefined);
              }}
              onPointerMove={(e) => {
                if (start && e.isPrimary) setCursor(point(e));
              }}
              onPointerCancel={() => reset(mode)}
              onPointerUp={(e) => {
                if (mode !== "box" || !start || !e.isPrimary) return;
                setBox([start, point(e)]);
                setStart(undefined);
                setCursor(undefined);
              }}
            >
              {issuePoint && (
                <circle
                  cx={screen(issuePoint).x}
                  cy={screen(issuePoint).y}
                  r={12}
                  fill="none"
                  stroke="#fb7185"
                  strokeWidth={4}
                />
              )}
              {level.walls.map((w) =>
                line(
                  nodes.get(w.startNodeId)!,
                  nodes.get(w.endNodeId)!,
                  w.id,
                  "#22d3ee",
                ),
              )}
              {mode === "trace" &&
                start &&
                cursor &&
                line(screen(start), screen(cursor), "new", "#facc15")}
              {rect && (
                <rect
                  x={Math.min(screen(rect[0]).x, screen(rect[1]).x)}
                  y={Math.min(screen(rect[0]).y, screen(rect[1]).y)}
                  width={Math.abs(rect[0].x - rect[1].x) * view.scale}
                  height={Math.abs(rect[0].y - rect[1].y) * view.scale}
                  stroke="#facc15"
                  fill="#facc1522"
                />
              )}
              {options.map(({ a, b }, i) => (
                <g key={i}>
                  {line(screen(a), screen(b), "gap", "#facc15")}
                  <text fill="#facc15" x={screen(a).x} y={screen(a).y - 6}>
                    {i + 1}
                  </text>
                </g>
              ))}
            </svg>
            <div className="cad-repair-actions">
              <span role="status">
                {mode === "trace"
                  ? start
                    ? "Click the end of the wall."
                    : "Click the start of a wall."
                  : !box
                    ? "Drag around loose wall ends."
                    : options.length
                      ? "Check for doorways before closing a gap."
                      : "No aligned gaps. Try a smaller area or trace a wall."}
              </span>
              {options.map(({ a, b, length }, i) => (
                <button type="button" key={i} onClick={() => add(a, b)}>
                  Close gap {i + 1} ({Math.round(length)} mm)
                </button>
              ))}
              <button type="button" onClick={() => reset()}>
                Done
              </button>
            </div>
          </>,
          layer,
        )}
    </>
  );
}
