import { useEffect, useRef, type ReactNode } from "react";
import { defaultCamera, type CameraSettings } from "../viewer3d/navigation";
import {
  layerNames,
  type Layer,
  type DisplaySettings,
} from "../viewer3d/display";
import "./views.css";

export type View = "floor" | "ceiling" | "orbit" | "top" | "walk";
export const shortcuts: Record<string, View> = {
  "1": "floor",
  "2": "ceiling",
  "3": "orbit",
  "4": "walk",
};

function NumberSetting({
  name,
  value,
  min,
  max,
  unit,
  change,
}: {
  name: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  change: (value: number) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (field.current && document.activeElement !== field.current)
      field.current.value = String(value);
  }, [value]);
  return (
    <div className="fp-number">
      <span>{name}</span>
      <input
        aria-label={name + " slider"}
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => change(e.target.valueAsNumber)}
      />
      <input
        ref={field}
        aria-label={name}
        type="number"
        min={min}
        max={max}
        defaultValue={value}
        onChange={(e) => {
          if (e.target.validity.valid && e.target.value)
            change(e.target.valueAsNumber);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        onBlur={(e) => {
          const v = e.target.valueAsNumber;
          const n = Number.isFinite(v)
            ? Math.round(Math.max(min, Math.min(max, v)))
            : value;
          change(n);
          e.target.value = String(n);
        }}
      />
      {unit}
    </div>
  );
}

export function ViewBar({
  view,
  choose,
  camera,
  configure,
  display,
  update,
  ceiling,
  showCeiling,
  children,
}: {
  view: View;
  choose: (v: View) => void;
  camera: CameraSettings;
  configure: (c: CameraSettings) => void;
  display: DisplaySettings;
  update: (d: DisplaySettings) => void;
  ceiling: boolean;
  showCeiling: (v: boolean) => void;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const three = view !== "floor" && view !== "ceiling";
  function close() {
    root.current?.querySelectorAll("details").forEach((d) => (d.open = false));
  }
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) close();
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") close();
    }
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", key);
    };
  }, []);
  useEffect(close, [view]);
  function item(v: View, title: string, key?: string) {
    return (
      <button
        aria-pressed={view === v}
        aria-keyshortcuts={key}
        onClick={() => {
          choose(v);
          close();
        }}
      >
        {title}
        {key && <kbd>{key}</kbd>}
      </button>
    );
  }
  return (
    <div ref={root} className="fp-switch">
      <span>1F</span>
      <button aria-pressed={!three} onClick={() => choose("floor")}>
        2D
      </button>
      <details name="view-options">
        <summary aria-label="2D options">▾</summary>
        <div>
          {item("floor", "Floor", "1")}
          {item("ceiling", "Ceiling", "2")}
          {children}
        </div>
      </details>
      <button aria-pressed={three} onClick={() => choose("orbit")}>
        3D
      </button>
      <details name="view-options">
        <summary aria-label="3D options">▾</summary>
        <div>
          {item("orbit", "Top view", "3")}
          {item("walk", "Walk", "4")}
          {item("top", "Top-down")}
        </div>
      </details>
      {three && (
        <>
          <details name="view-options" className="fp-panel">
            <summary>Visibility</summary>
            <div>
              <strong>Structure</strong>
              <label>
                <input
                  type="checkbox"
                  checked={ceiling}
                  onChange={() => showCeiling(!ceiling)}
                />
                Ceilings
              </label>
              {(Object.keys(layerNames) as Layer[]).map((k) => (
                <label key={k}>
                  <input
                    type="checkbox"
                    checked={!display.hidden[k]}
                    onChange={() =>
                      update({
                        ...display,
                        hidden: { ...display.hidden, [k]: !display.hidden[k] },
                      })
                    }
                  />
                  {layerNames[k]}
                </label>
              ))}
              <button
                onClick={() => {
                  update({ ...display, hidden: {}, walls: 100, floors: 100 });
                  showCeiling(true);
                }}
              >
                Show hidden <kbd>Alt+H</kbd>
              </button>
              <strong>3D distance</strong>
              {(["off", "center", "margin"] as const).map((d, i) => (
                <label key={d}>
                  <input
                    type="radio"
                    name="distance"
                    checked={display.distance === d}
                    onChange={() => update({ ...display, distance: d })}
                  />
                  {
                    [
                      "Hide dimension lines",
                      "Center point distance",
                      "Margin distance",
                    ][i]
                  }
                </label>
              ))}
              {display.distance !== "off" && (
                <small>Pick two objects to measure their bounding boxes.</small>
              )}
            </div>
          </details>
          <details name="view-options" className="fp-panel">
            <summary>Display</summary>
            <div>
              <strong>Wireframe</strong>
              <div className="fp-choice">
                {(["off", "white", "black"] as const).map((w) => (
                  <button
                    key={w}
                    aria-pressed={display.wire === w}
                    onClick={() => update({ ...display, wire: w })}
                  >
                    {w !== "off" && <i style={{ background: w }} />}
                    {w}
                  </button>
                ))}
              </div>
              <strong>Graphics</strong>
              <div className="fp-choice">
                {["Quality", "Performance"].map((name, i) => (
                  <button
                    key={name}
                    aria-pressed={display.performance === !!i}
                    onClick={() => update({ ...display, performance: !!i })}
                  >
                    {name}
                  </button>
                ))}
              </div>
              <NumberSetting
                name="Wall opacity"
                unit="%"
                min={0}
                max={100}
                value={display.walls}
                change={(walls) => update({ ...display, walls })}
              />
              <NumberSetting
                name="Floor opacity"
                unit="%"
                min={0}
                max={100}
                value={display.floors}
                change={(floors) => update({ ...display, floors })}
              />
            </div>
          </details>
          <details name="view-options" className="fp-panel">
            <summary>Camera</summary>
            <div>
              {view !== "walk" &&
                (["zoomMouse", "rotateMouse"] as const).map((k, i) => (
                  <fieldset key={k}>
                    <legend>{i ? "Rotation" : "Zoom"} center</legend>
                    {["Canvas", "Mouse"].map((name, j) => (
                      <label key={name}>
                        <input
                          type="radio"
                          name={k}
                          checked={camera[k] === !!j}
                          onChange={() => configure({ ...camera, [k]: !!j })}
                        />
                        {name}
                      </label>
                    ))}
                  </fieldset>
                ))}
              <label>
                <input
                  type="checkbox"
                  checked={camera.locked}
                  onChange={() =>
                    configure({ ...camera, locked: !camera.locked })
                  }
                />
                Lock camera rotation
              </label>
              <NumberSetting
                name="Movement speed"
                unit="%"
                min={10}
                max={200}
                value={camera.speed}
                change={(speed) => configure({ ...camera, speed })}
              />
              <NumberSetting
                name="FOV"
                unit="°"
                min={25}
                max={110}
                value={camera.fov}
                change={(fov) => configure({ ...camera, fov })}
              />
              <NumberSetting
                name="Walk height"
                unit="mm"
                min={200}
                max={3000}
                value={camera.height}
                change={(height) => configure({ ...camera, height })}
              />
              <button onClick={() => configure(defaultCamera)}>
                Reset camera settings
              </button>
            </div>
          </details>
        </>
      )}
      {view !== "floor" && (
        <div className="fp-view-hint">
          {view === "walk"
            ? "Walk · WASD or arrows to move · Drag to look · Drag the dot on the small plan to jump rooms"
            : view === "ceiling"
              ? "Ceiling plan · 1 for floor"
              : "WASD or arrows to pan · Drag the dot on the small plan to move the view"}
        </div>
      )}
    </div>
  );
}
