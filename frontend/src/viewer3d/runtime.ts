import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import "@babylonjs/core/Culling/ray.js";
import { Engine } from "@babylonjs/core/Engines/engine.js";
import { PointerEventTypes } from "@babylonjs/core/Events/pointerEvents.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import "@babylonjs/core/Rendering/edgesRenderer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { CreateLineSystem } from "@babylonjs/core/Meshes/Builders/linesBuilder.js";
import type { ScenePick, SceneSelection } from "@scan-design/shared/contracts";

const NORTH_UP_ALPHA = -Math.PI / 2;
const TOP_BETA = 0.001;

function pickMetadata(
  mesh: { metadata: unknown } | null | undefined,
): ScenePick | undefined {
  return mesh?.metadata as ScenePick | undefined;
}

function isSelected(
  pick: ScenePick,
  selection: SceneSelection | null | undefined,
) {
  if (
    !selection ||
    pick.id !== selection.id ||
    pick.levelId !== selection.levelId
  )
    return false;
  if (selection.kind === "room")
    return pick.kind === "floor" || pick.kind === "ceiling";
  return (
    pick.kind === selection.kind &&
    (selection.kind !== "wall" ||
      selection.side === undefined ||
      (pick.kind === "wall" && selection.side === pick.side))
  );
}

