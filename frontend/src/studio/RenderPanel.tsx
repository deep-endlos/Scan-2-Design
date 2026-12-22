import { useEffect, useState } from "react";
import {
  API_BASE_PATH,
  type DesignState,
  type RenderRecord,
  type RenderSettings,
} from "@scan-design/shared";
import type { ViewControl } from "../viewer3d/pose";
import { request } from "./CatalogueSidebar";
import "./render.css";

export function RenderPanel({
  projectId,
  control,
  design,
  ready,
}: {
  projectId: string;
  control: ViewControl;
  design: DesignState | undefined;
  ready: boolean;
}) {
  const url = API_BASE_PATH + "/projects/" + projectId + "/renders";
  const [preset, setPreset] = useState<RenderSettings["preset"]>("daylight");
  const [standard, setStandard] = useState(true);
  const [exposure, setExposure] = useState(0);
  const [items, setItems] = useState<RenderRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, reload] = useState(0);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: number;
    async function load() {
      try {
        const list = await request<RenderRecord[]>(url);
        if (!active) return;
        setOffline(false);
        setItems(list);
        if (!list.some((x) => x.status === "queued" || x.status === "running"))
          return;
      } catch {
        if (!active) return;
        setOffline(true);
      }
      timer = window.setTimeout(load, 2500);
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [url, refresh]);
  async function submit() {
    const camera = control.capture?.();
    if (!camera || !design) {
      setError("Wait for the 3D view to load.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await request(url, {
        schemaVersion: 1,
        versionId: design.versionId,
        revision: design.revision,
        camera,
        preset,
        exposure,
        quality: standard ? "standard" : "draft",
        output: standard
          ? { width: 1024, height: 576 }
          : { width: 512, height: 288 },
      } satisfies RenderSettings);
      reload((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="render-panel">
      <h2>Render a still</h2>
      <p>
        Frame the room in 3D. Drag to look around and use WASD to move. The
        image includes ceilings and uses a 16∶9 frame.
      </p>
      <label>
        Lighting
        <select
          value={preset}
          onChange={(e) =>
            setPreset(e.target.value === "clay" ? "clay" : "daylight")
          }
        >
          <option value="daylight">Daylight</option>
          <option value="clay">Neutral clay</option>
        </select>
      </label>
      <label>
        Quality
        <select
          value={standard ? "standard" : "draft"}
          onChange={(e) => setStandard(e.target.value === "standard")}
        >
          <option value="draft">Draft · 512 × 288</option>
          <option value="standard">Standard · 1024 × 576</option>
        </select>
      </label>
      <label>
        Exposure · {exposure} EV
        <input
          type="range"
          min="-5"
          max="5"
          step=".25"
          value={exposure}
          onChange={(e) => setExposure(Number(e.target.value))}
        />
      </label>
      <button
        className="fp-review"
        disabled={busy || !ready || !design}
        onClick={() => void submit()}
      >
        {busy ? "Queuing…" : "Render current view"}
      </button>
      {!ready && <p>Return to 3D and save any finish changes first.</p>}
      {error && <p role="alert">{error}</p>}
      <h2>Render gallery</h2>
      {offline ? (
        <p role="status">Reconnecting…</p>
      ) : (
        !items.length && (
          <p>Images will appear here. You can leave while Cycles renders.</p>
        )
      )}
      {items.map(({ id, status, settings: s, seconds }) => (
        <article key={id}>
          {status === "done" && (
            <a
              href={url + "/" + id + "/image"}
              target="_blank"
              rel="noreferrer"
            >
              <img
                loading="lazy"
                src={url + "/" + id + "/image"}
                alt={s.preset + " interior · open full image"}
              />
            </a>
          )}
          <strong>
            {s.preset} · {s.output.width} × {s.output.height}
          </strong>
          <div role="status">
            Revision {s.revision} ·{" "}
            {status === "failed"
              ? "Failed. Render again to retry."
              : status === "done"
                ? seconds + " s"
                : status === "running"
                  ? "Rendering…"
                  : "Queued"}
          </div>
        </article>
      ))}
    </section>
  );
}
