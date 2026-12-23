import type { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera.js";
import { Vector3, Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { SceneModel } from "@scan-design/shared/contracts";
import { roomLabelPosition } from "../editor2d/room-label";
import type { ViewPlacement, ViewPose } from "./pose";

export const defaultCamera = {
  zoomMouse: false,
  rotateMouse: false,
  locked: false,
  speed: 100,
  fov: 60,
  height: 1500,
};
export type CameraSettings = typeof defaultCamera;

// Use interior scanlines, including floor cutouts. A bounding-box centre can land outside an L-shaped room.
function entry(model: SceneModel, roomId?: string) {
  let best: { x: number; z: number; y: number; score: number } | undefined;
  for (const mesh of model.meshes) {
    if (mesh.geometry !== "surface" || mesh.metadata.kind !== "floor") continue;
    const ring = (points: typeof mesh.outer) =>
      points.map(({ x, z }) => ({ x, y: z }));
    const polygon = ring(mesh.outer);
    const ys = polygon.map((p) => p.y);
    const low = Math.min(...ys),
      high = Math.max(...ys);
    const point = roomLabelPosition(
      { polygon, holes: (mesh.holes ?? []).map(ring) },
      low,
      high,
    );
    if (!point) continue;
    const score = point.width * (high - low);
    const candidate = {
      x: point.x - point.width * 0.19,
      z: point.y,
      y: mesh.outer[0]!.y,
      score,
    };
    if (mesh.metadata.id === roomId) return candidate;
    if (!best || score > best.score) best = candidate;
  }
  const b = model.bounds;
  return (
    best ?? {
      x: b ? (b.min.x + b.max.x) / 2 : 0,
      z: b ? b.min.z - 2000 : 0,
      y: model.levels[0]?.elevationMm ?? 0,
    }
  );
}

// Orbit and top-down views pan on WASD / arrows at this many view radii per second.
const PAN_RADII_PER_SECOND = 0.7;
const PAN_MIN_SPEED = 1.5;

export function navigation(
  canvas: HTMLCanvasElement,
  orbit: ArcRotateCamera,
  studio = false,
) {
  const scene = orbit.getScene();
  const walk = new UniversalCamera("scan-design:walk", Vector3.Zero(), scene);
  walk.inputs.clear();
  walk.minZ = 0.025;
  let settings = defaultCamera;
  let base = 0;
  const keys = new Set<string>();
  let look: { x: number; y: number; id: number } | undefined;
  let pivot: { point: Vector3; local: Vector3; id: number } | undefined;
  let lockedAngles: [number, number] | undefined;
  let held = false;
  const walking = () => scene.activeCamera === walk;
  function reset() {
    keys.clear();
    look = undefined;
    pivot = undefined;
  }
  function down(e: PointerEvent) {
    pivot = undefined;
    if (e.button !== 0 || settings.locked) return;
    if (walking()) {
      canvas.setPointerCapture(e.pointerId);
      look = { x: e.clientX, y: e.clientY, id: e.pointerId };
    } else if (settings.rotateMouse && !e.ctrlKey) {
      const rect = canvas.getBoundingClientRect();
      const point = scene.pick(
        e.clientX - rect.left,
        e.clientY - rect.top,
      )?.pickedPoint;
      // Store the target-to-pivot offset in camera space to keep the picked point under the cursor.
      pivot = point
        ? {
            point,
            id: e.pointerId,
            local: Vector3.TransformNormal(
              point.subtract(orbit.target),
              orbit.getViewMatrix(),
            ),
          }
        : undefined;
    }
  }
  function move(e: PointerEvent) {
    if (held || !look || look.id !== e.pointerId) return;
    walk.rotation.y += (e.clientX - look.x) * 0.004;
    walk.rotation.x = Math.max(
      -1.54,
      Math.min(1.54, walk.rotation.x + (e.clientY - look.y) * 0.004),
    );
    look.x = e.clientX;
    look.y = e.clientY;
  }
  function up(e: PointerEvent) {
    if (pivot?.id === e.pointerId) pivot.id = -1;
    if (look?.id === e.pointerId) look = undefined;
  }
  function key(e: KeyboardEvent) {
    const k = e.key.toLowerCase();
    if (e.type === "keyup") {
      keys.delete(k);
      return;
    }
    if (
      !(walking() || studio) ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.defaultPrevented ||
      (e.target instanceof Element &&
        e.target.closest(
          "input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable], [role=dialog]",
        ))
    )
      return;
    if (
      [
        "w",
        "a",
        "s",
        "d",
        "arrowup",
        "arrowdown",
        "arrowleft",
        "arrowright",
      ].includes(k)
    ) {
      keys.add(k);
      e.preventDefault();
    }
  }
  const controller = new AbortController();
  const options = { signal: controller.signal };
  canvas.addEventListener("pointerdown", down, options);
  canvas.addEventListener("pointermove", move, options);
  canvas.addEventListener(
    "wheel",
    () => {
      pivot = undefined;
    },
    options,
  );
  canvas.addEventListener("lostpointercapture", up, options);
  window.addEventListener("pointerup", up, options);
  window.addEventListener("keydown", key, options);
  window.addEventListener("keyup", key, options);
  window.addEventListener("blur", reset, options);
  scene.onDisposeObservable.addOnce(() => controller.abort());
  scene.onBeforeRenderObservable.add(() => {
    if (!keys.size) return;
    const pressed = (a: string, b: string) =>
      Number(keys.has(a) || keys.has(b));
    const f = pressed("w", "arrowup") - pressed("s", "arrowdown");
    const r = pressed("d", "arrowright") - pressed("a", "arrowleft");
    if (!walking()) {
      // Slide the point the camera circles across the floor, relative to the
      // way the camera faces. In the top-down view W is up the screen.
      if (!studio || (!f && !r)) return;
      const speed =
        (settings.speed / 100) *
        Math.max(PAN_MIN_SPEED, orbit.radius * PAN_RADII_PER_SECOND);
      const pan =
        (speed * Math.min(0.1, scene.getEngine().getDeltaTime() / 1000)) /
        Math.max(1, Math.hypot(f, r));
      const fx = -Math.cos(orbit.alpha),
        fz = -Math.sin(orbit.alpha);
      pivot = undefined;
      orbit.target.x += (fx * f + fz * r) * pan;
      orbit.target.z += (fz * f - fx * r) * pan;
      return;
    }
    const step =
      (((1.8 * settings.speed) / 100) *
        Math.min(0.1, scene.getEngine().getDeltaTime() / 1000)) /
      Math.max(1, Math.hypot(f, r));
    const s = Math.sin(walk.rotation.y),
      c = Math.cos(walk.rotation.y);
    walk.position.x += (s * f + c * r) * step;
    walk.position.z += (c * f - s * r) * step;
  });
  orbit.onAfterCheckInputsObservable.add(() => {
    if (lockedAngles) {
      [orbit.alpha, orbit.beta] = lockedAngles;
      orbit.inertialAlphaOffset = orbit.inertialBetaOffset = 0;
    } else if (pivot) {
      const offset = Vector3.TransformNormal(
        pivot.local,
        Matrix.Invert(orbit.getViewMatrix(true)),
      );
      orbit.target.copyFrom(pivot.point.subtract(offset));
      if (
        !orbit.inertialAlphaOffset &&
        !orbit.inertialBetaOffset &&
        pivot.id === -1
      ) {
        pivot = undefined;
      }
    }
  });
  return {
    configure(next: CameraSettings) {
      settings = next;
      orbit.zoomToMouseLocation = next.zoomMouse;
      orbit.panningSensibility = 100000 / next.speed;
      orbit.fov = walk.fov = (next.fov * Math.PI) / 180;
      walk.position.y = base + next.height / 1000;
      lockedAngles = next.locked ? [orbit.alpha, orbit.beta] : undefined;
      if (next.locked || !next.rotateMouse) pivot = undefined;
      if (next.locked) look = undefined;
    },
    enter(model: SceneModel, roomId?: string) {
      reset();
      orbit.detachControl();
      const p = entry(model, roomId);
      base = p.y / 1000;
      walk.position.set(p.x / 1000, base + settings.height / 1000, p.z / 1000);
      walk.rotation.set(0.14, "score" in p ? 0.99 : 0, 0);
      walk.maxZ = Math.max(100, orbit.maxZ);
      scene.activeCamera = walk;
    },
    exit() {
      reset();
      if (walking()) {
        scene.activeCamera = orbit;
        orbit.attachControl(canvas, false);
      }
      if (settings.locked) lockedAngles = [orbit.alpha, orbit.beta];
    },
    /** Stops the camera while something in the scene is being dragged. */
    hold(next: boolean) {
      held = next;
      look = pivot = undefined;
      if (walking()) return;
      if (next) orbit.detachControl();
      else orbit.attachControl(canvas, false);
    },
    clearPivot() {
      pivot = undefined;
    },
    /** Camera position and heading in plan millimetres (see ViewPose). */
    pose(): ViewPose {
      if (walking())
        return {
          mode: "walk",
          x: walk.position.x * 1000,
          y: walk.position.z * 1000,
          heading: Math.PI / 2 - walk.rotation.y,
          fov: walk.fov,
        };
      return {
        mode: "orbit",
        x: orbit.target.x * 1000,
        y: orbit.target.z * 1000,
        heading: Math.atan2(-Math.sin(orbit.alpha), -Math.cos(orbit.alpha)),
        fov: orbit.fov,
      };
    },
    /** Moves the walker, or the point an orbiting camera looks at. */
    place({ x, y, heading }: ViewPlacement) {
      pivot = undefined;
      if (walking()) {
        if (x !== undefined) walk.position.x = x / 1000;
        if (y !== undefined) walk.position.z = y / 1000;
        if (heading !== undefined) walk.rotation.y = Math.PI / 2 - heading;
        return;
      }
      if (x !== undefined) orbit.target.x = x / 1000;
      if (y !== undefined) orbit.target.z = y / 1000;
      if (heading !== undefined && !settings.locked) {
        orbit.alpha = Math.atan2(-Math.sin(heading), -Math.cos(heading));
        orbit.inertialAlphaOffset = 0;
      }
    },
  };
}
