import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { CreateCylinder } from "@babylonjs/core/Meshes/Builders/cylinderBuilder.js";
import { CreateLineSystem } from "@babylonjs/core/Meshes/Builders/linesBuilder.js";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { CatalogueAsset, PlacedItem } from "@scan-design/shared";
import { itemSize, type Grip, type Guide } from "@scan-design/shared/geometry";

export type Handle =
  | { kind: "move"; along: "u" | "v" | "up" }
  | { kind: "turn" }
  | ({ kind: "size" } & Grip);

const DEG = Math.PI / 180;
/** Direction of the turning handle from the item's centre, front left. */
const HANDLE_DEG = -135;
/** Drawn after the model, so walls and furniture never cover the handles. */
const ON_TOP = 1;
const RED = new Color3(0.93, 0.36, 0.23),
  GREEN = new Color3(0.13, 0.68, 0.45),
  BLUE = new Color3(0.08, 0.4, 0.98);

/** A flat ring segment on the floor. Angles are plan degrees. */
function band(
  name: string,
  scene: Scene,
  inner: number,
  outer: number,
  from: number,
  to: number,
  arrows = false,
) {
  const positions: number[] = [],
    indices: number[] = [];
  const point = (r: number, deg: number) => {
    positions.push(r * Math.cos(deg * DEG), 0, r * Math.sin(deg * DEG));
    return positions.length / 3 - 1;
  };
  const steps = Math.max(2, Math.ceil(Math.abs(to - from) / 4));
  let last: [number, number] | undefined;
  for (let i = 0; i <= steps; i++) {
    const deg = from + ((to - from) * i) / steps;
    const next: [number, number] = [point(inner, deg), point(outer, deg)];
    if (last)
      indices.push(last[0], last[1], next[1], last[0], next[1], next[0]);
    last = next;
  }
  if (arrows) {
    const middle = (inner + outer) / 2,
      wide = (outer - inner) * 1.1,
      tip = ((outer - inner) * 2) / middle / DEG;
    for (const [at, sign] of [
      [from, -1],
      [to, 1],
    ] as const)
      indices.push(
        point(middle - wide, at),
        point(middle + wide, at),
        point(middle, at + sign * tip),
      );
  }
  const mesh = new Mesh(name, scene);
  const data = new VertexData();
  data.positions = positions;
  data.indices = indices;
  data.applyToMesh(mesh);
  return mesh;
}

