import { visible, defaultDisplay, type DisplaySettings } from "./display";
import { defaultCamera, type CameraSettings } from "./navigation";
import type { ViewControl } from "./pose";
import { useEffect, useRef, useState } from "react";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type {
  SceneModel,
  ScenePick,
  SceneSelection,
  SectionMode,
} from "@scan-design/shared/contracts";
import { itemFootprint } from "@scan-design/shared/geometry";
import { applySceneModel, type MaterialByRole } from "./applySceneModel.js";
import { makeRenovator } from "./renovation/controller";
import type { Renovation } from "./renovation/config";
import { makeViewerRuntime, type FurnitureEvents } from "./runtime.js";
import "./viewer3d.css";

export interface Viewer3DProps {
  design?: import("@scan-design/shared").DesignState | undefined;
  /** The finish just picked, to play the worker for. Null turns the worker off. */
  renovation?: Renovation | null | undefined;
  /** Selecting, dragging and placing the design's furniture. */
  furniture?: FurnitureEvents;
  studio?: boolean;
  isolate?: boolean;
  preset?: { mode: "orbit" | "top" | "walk" };
  /** Publishes the camera pose and accepts placements from a 2D preview. */
  control?: ViewControl;
  camera?: CameraSettings;
  display?: DisplaySettings;
  exterior?: ReadonlySet<string>;
  onTopDown?: () => void;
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
  design,
  renovation,
  furniture,
  isolate,
  studio = false,
  preset,
  control,
  camera,
  display = defaultDisplay,
  exterior,
  onTopDown,
  scene,
  selection,
  sectionMode,
  onSectionModeChange,
  onPick,
  onReady,
  materials,
  className,
}: Viewer3DProps) {
  const overlay = useRef<SVGSVGElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const runtime = useRef<ReturnType<typeof makeViewerRuntime> | null>(null);
  const meshes = useRef<ReadonlyMap<string, Mesh>>(new Map());
  const renovator = useRef<ReturnType<typeof makeRenovator> | null>(null);
  const played = useRef(renovation);
  const animate = !!design && renovation !== null;
  const fitted = useRef(false);
  const events = useRef({ onPick, onReady, furniture });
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
    events.current = { onPick, onReady, furniture };
  }, [onPick, onReady, furniture]);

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
        overlay.current!,
        studio,
        control,
        () => events.current.furniture,
      );
    } catch {
      setFailed(true);
      return;
    }
    runtime.current = viewer;
    const worker = makeRenovator(viewer.scene, (state) => {
      element.dataset.renovation = state;
    });
    renovator.current = worker;
    viewer.scene.onAfterRenderObservable.addOnce(() =>
      events.current.onReady?.(),
    );
    return () => {
      renovator.current = null;
      worker.dispose();
      fitted.current = false;
      meshes.current = new Map();
      runtime.current = null;
      viewer.dispose();
    };
  }, [attempt, studio, control]);

  useEffect(() => {
    if (!animate) return;
    // The worker is decoration: let the model appear and respond first.
    const timer = setTimeout(() => renovator.current?.prefetch(), 800);
    return () => clearTimeout(timer);
  }, [attempt, studio, control, animate]);

  useEffect(() => {
    if (!runtime.current) return;
    const work = renovation !== played.current ? renovation : undefined;
    played.current = renovation;
    // Any change ends the running effect first, so the design always wins.
    renovator.current?.cancel();
    const before =
      work && renovator.current?.capture(work, scene, meshes.current);
    meshes.current = applySceneModel(
      runtime.current.scene,
      scene,
      materials,
      design,
    );
    if (work && before) {
      // Placed furniture is in the worker's way.
      const items = (design?.items ?? []).flatMap((item) => {
        const asset = design?.assets.find(
          (a) => a.assetId === item.assetId && a.revision === item.revision,
        );
        return asset && !asset.mount && item.levelId === work.levelId
          ? [itemFootprint(item, asset)]
          : [];
      });
      renovator.current?.run(work, scene, before, items);
    }
  }, [attempt, scene, materials, studio, design, renovation]);

  const selectedItem = furniture?.selected;
  const arranging = !!furniture?.interactive && !furniture.placing;
  useEffect(() => {
    const elevations = new Map(
      scene.levels
        .filter((l) => maxLevelIndex === undefined || l.index <= maxLevelIndex)
        .map((l) => [l.id, l.elevationMm]),
    );
    runtime.current?.items.sync(
      design?.items ?? [],
      design?.assets ?? [],
      elevations,
      {
        selected: selectedItem,
        hidden: !!display.hidden.furniture,
        faded: !!isolate,
      },
    );
    runtime.current?.refreshHandles(elevations);
  }, [
    arranging,
    attempt,
    design,
    scene,
    selectedItem,
    display,
    isolate,
    maxLevelIndex,
    studio,
    control,
  ]);

  useEffect(() => {
    if (camera || studio)
      runtime.current?.nav.configure(camera ?? defaultCamera);
  }, [attempt, camera, studio]);

  useEffect(() => {
    if (!runtime.current) return;
    const indices = new Map(scene.levels.map(({ id, index }) => [id, index]));
    for (const descriptor of scene.meshes) {
      const { kind, levelId } = descriptor.metadata;
      const belowSection =
        maxLevelIndex === undefined ||
        (indices.get(levelId) ?? Infinity) <= maxLevelIndex;
      const mesh = meshes.current.get(descriptor.meshId);
      if (!mesh) continue;
      const opacity =
        descriptor.material === "wall"
          ? display.walls
          : kind === "floor"
            ? display.floors
            : 100;
      const dim =
        isolate &&
        selection &&
        (selection.id !== descriptor.metadata.id ||
          (selection.kind === "wall" &&
            descriptor.metadata.kind === "wall" &&
            selection.side !== descriptor.metadata.side));
      mesh.visibility = (opacity / 100) * (dim ? 0.18 : 1);
      mesh.setEnabled(
        opacity > 0 &&
          belowSection &&
          !(kind === "ceiling" && hideCeilings) &&
          visible(
            descriptor.metadata,
            display,
            exterior,
            descriptor.material === "wall",
          ),
      );
    }
    runtime.current.update(meshes.current, selection, display);
    if (!fitted.current) fitted.current = runtime.current.fit();
  }, [
    attempt,
    scene,
    materials,
    selection,
    isolate,
    hideCeilings,
    maxLevelIndex,
    display,
    exterior,
    studio,
  ]);

  useEffect(() => {
    if (!preset || !runtime.current) return;
    if (preset.mode === "walk") {
      runtime.current.nav.enter(scene, selection?.id);
      canvas.current?.focus({ preventScroll: true });
      return;
    }
    if (preset.mode === "top") runtime.current.topDown();
    else runtime.current.orbit();
    runtime.current.fit();
  }, [preset, attempt, studio]);
  function toggleCeilings() {
    setLocalHideCeilings(!hideCeilings);
    onSectionModeChange?.({ ...sectionMode, hideCeilings: !hideCeilings });
  }

  return (
    <section
      className={["sd-viewer3d", className].filter(Boolean).join(" ")}
      aria-label="3D floorplan"
      onDragOver={(e) => {
        if (!furniture?.interactive || !furniture.placing) return;
        e.preventDefault();
        runtime.current?.hoverPlace(e.clientX, e.clientY);
      }}
      onDrop={(e) => {
        if (!furniture?.interactive || !furniture.placing) return;
        e.preventDefault();
        runtime.current?.dropPlace(e.clientX, e.clientY);
      }}
    >
      <div
        className="sd-viewer3d__toolbar"
        role="group"
        aria-label="View controls"
      >
        <button
          type="button"
          onClick={() =>
            preset?.mode === "walk"
              ? runtime.current?.nav.enter(scene, selection?.id)
              : runtime.current?.fit()
          }
          disabled={failed}
        >
          {preset?.mode === "walk" ? "Reset walk" : "Fit to model"}
        </button>
        <button
          type="button"
          onClick={onTopDown ?? (() => runtime.current?.topDown())}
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
      <svg className="sd-measure" ref={overlay} aria-hidden="true">
        <line />
        <text textAnchor="middle" />
      </svg>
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
