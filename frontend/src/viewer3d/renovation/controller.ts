import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { SceneModel } from "@scan-design/shared/contracts";
import type { Point } from "@scan-design/shared";
import { wallContinuations } from "@scan-design/shared/scene";
import { loadWorker, type Worker } from "./assets";
import {
  BUCKET,
  OPERATIONS,
  TIMING,
  WORKER,
  cellSize,
  operationFor,
  type OperationConfig,
  type Renovation,
} from "./config";
import { placeWorker, targets, type Placement } from "./placement";
import {
  forget,
  makeReveal,
  remember,
  type Before,
  type Reveal,
} from "./reveal";

export type RenovationState =
  "idle" | "preparing" | "spawning" | "working" | "completing" | "cleanup";
/** Metres from the worker to the wall, or to where it works on the floor. */
const REACH = 0.44;
const smooth = (x: number) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

/**
 * Plays one decorative effect at a time over a finish that is already applied
 * and saved elsewhere. Dropping the effect at any moment leaves the right design.
 */
export function makeRenovator(
  scene: Scene,
  onState: (state: RenovationState) => void,
) {
  let state: RenovationState = "idle";
  let clock = 0;
  let worker: Worker | undefined;
  let loading: Promise<void> | undefined;
  let disposed = false;
  let job:
    | {
        config: OperationConfig;
        place: Placement;
        reveal: Reveal;
        before: Before;
      }
    | undefined;

  function go(next: RenovationState) {
    state = next;
    clock = 0;
    onState(next);
  }
  function cancel() {
    if (!job) return;
    const { reveal, before } = job;
    job = undefined;
    scene.onBeforeRenderObservable.removeCallback(tick);
    reveal.dispose();
    forget(before);
    worker?.root.setEnabled(false);
    go("idle");
  }
  /** Turns the finished worker towards the viewer, by the shorter way round. */
  function face(w: Worker, amount: number) {
    const { facing, at } = job!.place;
    const from = Math.atan2(facing[0], facing[1]);
    const eye = scene.activeCamera?.globalPosition;
    if (!eye) return;
    const by = Math.atan2(eye.x - at[0], eye.z - at[1]) - from;
    w.person.rotation.y =
      from + Math.atan2(Math.sin(by), Math.cos(by)) * amount;
  }
  function show(w: Worker) {
    const { place, config } = job!;
    w.person.position.set(place.at[0], place.floor, place.at[1]);
    w.person.rotation.y = Math.atan2(place.facing[0], place.facing[1]);
    for (const [name, { holder }] of Object.entries(w.tools))
      holder.setEnabled(name === config.tool);
    w.pail.setEnabled(!!config.bucket && !!place.bucket);
    if (place.bucket)
      w.pail.position.set(place.bucket[0], place.floor, place.bucket[1]);
    w.root.setEnabled(true);
  }
  function step(dt: number) {
    const w = worker;
    if (!job || !w) return;
    const { config, reveal } = job;
    clock += dt;
    if (state === "preparing") {
      reveal.set(0);
      if (reveal.ready()) {
        show(w);
        go("spawning");
      } else if (clock > TIMING.prepare) return cancel();
      else return;
    }
    const limit = {
      spawning: TIMING.spawn,
      working: TIMING.work,
      completing: TIMING.complete,
      cleanup: TIMING.cleanup,
    }[state as "spawning"];
    if (clock >= limit) {
      if (state === "spawning") go("working");
      else if (state === "working") {
        // From here on the surface is the normal shared finish.
        reveal.dispose();
        w.tools[config.tool].holder.setEnabled(false);
        go("completing");
      } else if (state === "completing") go("cleanup");
      else return cancel();
    }
    // Grow from the floor and shrink back; cheaper and cleaner than fading.
    const size =
      state === "spawning"
        ? smooth(clock / TIMING.spawn)
        : state === "cleanup"
          ? 1 - smooth(clock / TIMING.cleanup)
          : 1;
    const scale = (Math.max(0.01, size) * WORKER.height) / WORKER.sourceHeight;
    w.person.scaling.setAll(scale);
    w.pail.scaling.setAll(scale * BUCKET.scale);
    if (job.place.bucket)
      w.pail.position.y = job.place.floor + BUCKET.bottom * w.pail.scaling.y;
    // A gentle start lets the first stroke line up with the tool.
    if (state === "spawning") reveal.set(0);
    if (state === "working")
      reveal.set(Math.max(0, clock / TIMING.work - 0.04) ** 1.35 * 1.07);
    const done = state === "completing" || state === "cleanup";
    if (done) face(w, state === "cleanup" ? 1 : smooth(clock / 0.35));
    w.rig.apply(
      config.motion,
      w.tools[config.tool].hold,
      state === "cleanup" ? TIMING.complete : done || state === "working" ? clock : 0,
      state === "completing" ? smooth(clock / 0.3) : 1,
      (REACH * WORKER.sourceHeight) / WORKER.height,
      done,
    );
  }
  function tick() {
    try {
      // Long frames slow the effect down instead of skipping it.
      step(Math.min(0.1, scene.getEngine().getDeltaTime() / 1000));
    } catch (error) {
      console.warn("Renovation animation stopped", error);
      cancel();
    }
  }

  return {
    /** Fetches the worker in the background. A failure only means no animation. */
    prefetch() {
      loading ??= loadWorker(scene).then(
        (w) => {
          if (disposed) w.dispose();
          else worker = w;
        },
        (error) => {
          if (disposed) return;
          console.warn("Renovation animation is unavailable", error);
        },
      );
    },
    cancel,
    /** Call before the new finish is applied. */
    capture(
      work: Renovation,
      model: SceneModel,
      meshes: ReadonlyMap<string, Mesh>,
    ) {
      if (!worker) return;
      const continuations = wallContinuations(model);
      return remember(
        model.meshes.flatMap((m) => {
          // Junction pieces that continue the wall change along with it.
          const next = continuations.get(m.meshId) ?? [];
          const mesh =
            targets(m, work) ||
            next.some((metadata) => targets({ ...m, metadata }, work))
              ? meshes.get(m.meshId)
              : undefined;
          return mesh ? [mesh] : [];
        }),
        scene,
      );
    },
    /** Call after the new finish is applied, with the result of capture. */
    run(
      work: Renovation,
      model: SceneModel,
      before: Before,
      furniture: Point[][] = [],
    ) {
      cancel();
      try {
        const config =
          OPERATIONS[
            operationFor(work.asset, "roomId" in work.target ? "floor" : "wall")
          ];
        const camera = scene.activeCamera;
        const at = camera?.globalPosition;
        const look = camera?.getForwardRay(1).direction;
        const eye =
          at && look
            ? { x: at.x, y: at.y, z: at.z, dx: look.x, dz: look.z }
            : undefined;
        const place = placeWorker(model, work, REACH, eye, furniture);
        const reveal =
          place &&
          makeReveal(
            scene,
            before,
            config,
            {
              x: place.at[0] + place.facing[0] * REACH,
              y: place.floor,
              z: place.at[1] + place.facing[1] * REACH,
            },
            place.facing,
            cellSize(work.asset),
          );
        if (!reveal) return forget(before);
        job = { config, place, reveal, before };
        go("preparing");
        reveal.set(0);
        scene.onBeforeRenderObservable.add(tick);
      } catch (error) {
        console.warn("Renovation animation skipped", error);
        cancel();
        forget(before);
      }
    },
    dispose() {
      cancel();
      disposed = true;
      worker?.dispose();
      worker = undefined;
    },
  };
}
