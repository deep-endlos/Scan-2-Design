import { useRef, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from "react";
import type { ViewControl } from "../viewer3d/pose";

type Point = { x: number; y: number };

/** Length of the view cone, in CSS pixels. */
const REACH = 46;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * The 3D camera drawn on the small plan: a dot with a view cone. Drag the dot
 * to carry the viewer to another room (or, from the orbit and top views, to
 * move the point the camera looks at). Drag the knob on the cone to turn.
 * Arrow keys move the dot; Left and Right on the knob turn it.
 */
export function ViewMarker({
  control,
  screen,
  toPlan,
}: {
  control: ViewControl;
  /** Plan millimetres to pixels inside the plan. */
  screen: (p: Point) => Point;
  /** A pointer event to plan millimetres. */
  toPlan: (e: { clientX: number; clientY: number }) => Point;
}) {
  const pose = useSyncExternalStore(control.subscribe, control.get);
  const active = useRef<"move" | "turn" | null>(null);
  if (!pose) return null;
  const walking = pose.mode === "walk";
  const at = screen(pose);
  // Screen y points down, so the plan heading is mirrored.
  const theta = -pose.heading;
  const half = clamp(pose.fov * 0.8, 0.3, 1.2);
  const tip = (angle: number, reach = REACH) => ({
    x: Math.cos(angle) * reach,
    y: Math.sin(angle) * reach,
  });
  const a = tip(theta - half),
    b = tip(theta + half),
    knob = tip(theta);

  function begin(kind: "move" | "turn") {
    return (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      active.current = kind;
    };
  }
  function drag(e: PointerEvent<HTMLElement>) {
    if (!active.current) return;
    e.stopPropagation();
    const p = toPlan(e);
    if (active.current === "move") control.place({ x: p.x, y: p.y });
    else {
      const here = control.get();
      if (here)
        control.place({ heading: Math.atan2(p.y - here.y, p.x - here.x) });
    }
  }
  function end(e: PointerEvent<HTMLElement>) {
    if (!active.current) return;
    e.stopPropagation();
    active.current = null;
  }
  function move(e: KeyboardEvent<HTMLElement>) {
    const step = e.shiftKey ? 1000 : 250;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    const d = delta[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    control.place({ x: pose!.x + d[0], y: pose!.y + d[1] });
  }
  function turn(e: KeyboardEvent<HTMLElement>) {
    const turnBy = ((e.shiftKey ? 15 : 5) * Math.PI) / 180;
    const sign = e.key === "ArrowLeft" ? 1 : e.key === "ArrowRight" ? -1 : 0;
    if (!sign) return;
    e.preventDefault();
    e.stopPropagation();
    control.place({ heading: pose!.heading + sign * turnBy });
  }

  return (
    <div
      className={"fp-viewer" + (walking ? "" : " fp-viewer--orbit")}
      style={{ left: at.x, top: at.y }}
    >
      <svg aria-hidden="true">
        <path
          d={`M0 0 L${a.x} ${a.y} A${REACH} ${REACH} 0 0 1 ${b.x} ${b.y} Z`}
        />
      </svg>
      <button
        type="button"
        className="fp-viewer__turn"
        aria-label="Turn the view"
        title="Drag to turn the view"
        style={{ left: knob.x, top: knob.y }}
        onPointerDown={begin("turn")}
        onPointerMove={drag}
        onPointerUp={end}
        onPointerCancel={end}
        onKeyDown={turn}
      />
      <button
        type="button"
        className="fp-viewer__body"
        aria-label={walking ? "Move the viewer" : "Move the camera focus"}
        title={
          walking
            ? "Drag to move around the house · arrow keys nudge"
            : "Drag to move the camera focus · arrow keys nudge"
        }
        onPointerDown={begin("move")}
        onPointerMove={drag}
        onPointerUp={end}
        onPointerCancel={end}
        onKeyDown={move}
      />
    </div>
  );
}
