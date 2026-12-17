import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { ScenePick } from "@scan-design/shared/contracts";
import type { DisplaySettings } from "./display";

export function measurement(scene: Scene, svg: SVGSVGElement) {
  const line = svg.querySelector("line")!;
  const label = svg.querySelector("text")!;
  let picks: ScenePick[] = [];
  let mode: DisplaySettings["distance"] = "off";
  let endpoints: Vector3[] = [];
  function update(meshes: ReadonlyMap<string, Mesh>, next: typeof mode) {
    if (next === "off") picks = [];
    mode = next;
    endpoints = [];
    svg.style.display = "none";
    if (picks.length !== 2) return;
    const bounds = picks.map((p) => {
      const min = new Vector3(Infinity, Infinity, Infinity),
        max = min.negate();
      for (const mesh of meshes.values()) {
        const meta = mesh.metadata as ScenePick;
        if (
          !mesh.isEnabled() ||
          meta.id !== p.id ||
          meta.kind !== p.kind ||
          meta.levelId !== p.levelId
        )
          continue;
        const box = mesh.getBoundingInfo().boundingBox;
        min.minimizeInPlace(box.minimumWorld);
        max.maximizeInPlace(box.maximumWorld);
      }
      return { min, max };
    });
    if (bounds.some((b) => !Number.isFinite(b.min.x))) {
      picks = [];
      return;
    }
    const a = bounds[0]!,
      b = bounds[1]!;
    const mid = (box: typeof a) => box.min.add(box.max).scale(0.5);
    const start = mid(a),
      end = mid(b);
    // Nearest points of the two world-aligned bounding boxes.
    if (mode === "margin")
      for (const axis of ["x", "y", "z"] as const) {
        if (a.max[axis] < b.min[axis]) {
          start[axis] = a.max[axis];
          end[axis] = b.min[axis];
        } else if (b.max[axis] < a.min[axis]) {
          start[axis] = a.min[axis];
          end[axis] = b.max[axis];
        } else
          start[axis] = end[axis] =
            (Math.max(a.min[axis], b.min[axis]) +
              Math.min(a.max[axis], b.max[axis])) /
            2;
      }
    endpoints = [start, end];
    label.textContent = Math.round(Vector3.Distance(start, end) * 1000) + " mm";
  }
  scene.onAfterRenderObservable.add(() => {
    if (!endpoints.length) return;
    const viewport = scene.activeCamera!.viewport.toGlobal(
      svg.clientWidth || svg.parentElement!.clientWidth,
      svg.clientHeight || svg.parentElement!.clientHeight,
    );
    const [a, b] = endpoints.map((p) =>
      Vector3.Project(
        p,
        Matrix.IdentityReadOnly,
        scene.getTransformMatrix(),
        viewport,
      ),
    );
    if (!a || !b || a.z < 0 || a.z > 1 || b.z < 0 || b.z > 1) {
      svg.style.display = "none";
      return;
    }
    svg.style.display = "block";
    line.setAttribute("x1", String(a.x));
    line.setAttribute("y1", String(a.y));
    line.setAttribute("x2", String(b.x));
    line.setAttribute("y2", String(b.y));
    label.setAttribute("x", String((a.x + b.x) / 2));
    label.setAttribute("y", String((a.y + b.y) / 2 - 6));
  });
  return {
    update,
    pick(pick: ScenePick, meshes: ReadonlyMap<string, Mesh>) {
      if (mode === "off") return;
      picks = picks.length === 1 ? [picks[0]!, pick] : [pick];
      update(meshes, mode);
    },
  };
}
