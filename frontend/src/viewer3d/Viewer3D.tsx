import { useEffect, useRef, useState } from "react";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type {
  SceneModel,
  ScenePick,
  SceneSelection,
  SectionMode,
} from "@scan-design/shared/contracts";
import { applySceneModel, type MaterialByRole } from "./applySceneModel.js";
import { makeViewerRuntime } from "./runtime.js";
import "./viewer3d.css";

export interface Viewer3DProps {
  studio?: boolean;
  preset?: { mode: "orbit" | "top" };
  scene: SceneModel;
  selection?: SceneSelection | null;
  sectionMode?: SectionMode;
  onSectionModeChange?: (mode: SectionMode) => void;
  onPick?: (pick: ScenePick) => void;
  onReady?: () => void;
  materials?: MaterialByRole;
  className?: string;
}

export function Viewer3D({
  studio = false,
  preset,
  scene,
  selection,
  sectionMode,
  onSectionModeChange,
  onPick,
  onReady,
  materials,
  className,
}: Viewer3DProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const runtime = useRef<ReturnType<typeof makeViewerRuntime> | null>(null);
  const meshes = useRef<ReadonlyMap<string, Mesh>>(new Map());
  const fitted = useRef(false);
  const events = useRef({ onPick, onReady });
  const requestedHideCeilings = sectionMode?.hideCeilings ?? true;
  const [localHideCeilings, setLocalHideCeilings] = useState(
    requestedHideCeilings,
  );
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const hideCeilings =
    onSectionModeChange && sectionMode
      ? requestedHideCeilings
      : localHideCeilings;
  const maxLevelIndex = sectionMode?.maxLevelIndex;

  useEffect(() => {
    events.current = { onPick, onReady };
  }, [onPick, onReady]);

  useEffect(() => {
    setLocalHideCeilings(requestedHideCeilings);
  }, [requestedHideCeilings]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let viewer: ReturnType<typeof makeViewerRuntime>;
    try {
      viewer = makeViewerRuntime(
        element,
        (pick) => events.current.onPick?.(pick),
        studio,
      );
    } catch {
      setFailed(true);
      return;
    }
    runtime.current = viewer;
    viewer.scene.onAfterRenderObservable.addOnce(() =>
      events.current.onReady?.(),
    );
    return () => {
      fitted.current = false;
      meshes.current = new Map();
      runtime.current = null;
      viewer.dispose();
    };
  }, [attempt, studio]);

  useEffect(() => {
    if (runtime.current)
      meshes.current = applySceneModel(runtime.current.scene, scene, materials);
  }, [attempt, scene, materials]);

  useEffect(() => {
    if (!runtime.current) return;
    const indices = new Map(scene.levels.map(({ id, index }) => [id, index]));
    for (const descriptor of scene.meshes) {
      const { kind, levelId } = descriptor.metadata;
      const belowSection =
        maxLevelIndex === undefined ||
        (indices.get(levelId) ?? Infinity) <= maxLevelIndex;
      meshes.current
        .get(descriptor.meshId)
        ?.setEnabled(belowSection && !(kind === "ceiling" && hideCeilings));
    }
    runtime.current.update(meshes.current, selection);
    if (!fitted.current) fitted.current = runtime.current.fit();
  }, [attempt, scene, materials, selection, hideCeilings, maxLevelIndex]);

  useEffect(() => {
    if (!preset || !runtime.current) return;
    if (preset.mode === "top") runtime.current.topDown();
    else runtime.current.orbit();
    runtime.current.fit();
  }, [preset, attempt]);
  function toggleCeilings() {
    setLocalHideCeilings(!hideCeilings);
    onSectionModeChange?.({ ...sectionMode, hideCeilings: !hideCeilings });
  }

  return (
    <section
      className={["sd-viewer3d", className].filter(Boolean).join(" ")}
      aria-label="3D floorplan"
    >
      <div
        className="sd-viewer3d__toolbar"
        role="group"
        aria-label="View controls"
      >
        <button
          type="button"
          onClick={() => runtime.current?.fit()}
          disabled={failed}
        >
          Fit to model
        </button>
        <button
          type="button"
          onClick={() => runtime.current?.topDown()}
          disabled={failed}
        >
          Top-down
        </button>
        <button
          type="button"
          onClick={toggleCeilings}
          aria-pressed={!hideCeilings}
          disabled={failed}
        >
          Ceiling
        </button>
      </div>
      <canvas
        ref={canvas}
        className="sd-viewer3d__canvas"
        aria-label="3D model"
        tabIndex={0}
      />
      {failed && (
        <div className="sd-viewer3d__error" role="alert">
          <p>
            The 3D viewer could not start. Check that WebGL is available in this
            browser.
          </p>
          <button
            type="button"
            onClick={() => {
              setFailed(false);
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </button>
        </div>
      )}
    </section>
  );
}
