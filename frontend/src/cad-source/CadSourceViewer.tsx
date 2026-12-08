import { useEffect, useRef, useState } from "react";
import { loadVerifiedDxf } from "./artifact";
import type { CadSource } from "./artifact";
import type {
  CadFidelity,
  CadFrame,
  CadFrameWindow,
  CadLayer,
  CadLayout,
  CadSourceState,
  CadSourceView,
} from "./viewport";
import "./cad-source.css";

export interface CadSourceViewerProps {
  source: CadSource | null;
  onStateChange?: (state: CadSourceState) => void;
  /** A ready view belongs to the current artifact. Null invalidates the preceding view. */
  onViewChange?: (view: CadSourceView | null) => void;
}

const frameUrl = `${import.meta.env.BASE_URL}src/cad-source/frame.html`;
const timeoutMs = 60_000;

export function CadSourceViewer(props: CadSourceViewerProps) {
  const { source } = props;
  const [attempt, setAttempt] = useState(0);
  if (!source)
    return <p role="status">No verified CAD drawing is available.</p>;
  const { sourceId, artifact } = source;
  const conversion =
    artifact.sourceKind === "dwg" ? artifact.conversion : undefined;
  const identity = [
    sourceId,
    artifact.sourceKind,
    artifact.sha256,
    artifact.sizeBytes,
    artifact.dxfRevision,
    conversion?.originalSha256,
    conversion?.originalRevision,
    conversion?.provider,
    conversion?.providerVersion,
  ];
  return (
    <DrawingSession
      key={JSON.stringify([...identity, attempt])}
      {...props}
      source={source}
      retry={() => setAttempt((value) => value + 1)}
    />
  );
}