export function makeViewerRuntime(
  canvas: HTMLCanvasElement,
  onPick: (pick: ScenePick) => void,
  studio = false,
) {
  const engine = new Engine(canvas, true);
  let disposeResize: (() => void) | undefined;
  try {
    const scene = new Scene(engine);
    scene.clearColor = studio
      ? new Color4(0.955, 0.964, 0.975, 1)
      : new Color4(0.91, 0.93, 0.94, 1);
    const grid = studio
      ? CreateLineSystem(
          "studio-grid",
          {
            lines: Array.from({ length: 121 }, (_, i) => {
              const x = (i - 60) / 2;
              return [
                [new Vector3(x, -0.12, -30), new Vector3(x, -0.12, 30)],
                [new Vector3(-30, -0.12, x), new Vector3(30, -0.12, x)],
              ];
            }).flat(),
          },
          scene,
        )
      : undefined;
    if (grid) {
      grid.isPickable = false;
      grid.color = new Color3(0.882, 0.905, 0.93);
      grid.alpha = 0.65;
    }
    const camera = new ArcRotateCamera(
      "scan-design:camera",
      -Math.PI * 0.67,
      Math.PI * (studio ? 0.19 : 0.29),
      12,
      Vector3.Zero(),
      scene,
    );
    camera.lowerBetaLimit = TOP_BETA;
    camera.upperBetaLimit = Math.PI / 2 + 0.12;
    camera.wheelDeltaPercentage = 0.08;
    camera.pinchDeltaPercentage = 0.006;
    camera.attachControl(canvas, false);

    const ambient = new HemisphericLight(
      "scan-design:ambient",
      new Vector3(0, 1, 0),
      scene,
    );
    ambient.groundColor = new Color3(0.5, 0.52, 0.55);
    ambient.intensity = 0.92;
    const key = new DirectionalLight(
      "scan-design:key",
      new Vector3(-0.65, -1, 0.35),
      scene,
    );
    key.intensity = 1.05;

    let meshes: ReadonlyMap<string, Mesh> = new Map();
    let hover: Mesh | undefined;
    let selection: SceneSelection | null | undefined;
    let outlined = new Set<Mesh>();

    function updateHighlights() {
      const next = new Set<Mesh>();
      for (const mesh of meshes.values()) {
        if (!mesh.isEnabled()) continue;
        const pick = pickMetadata(mesh);
        const selected = pick && isSelected(pick, selection);
        if (!selected && mesh !== hover) continue;
        next.add(mesh);
        if (!outlined.has(mesh)) mesh.enableEdgesRendering();
        mesh.edgesWidth = selected ? 2.5 : 1.7;
        mesh.edgesColor.set(
          selected ? 0.08 : 0.19,
          selected ? 0.4 : 0.55,
          0.76,
          1,
        );
      }
      for (const mesh of outlined) {
        if (!next.has(mesh) && !mesh.isDisposed()) mesh.disableEdgesRendering();
      }
      outlined = next;
    }

    function clearHover() {
      if (!hover) return;
      hover = undefined;
      updateHighlights();
    }

    scene.pointerMovePredicate = (mesh) =>
      mesh.isPickable &&
      mesh.isVisible &&
      mesh.isEnabled() &&
      meshes.get(mesh.id) === mesh;
    scene.onPointerObservable.add(
      ({ type, pickInfo, event }) => {
        const picked = pickInfo?.pickedMesh;
        const mesh = picked ? meshes.get(picked.id) : undefined;
        const current = mesh === picked ? mesh : undefined;
        if (type === PointerEventTypes.POINTERMOVE) {
          const next =
            "buttons" in event && event.buttons ? undefined : current;
          if (next === hover) return;
          hover = next;
          updateHighlights();
        } else if (!("button" in event) || event.button === 0) {
          const pick = pickMetadata(current);
          if (pick) onPick({ ...pick });
        }
      },
      PointerEventTypes.POINTERMOVE |
        PointerEventTypes.POINTERTAP |
        PointerEventTypes.POINTERDOUBLETAP,
    );
    canvas.addEventListener("pointerleave", clearHover);

    const resize = () => {
      if (!scene.isDisposed) engine.resize();
    };
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(resize);
    if (observer) observer.observe(canvas);
    else canvas.ownerDocument.defaultView?.addEventListener("resize", resize);
    disposeResize = () => {
      observer?.disconnect();
      if (!observer)
        canvas.ownerDocument.defaultView?.removeEventListener("resize", resize);
    };
    resize();
    const render = () => scene.render();
    engine.runRenderLoop(render);

    return {
      scene,
      update(
        next: ReadonlyMap<string, Mesh>,
        selected: SceneSelection | null | undefined,
      ) {
        meshes = next;
        selection = selected;
        if (hover && (next.get(hover.id) !== hover || !hover.isEnabled()))
          hover = undefined;
        updateHighlights();
      },
      fit() {
        const visible = [...meshes.values()].filter((mesh) => mesh.isEnabled());
        if (!visible.length) return false;
        let min = new Vector3(Infinity, Infinity, Infinity);
        let max = new Vector3(-Infinity, -Infinity, -Infinity);
        for (const mesh of visible) {
          const box = mesh.getBoundingInfo().boundingBox;
          min = Vector3.Minimize(min, box.minimumWorld);
          max = Vector3.Maximize(max, box.maximumWorld);
        }
        const radius = Math.max(0.25, Vector3.Distance(min, max) / 2);
        const aspect = Math.max(0.01, engine.getAspectRatio(camera));
        const verticalFov = camera.fov / 2;
        const horizontalFov = Math.atan(Math.tan(verticalFov) * aspect);
        camera.setTarget(min.add(max).scale(0.5), false, false, true);
        if (grid) {
          grid.position.x = Math.round(camera.target.x);
          grid.position.z = Math.round(camera.target.z);
        }
        camera.radius =
          (radius / Math.sin(Math.min(verticalFov, horizontalFov))) * 1.07;
        camera.lowerRadiusLimit = 0.1;
        camera.upperRadiusLimit = camera.radius * 8;
        camera.minZ = Math.max(0.01, radius / 2500);
        camera.maxZ = Math.max(100, camera.upperRadiusLimit + radius * 4);
        return true;
      },
      orbit() {
        camera.inertialAlphaOffset = 0;
        camera.inertialBetaOffset = 0;
        camera.alpha = -Math.PI * 0.67;
        camera.beta = Math.PI * 0.19;
      },
      topDown() {
        camera.inertialAlphaOffset = 0;
        camera.inertialBetaOffset = 0;
        camera.alpha = NORTH_UP_ALPHA;
        camera.beta = TOP_BETA;
      },
      dispose() {
        disposeResize?.();
        canvas.removeEventListener("pointerleave", clearHover);
        engine.stopRenderLoop(render);
        camera.detachControl();
        scene.dispose();
        engine.dispose();
      },
    };
  } catch (error) {
    disposeResize?.();
    engine.dispose();
    throw error;
  }
}