/** Handles around the selected item: move, raise, turn and resize. */
export function gizmo(scene: Scene, canvas: HTMLCanvasElement) {
  const root = new TransformNode("gizmo", scene);
  /** Keeps still while the item turns, so its marks show how far. */
  const dial = new TransformNode("gizmo-dial", scene);
  const handles = new Map<AbstractMesh, Handle>();
  /** Handles that keep their size on screen. */
  const scaled: TransformNode[] = [];
  const paints = new Map<string, StandardMaterial>();
  let shape = "";
  let hovered: Handle | undefined;
  let guides: LinesMesh | undefined;
  let turning = false;
  const label = canvas.ownerDocument.createElement("div");
  label.className = "sd-gizmo-label";
  label.hidden = true;
  canvas.parentElement?.append(label);

  function paint(colour: Color3, alpha = 1) {
    const key = colour.toHexString() + alpha;
    let material = paints.get(key);
    if (!material) {
      material = new StandardMaterial("gizmo:" + key, scene);
      material.emissiveColor = colour;
      material.disableLighting = true;
      material.backFaceCulling = false;
      material.alpha = alpha;
      paints.set(key, material);
    }
    return material;
  }
  function dress(
    mesh: Mesh,
    parent: TransformNode,
    colour: Color3,
    handle?: Handle,
    alpha = 1,
  ) {
    mesh.parent = parent;
    mesh.material = paint(colour, alpha);
    mesh.renderingGroupId = ON_TOP;
    // Only `pick` looks at these. Hovering, walking and measuring do not.
    mesh.isPickable = false;
    if (handle) handles.set(mesh, handle);
    return mesh;
  }
  function anchor(x: number, y: number, z: number) {
    const node = new TransformNode("gizmo-anchor", scene);
    node.parent = root;
    node.position.set(x, y, z);
    scaled.push(node);
    return node;
  }
  /** An arrow of about 60 pixels. The wide invisible sleeve is easy to grab. */
  function arrow(
    at: [number, number, number],
    turn: Vector3,
    colour: Color3,
    handle: Handle,
  ) {
    const node = anchor(...at);
    node.rotation = turn;
    const part = (top: number, bottom: number, height: number, y: number) => {
      const mesh = CreateCylinder(
        "gizmo-arrow",
        { diameterTop: top, diameterBottom: bottom, height, tessellation: 16 },
        scene,
      );
      mesh.position.y = y;
      return mesh;
    };
    dress(part(0.1, 0.1, 0.6, 0.45), node, colour, handle);
    dress(part(0, 0.32, 0.4, 0.95), node, colour, handle);
    dress(part(0.42, 0.42, 1.1, 0.65), node, colour, handle, 0.001);
  }
  function clear() {
    for (const node of root.getChildren()) node.dispose();
    for (const node of dial.getChildren()) node.dispose();
    handles.clear();
    scaled.length = 0;
    shape = "";
  }
  /** Ring width of about ten pixels, in steps so it is seldom rebuilt. */
  const ringWidth = (at: Vector3) =>
    Math.min(
      0.4,
      1.25 ** Math.round(Math.log(10 * metresPerPixel(at)) / Math.log(1.25)),
    );
  function build(item: PlacedItem, asset: CatalogueAsset) {
    const { widthMm, depthMm, heightMm } = itemSize(item, asset);
    const width = ringWidth(root.position);
    const key = [asset.assetId, widthMm, depthMm, heightMm, width].join();
    if (key === shape) return;
    clear();
    shape = key;
    const w = widthMm / 2000,
      d = depthMm / 2000,
      h = heightMm / 1000;
    const wall = asset.mount === "wall";
    const low = wall ? h / 2 : 0.03;
    const quarter = Math.PI / 2;
    arrow([w, low, 0], new Vector3(0, 0, -quarter), RED, {
      kind: "move",
      along: "u",
    });
    if (wall)
      arrow([0, h, 0], Vector3.Zero(), BLUE, { kind: "move", along: "up" });
    else {
      arrow([0, low, -d], new Vector3(-quarter, 0, 0), GREEN, {
        kind: "move",
        along: "v",
      });
      const inner = Math.hypot(w, d) + width / 2,
        outer = inner + width;
      const arc = band(
        "gizmo-turn",
        scene,
        inner,
        outer,
        HANDLE_DEG - 26,
        HANDLE_DEG + 26,
        true,
      );
      arc.position.y = 0.032;
      dress(arc, root, BLUE, { kind: "turn" });
      const wide = band(
        "gizmo-turn",
        scene,
        inner * 0.94,
        outer * 1.08,
        HANDLE_DEG - 38,
        HANDLE_DEG + 38,
      );
      wide.position.y = 0.03;
      dress(wide, root, BLUE, { kind: "turn" }, 0.001);
      dress(
        band("gizmo-ring", scene, inner, outer, 0, 360),
        dial,
        BLUE,
        undefined,
        0.4,
      );
      for (let deg = 0; deg < 360; deg += 45) {
        const half = 0.5;
        const tick = band(
          "gizmo-tick",
          scene,
          inner,
          outer,
          deg - half,
          deg + half,
        );
        tick.position.y = 0.004;
        dress(tick, dial, Color3.White());
      }
      for (const turned of [0, 90]) {
        const line = CreateBox(
          "gizmo-centre",
          { width: 0.16, height: 0.001, depth: 0.008 },
          scene,
        );
        line.rotation.y = turned * DEG;
        dress(line, dial, Color3.White());
      }
    }
    const sides: [Grip["axis"], 1 | -1, [number, number, number]][] = [
      ["widthMm", 1, [w, h / 2, 0]],
      ["widthMm", -1, [-w, h / 2, 0]],
      ["heightMm", 1, [0, h, 0]],
      ["heightMm", -1, [0, 0, 0]],
      ["depthMm", 1, [0, h / 2, d]],
      ["depthMm", -1, [0, h / 2, -d]],
    ];
    for (const [axis, side, at] of sides) {
      // A stand-in for the back of a wall item would sit inside the wall.
      if (!asset.resize?.[axis] || (wall && axis === "depthMm" && side > 0))
        continue;
      const node = anchor(...at);
      const handle: Handle = { kind: "size", axis, side };
      const cube = (size: number) => CreateBox("gizmo-size", { size }, scene);
      dress(cube(0.24), node, BLUE, handle);
      dress(cube(0.16), node, Color3.White(), handle).scaling.setAll(1.05);
      dress(cube(0.42), node, BLUE, handle, 0.001);
    }
  }
  const metresPerPixel = (at: Vector3) => {
    const camera = scene.activeCamera as Camera;
    const distance = Vector3.Distance(camera.globalPosition, at);
    return (
      (2 * distance * Math.tan(camera.fov / 2)) /
      Math.max(1, canvas.clientHeight)
    );
  };
  // The small preview beside the plan has no room for handles.
  const roomy = () => canvas.clientWidth > 480;
  let shown = false;
  let current: [PlacedItem, CatalogueAsset] | undefined;
  scene.onBeforeRenderObservable.add(() => {
    root.setEnabled(shown && roomy());
    if (!root.isEnabled()) return;
    if (current && !turning) build(...current);
    for (const node of scaled)
      node.scaling.setAll(60 * metresPerPixel(node.getAbsolutePosition()));
  });
  root.setEnabled(false);
  dial.setEnabled(false);

  return {
    metresPerPixel,
    show(
      item: PlacedItem | undefined,
      asset: CatalogueAsset | undefined,
      /** Height of the item's lower edge in world metres. */
      height = 0,
    ) {
      const on = !!item && !!asset;
      shown = on;
      root.setEnabled(on && roomy());
      dial.setEnabled(on && turning);
      current = on ? [item, asset] : undefined;
      if (!on) return;
      root.position.set(item.x / 1000, height, item.y / 1000);
      // Rebuilding in mid-turn would drop the dial.
      if (!turning) build(item, asset);
      root.rotation.y = -item.rotationDeg * DEG;
      dial.position.copyFrom(root.position);
      dial.position.y += 0.026;
    },
    pick(x: number, y: number) {
      if (!root.isEnabled()) return undefined;
      const hit = scene.pick(
        x,
        y,
        (mesh) => handles.has(mesh as AbstractMesh) && mesh.isEnabled(),
      );
      return hit?.pickedMesh ? handles.get(hit.pickedMesh) : undefined;
    },
    hover(next: Handle | undefined) {
      if (next === hovered) return;
      hovered = next;
      canvas.style.cursor = !next ? "" : next.kind === "turn" ? "grab" : "move";
    },
    /** Shows the dial and how far the item has turned, or hides both. */
    turned(deg: number | undefined, x = 0, y = 0) {
      turning = deg !== undefined;
      for (const node of scaled) node.setEnabled(!turning);
      dial.setEnabled(turning);
      label.hidden = !turning;
      if (deg === undefined) return;
      const short = ((((Math.round(deg * 10) / 10) % 360) + 540) % 360) - 180;
      label.textContent = Math.round(short * 10) / 10 + "°";
      label.style.left = canvas.offsetLeft + x + "px";
      label.style.top = canvas.offsetTop + y + "px";
    },
    guides(lines: Guide[], height: number) {
      guides?.dispose();
      guides = undefined;
      if (!lines.length) return;
      const at = (p: { x: number; y: number }) =>
        new Vector3(p.x / 1000, height, p.y / 1000);
      guides = CreateLineSystem(
        "gizmo-guides",
        { lines: lines.map(({ a, b }) => [at(a), at(b)]) },
        scene,
      );
      guides.color = BLUE;
      guides.isPickable = false;
      guides.renderingGroupId = ON_TOP;
    },
    /** Position of the pointer along a line, in metres from its start. */
    along(from: Vector3, dir: Vector3) {
      const ray = scene.createPickingRay(
        scene.pointerX,
        scene.pointerY,
        Matrix.Identity(),
        scene.activeCamera,
      );
      const w = from.subtract(ray.origin);
      const b = Vector3.Dot(dir, ray.direction);
      const bottom = 1 - b * b;
      // Looking straight down the line says nothing about where on it.
      if (bottom < 0.002) return undefined;
      return (b * Vector3.Dot(ray.direction, w) - Vector3.Dot(dir, w)) / bottom;
    },
    /** Where the pointer meets a horizontal plane, in plan millimetres. */
    onPlane(height: number) {
      const ray = scene.createPickingRay(
        scene.pointerX,
        scene.pointerY,
        Matrix.Identity(),
        scene.activeCamera,
      );
      const reach = (height - ray.origin.y) / ray.direction.y;
      if (!(reach > 0 && reach < 200)) return undefined;
      const p = ray.origin.add(ray.direction.scale(reach));
      return { x: p.x * 1000, y: p.z * 1000 };
    },
    dispose() {
      label.remove();
      canvas.style.cursor = "";
    },
  };
}