function DrawingSession({
  source,
  onStateChange,
  onViewChange,
  retry,
}: Omit<CadSourceViewerProps, "source"> & {
  source: CadSource;
  retry: () => void;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const latest = useRef({ source, onStateChange, onViewChange });
  const [state, setState] = useState<CadSourceState>({
    status: "loading",
    stage: "verify",
  });
  const [fidelity, setFidelity] = useState<CadFidelity>();
  useEffect(() => {
    latest.current = { source, onStateChange, onViewChange };
  }, [source, onStateChange, onViewChange]);

  useEffect(() => {
    const host = mount.current!;
    const controller = new AbortController();
    const { signal } = controller;
    let frame: HTMLIFrameElement | undefined;
    let engine: CadFrame | undefined;
    let stage: "verify" | "render" = "verify";
    let ready = false;
    let disposed = false;
    const publish = (next: CadSourceState) => {
      setState(next);
      latest.current.onStateChange?.(next);
    };
    const removeFrame = () => {
      try {
        engine?.dispose();
      } finally {
        frame?.remove();
        frame = undefined;
        engine = undefined;
      }
    };
    const fail = () => {
      if (disposed || signal.aborted) return;
      controller.abort();
      removeFrame();
      if (ready) latest.current.onViewChange?.(null);
      ready = false;
      publish({ status: "error", stage });
    };
    const timeout = window.setTimeout(fail, timeoutMs);

    async function start() {
      publish({ status: "loading", stage });
      try {
        const bytes = await loadVerifiedDxf(latest.current.source, signal);
        signal.throwIfAborted();
        stage = "render";
        publish({ status: "loading", stage });
        const viewportFrame = document.createElement("iframe");
        frame = viewportFrame;
        frame.title = "CAD drawing viewport";
        frame.src = frameUrl;
        frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
        frame.referrerPolicy = "no-referrer";
        await new Promise<void>((resolve, reject) => {
          viewportFrame.addEventListener("load", () => resolve(), {
            once: true,
            signal,
          });
          viewportFrame.addEventListener("error", reject, {
            once: true,
            signal,
          });
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
          host.append(viewportFrame);
        });
        signal.throwIfAborted();
        engine = (viewportFrame.contentWindow as CadFrameWindow | null)
          ?.cadSourceFrame;
        if (!engine) throw new Error("CAD frame failed to initialize.");
        const view = await engine.open(bytes, (value) => {
          if (!signal.aborted) setFidelity(value);
        });
        signal.throwIfAborted();
        viewportFrame.contentDocument
          ?.querySelector("canvas")
          ?.addEventListener("webglcontextlost", fail, { once: true, signal });
        ready = true;
        publish({ status: "ready", view });
        latest.current.onViewChange?.(view);
      } catch {
        fail();
      } finally {
        window.clearTimeout(timeout);
      }
    }
    void start();
    return () => {
      disposed = true;
      window.clearTimeout(timeout);
      controller.abort();
      removeFrame();
      if (ready) latest.current.onViewChange?.(null);
    };
  }, []);

  return (
    <section
      className="cad-source"
      aria-label="CAD source drawing"
      aria-busy={state.status === "loading"}
    >
      {state.status === "ready" && <DrawingControls view={state.view} />}
      <div
        className="cad-source__drawing"
        data-ready={state.status === "ready"}
      >
        <div ref={mount} className="cad-source__frame" />
        {state.status === "loading" && (
          <p className="cad-source__status" role="status">
            {state.stage === "verify"
              ? "Downloading and verifying drawing…"
              : "Rendering drawing…"}
          </p>
        )}
        {state.status === "error" && (
          <div className="cad-source__status" role="alert">
            <p>
              {state.stage === "verify"
                ? "The selected drawing could not be downloaded or verified."
                : "The CAD viewer could not display this drawing."}
            </p>
            <button type="button" onClick={retry}>
              Retry drawing
            </button>
          </div>
        )}
      </div>
      {state.status === "ready" &&
        fidelity &&
        (fidelity.missingFonts.length > 0 ||
          fidelity.missingGlyphCount > 0 ||
          fidelity.unresolvedXrefs > 0 ||
          fidelity.unsupportedEntities > 0) && (
          <details className="cad-source__fidelity">
            <summary>
              Drawing fidelity warnings. Verify dimensions and symbols.
            </summary>
            {fidelity.missingFonts.length > 0 && (
              <p>
                Unavailable fonts use Noto Sans where possible. Verify
                annotation placement and symbols against the source. Fonts
                requested include {fidelity.missingFonts.join(", ")}.
              </p>
            )}
            {fidelity.missingGlyphCount > 0 && (
              <p>
                The viewer reported missing glyphs. Verify affected annotations
                against the source.
              </p>
            )}
            {fidelity.unresolvedXrefs > 0 && (
              <p>External drawing references are unresolved.</p>
            )}
            {fidelity.unsupportedEntities > 0 && (
              <p>Some drawing entities could not be displayed.</p>
            )}
          </details>
        )}
    </section>
  );
}

function DrawingControls({ view }: { view: CadSourceView }) {
  const [layout, setLayout] = useState<CadLayout>(() => view.getLayout());
  const [layers, setLayers] = useState<readonly CadLayer[]>(() =>
    view.getLayers(),
  );
  const [contrast, setContrast] = useState(false);
  const layouts = view.getLayouts();
  useEffect(() => view.onLayoutChange(setLayout), [view]);
  useEffect(() => view.onLayersChange(setLayers), [view]);

  return (
    <div
      className="cad-source__controls"
      role="group"
      aria-label="Drawing controls"
    >
      <button type="button" onClick={() => view.zoom(1.25)}>
        Zoom in
      </button>
      <button type="button" onClick={() => view.zoom(0.8)}>
        Zoom out
      </button>
      <button type="button" onClick={() => view.fitDrawing()}>
        Fit drawing
      </button>
      <button
        type="button"
        aria-pressed={contrast}
        onClick={() => {
          view.setHighContrast(!contrast);
          setContrast(!contrast);
        }}
      >
        High contrast
      </button>
      {layouts.length > 1 && (
        <label>
          Layout{" "}
          <select
            value={layout.name}
            onChange={(event) => view.setLayout(event.target.value)}
          >
            {layouts.map(({ name }) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      )}
      <details className="cad-source__layers">
        <summary>Layers</summary>
        <div>
          {layers.map(({ name, visible }) => (
            <label key={name}>
              <input
                type="checkbox"
                checked={visible}
                onChange={(event) =>
                  view.setLayerVisible(name, event.target.checked)
                }
              />{" "}
              {name}
            </label>
          ))}
        </div>
      </details>
    </div>
  );
}
