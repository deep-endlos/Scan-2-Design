import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Ray } from "@babylonjs/core/Culling/ray.js";
import { StrictMode, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type {
  CadEditableDraft,
  FloorplanDocument,
  ScenePick,
  SceneSelection,
} from "@scan-design/shared/contracts";
import { floorplanFixtures } from "@scan-design/shared/fixtures";
import { buildCadSceneModel, buildSceneModel } from "@scan-design/shared/scene";
import { applySceneModel, Viewer3D } from "../index.js";

const container = document.getElementById("root")!;
const root = createRoot(container);
const reports: ScenePick[] = [];
let ready = 0;
let resizeObservers = 0;
let canvasLeaves = 0;
let resizeListeners = 0;
const listeners = EventTarget.prototype;
const originalAdd = listeners.addEventListener;
const originalRemove = listeners.removeEventListener;
const resizeCallbacks = new Set<unknown>();
const leaveCallbacks = new Set<unknown>();
listeners.addEventListener = function (type, callback, options) {
  if (type === "pointerleave" && this instanceof HTMLCanvasElement)
    leaveCallbacks.add(callback);
  if (type === "resize" && this === window) resizeCallbacks.add(callback);
  canvasLeaves = leaveCallbacks.size;
  resizeListeners = resizeCallbacks.size;
  originalAdd.call(this, type, callback, options);
};
listeners.removeEventListener = function (type, callback, options) {
  if (type === "pointerleave" && this instanceof HTMLCanvasElement)
    leaveCallbacks.delete(callback);
  if (type === "resize" && this === window) resizeCallbacks.delete(callback);
  canvasLeaves = leaveCallbacks.size;
  resizeListeners = resizeCallbacks.size;
  originalRemove.call(this, type, callback, options);
};

const NativeResizeObserver = window.ResizeObserver;
window.ResizeObserver = class extends NativeResizeObserver {
  private observing = false;
  override observe(target: Element) {
    if (!this.observing) resizeObservers += 1;
    this.observing = true;
    super.observe(target);
  }
  override disconnect() {
    if (this.observing) resizeObservers -= 1;
    this.observing = false;
    super.disconnect();
  }
};

const singleWall: FloorplanDocument = {
  schemaVersion: 1,
  units: "mm",
  levels: [
    {
      id: "level_pick",
      name: "Pick test",
      index: 0,
      elevationMm: 0,
      ceilingHeightMm: 2700,
      nodes: [
        { id: "start", x: 0, y: 0 },
        { id: "end", x: 6000, y: 0 },
      ],
      walls: [
        {
          id: "wall_pick",
          startNodeId: "start",
          endNodeId: "end",
          thicknessMm: 150,
          source: { kind: "draw" },
          loadBearing: null,
        },
      ],
      openings: [
        {
          id: "window",
          kind: "window",
          wallId: "wall_pick",
          offsetMm: 800,
          widthMm: 1100,
          heightMm: 1100,
          sillHeightMm: 900,
        },
      ],
      rooms: [],
      structural: [],
    },
  ],
};

const sixtyWalls: FloorplanDocument = {
  ...singleWall,
  levels: [
    {
      ...singleWall.levels[0]!,
      openings: Array.from({ length: 15 }, (_, i) => ({
        id: `opening_${i}`,
        wallId: `wall_a${i}`,
        kind: "window" as const,
        offsetMm: 900,
        widthMm: 1100,
        heightMm: 900,
        sillHeightMm: 900 + (i % 3) * 100,
      })),
      nodes: Array.from({ length: 15 }, (_, i) => {
        const x = (i % 5) * 3600;
        const y = Math.floor(i / 5) * 3600;
        return [
          { id: `a${i}`, x, y },
          { id: `b${i}`, x: x + 3400, y },
          { id: `c${i}`, x: x + 3400, y: y + 3400 },
          { id: `d${i}`, x, y: y + 3400 },
        ];
      }).flat(),
      walls: Array.from({ length: 15 }, (_, i) =>
        [
          ["a", "b"],
          ["b", "c"],
          ["c", "d"],
          ["d", "a"],
        ].map(([a, b]) => ({
          ...singleWall.levels[0]!.walls[0]!,
          id: `wall_${a}${i}`,
          startNodeId: `${a}${i}`,
          endNodeId: `${b}${i}`,
        })),
      ).flat(),
    },
  ],
};

type Name = keyof typeof floorplanFixtures | "picking" | "sixty";
const fixture = (name: Name) =>
  name === "picking"
    ? singleWall
    : name === "sixty"
      ? sixtyWalls
      : floorplanFixtures[name];
const active = () => EngineStore.Instances.at(-1)!.scenes[0]!;
const camera = () => active().activeCamera as ArcRotateCamera;
let model = buildSceneModel(singleWall);

function mount(name: Name | "cad-polygon", selection?: SceneSelection) {
  model =
    name === "cad-polygon"
      ? buildCadSceneModel(polygonDraft)
      : buildSceneModel(fixture(name));
  flushSync(() =>
    root.render(
      <StrictMode>
        <Viewer3D
          scene={model}
          selection={selection ?? null}
          onReady={() => {
            ready += 1;
          }}
          onPick={(pick) => reports.push(pick)}
        />
      </StrictMode>,
    ),
  );
}

const polygonDraft: CadEditableDraft = {
  schemaVersion: 1,
  units: "mm",
  frame: "absolute_wcs_mm",
  level: {
    ...singleWall.levels[0]!,
    index: 0,
    elevationMm: 0,
    openings: [],
    rooms: [],
    structural: [
      {
        id: "beam_polygon",
        kind: "beam",
        detectedBy: "heuristic",
        status: "confirmed",
        vertical: {
          status: "user_confirmed",
          confirmationId: "test_confirmation",
          datum: "level_floor",
          bottomMm: 2000,
          topMm: 2300,
          sourceRefs: [],
        },
        geometry: {
          shape: "polygon",
          outline: [
            { x: 500, y: 1000 },
            { x: 3500, y: 1000 },
            { x: 4000, y: 3000 },
            { x: 500, y: 3000 },
          ],
          holes: [
            [
              { x: 1500, y: 1500 },
              { x: 2000, y: 1500 },
              { x: 2000, y: 2000 },
              { x: 1500, y: 2000 },
            ],
          ],
        },
      },
    ],
  },
};

// One corner closes only when the full-height column has been confirmed.
const columnDraft: CadEditableDraft = {
  ...polygonDraft,
  level: {
    ...polygonDraft.level,
    ceilingHeightMm: null,
    nodes: [[200,0],[4000,0],[4000,3000],[0,3000],[0,200]].map(([x,y],i)=>({id:"node_"+i,x:x!,y:y!})),
    walls: Array.from({length:4},(_,i)=>({
      ...singleWall.levels[0]!.walls[0]!, id:"wall_"+i,startNodeId:"node_"+i,endNodeId:"node_"+(i+1),
    })),
    structural:[{
      id:"column_corner",kind:"column",detectedBy:"heuristic",status:"suggested",confidence:0.9,
      geometry:{shape:"rect",center:{x:0,y:0},widthMm:400,depthMm:400,rotationDeg:0},
      vertical:{status:"unknown",reason:"no_elevation_data",sourceRefs:[]},
    }],
  },
};

export const viewerTest = {
  mount,
  async studio(name: Name | "column-review" = "simple-1bhk") {
    const { default: Studio } = await import("../../studio/Studio");
    function TestStudio() {
      const [draft, edit] = useState<FloorplanDocument | CadEditableDraft>(name==="column-review"?columnDraft:fixture(name));
      const save = {
        draft,
        edit,
        phase: "saved",
      } as React.ComponentProps<typeof Studio>["save"];
      return (
        <Studio
          projectId="test" approvedVersion={undefined} designing={false} switchMode={()=>{}}
          name="Camera test"
          save={save}
          review={null}
          modelReview={false}
          focus={null}
          issue={undefined}
          layer={null}
          underlayUrl={undefined}
          source={null}
          camera={undefined}
          sync={() => {}}
          lines={[]}
        />
      );
    }
    flushSync(() =>
      root.render(
        <StrictMode>
          <TestStudio />
        </StrictMode>,
      ),
    );
  },
  wallHit(fromNorth: boolean) {
    const dir = fromNorth ? -1 : 1;
    const ray = new Ray(new Vector3(3, 1.15, -dir * 2), new Vector3(0, 0, dir));
    const hit = active().pickWithRay(ray);
    return { kind: hit?.pickedMesh?.metadata.kind, z: hit?.pickedPoint?.z };
  },
  state() {
    const c = active().activeCamera!;
    const walls = active().meshes.filter(
      (m) => m.metadata?.kind === "wall" && m.isEnabled(),
    );
    return {
      type: c.getClassName(),
      x: c.position.x,
      y: c.position.y,
      z: c.position.z,
      fov: c.fov,
      alpha: camera().alpha,
      yaw: (c as { rotation?: { y: number } }).rotation?.y,
      tx: camera().target?.x,
      tz: camera().target?.z,
      walls: walls.length,
      edge: walls.find((m) => m.edgesRenderer)?.edgesColor.r,
    };
  },
  unmount: () => flushSync(() => root.render(null)),
  stats: () => ({
    ready,
    engines: EngineStore.Instances.length,
    resizeObservers,
    canvasLeaves,
    resizeListeners,
  }),
  useResizeFallback: () =>
    Object.defineProperty(window, "ResizeObserver", {
      configurable: true,
      value: undefined,
    }),
  report: () => reports.at(-1),
  pickCadFootprint(x: number, z: number) {
    const ray = new Ray(new Vector3(x, 5, z), Vector3.Down());
    const hit = active().pickWithRay(
      ray,
      (mesh) => mesh.metadata?.id === "beam_polygon",
    );
    return hit?.hit
      ? { metadata: hit.pickedMesh?.metadata, y: hit.pickedPoint?.y }
      : null;
  },
  arcNormals() {
    const doc = structuredClone(singleWall);
    const level = doc.levels[0]!;
    level.openings = [];
    level.nodes = Array.from({ length: 7 }, (_, i) => ({
      id: "node_" + i,
      x: 3000 * Math.cos((i * Math.PI) / 6),
      y: 3000 * Math.sin((i * Math.PI) / 6),
    }));
    level.walls = level.nodes.slice(1).map((node, i) => ({
      ...level.walls[0]!,
      id: "wall_" + i,
      startNodeId: level.nodes[i]!.id,
      endNodeId: node.id,
    }));
    const meshes = applySceneModel(active(), buildSceneModel(doc));
    return ["A", "B"].map((side) => {
      const mesh = meshes.get("wall:wall_0:" + side)!;
      const points = mesh.getVerticesData("position")!;
      const normals = mesh.getVerticesData("normal")!;
      let minimum = 1;
      for (let i = 0; i < points.length; i += 3) {
        const x = points[i]!, z = points[i + 2]!;
        const dot = (x * normals[i]! + z * normals[i + 2]!) / Math.hypot(x, z);
        minimum = Math.min(minimum, side === "A" ? -dot : dot);
      }
      return { minimum, vertices: points.length / 3 };
    });
  },
  pickCount: () => reports.length,
  lookAtBothSides(fromNorth: boolean, glass = false) {
    const view = camera();
    view.target.set(glass ? 1.35 : 3, glass ? 1.45 : 1.25, 0);
    view.alpha = ((fromNorth ? 1 : -1) * Math.PI) / 2;
    view.beta = Math.PI / 2;
    view.radius = 5;
    active().render();
  },
  glassMaterial() {
    const material = active().getMaterialByName("scan-design:glass")!;
    return {
      alpha: material.alpha,
      blends: material.needAlphaBlending(),
      doubleSided: !material.backFaceCulling,
    };
  },
  checkDiff() {
    const scene = active();
    const before = scene.getMeshById("wall:wall_pick:A")!;
    const updated = structuredClone(model);
    updated.meshes = updated.meshes.filter(
      ({ meshId }) => meshId !== "wall:wall_pick:B",
    );
    const removed = scene.getMeshById("wall:wall_pick:B")!;
    const previousPart = scene.getMeshById("wall:wall_pick:top")!;
    const changedPart = updated.meshes.find(
      ({ meshId }) => meshId === previousPart.id,
    )!;
    if (changedPart.geometry === "surface") changedPart.outer[0]!.x += 10;
    const replacementMaterial = scene.getMaterialByName("scan-design:window")!;
    const material = applySceneModel(scene, model, {
      wall: replacementMaterial,
    }).get(before.id)?.material;
    const result = applySceneModel(scene, updated);
    const retained = result.get(before.id) === before;
    const changed =
      previousPart.isDisposed() && result.get(previousPart.id) !== previousPart;
    const added = applySceneModel(scene, model).get(removed.id);
    return {
      retained,
      disposed: removed.isDisposed(),
      added: !!added && added !== removed,
      changed,
      override: material === replacementMaterial,
    };
  },
  project(x: number, z: number) {
    const scene = active();
    scene.render();
    const engine = scene.getEngine();
    const screen = Vector3.Project(
      new Vector3(x, 0, z),
      Matrix.Identity(),
      scene.getTransformMatrix(),
      camera().viewport.toGlobal(
        engine.getRenderWidth(),
        engine.getRenderHeight(),
      ),
    );
    return { x: screen.x, y: screen.y };
  },
  /** Mean displayed RGB of each plain wall face and ceiling around the walk camera. */
  async surfaceColours() {
    const scene = active();
    await scene.whenReadyAsync();
    const engine = scene.getEngine();
    const eye = scene.activeCamera as unknown as { rotation: Vector3 };
    const width = engine.getRenderWidth();
    const height = engine.getRenderHeight();
    const sums = new Map<string, number[]>();
    for (let turn = 0; turn < 8; turn++) {
      eye.rotation.set(-0.35, (turn * Math.PI) / 4, 0);
      scene.render();
      const pixels = (await engine.readPixels(0, 0, width, height)) as Uint8Array;
      for (let i = 1; i < 12; i++)
        for (let j = 1; j < 9; j++) {
          const x = Math.round((width * i) / 12);
          const y = Math.round((height * j) / 9);
          const hit = scene.pick(
            x * engine.getHardwareScalingLevel(),
            y * engine.getHardwareScalingLevel(),
          );
          const mesh = hit?.pickedMesh;
          const role = mesh?.material?.name.split(":")[1];
          if (role !== "wall" && role !== "ceiling") continue;
          const n = hit!.getNormal(true)!;
          const key =
            role === "ceiling"
              ? role
              : `wall ${Math.round(n.x)},${Math.round(n.y)},${Math.round(n.z)}`;
          const sum = sums.get(key) ?? [0, 0, 0, 0];
          const at = 4 * ((height - 1 - y) * width + x);
          for (let c = 0; c < 3; c++) sum[c]! += pixels[at + c]!;
          sum[3]!++;
          sums.set(key, sum);
        }
    }
    return Object.fromEntries(
      [...sums].map(([key, [r, g, b, n]]) => [
        key,
        [r! / n!, g! / n!, b! / n!],
      ]),
    );
  },
  visibleCeilings: () =>
    active().meshes.filter(
      (mesh) => mesh.isEnabled() && mesh.metadata?.kind === "ceiling",
    ).length,
  outlinedSides: () =>
    active()
      .meshes.filter((mesh) => mesh.edgesRenderer)
      .map((mesh) => mesh.metadata?.side),
  orbitAngle: () => camera().alpha,
  fitDistance: () => camera().radius,
  zoomIn: () => {
    camera().radius /= 2;
  },
  drawingWidth: () => active().getEngine().getRenderWidth(),
  sampleFrames: () =>
    new Promise<number[]>((resolve) => {
      const frames: number[] = [];
      let last = performance.now();
      const observer = active().onAfterRenderObservable.add(() => {
        const now = performance.now();
        frames.push(now - last);
        last = now;
        camera().alpha += 0.01;
        if (frames.length !== 60) return;
        active().onAfterRenderObservable.remove(observer);
        resolve(frames.slice(5));
      });
    }),
};

declare global {
  interface Window {
    viewerTest: typeof viewerTest;
  }
}
window.viewerTest = viewerTest;
