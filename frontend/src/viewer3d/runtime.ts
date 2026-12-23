import type { CatalogueAsset, PlacedItem, Point } from "@scan-design/shared";
import {
  itemAxes,
  itemSize,
  type Fit,
  type FitOptions,
  type Grip,
} from "@scan-design/shared/geometry";
import { furniture } from "./furniture";
import { gizmo, type Handle } from "./gizmo";
import { navigation } from "./navigation";
import { measurement } from "./measurement";
import type { ViewControl } from "./pose";
import { defaultDisplay, type DisplaySettings } from "./display";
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

export interface FurnitureEvents {
  /** False while the design is saving or not being edited. */
  interactive: boolean;
  /** A catalogue item waiting for its spot. */
  placing: CatalogueAsset | undefined;
  selected: string | undefined;
  onSelect: (id: string) => void;
  /** The legal place nearest to a wanted one. */
  fit: (item: PlacedItem, options?: FitOptions) => Fit | undefined;
  /** An item turned to an angle and nudged clear of the walls. */
  turn: (
    item: PlacedItem,
    deg: number,
    free: boolean,
  ) => PlacedItem | undefined;
  resize: (item: PlacedItem, grip: Grip, toMm: number) => PlacedItem;
  /** Where the waiting catalogue item would land. */
  land: (at: Spot, snapMm: number) => Fit | undefined;
  /** Returns false when the change was not accepted. */
  onChange: (item: PlacedItem) => boolean;
  onPlace: (at: Spot, snapMm: number) => void;
}
/** A point on the plan, with the height when it is on a wall. */
export type Spot = Point & {
  elevationMm?: number;
  /** Someone walking here can only place things in the room around them. */
  within?: Point | undefined;
};

export function makeViewerRuntime(
  canvas: HTMLCanvasElement,
  onPick: (pick: ScenePick) => void,
  overlay: SVGSVGElement,
  studio = false,
  control?: ViewControl,
  itemEvents?: () => FurnitureEvents | undefined,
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

    const nav = navigation(canvas, camera, studio);
    control?.attach((at) => nav.place(at));
    if (control)
      control.capture = () => {
        const active = scene.activeCamera!;
        const p = active.globalPosition;
        const t = p.add(active.getDirection(Vector3.Forward()));
        return {
          position: [p.x, p.y, p.z],
          target: [t.x, t.y, t.z],
          verticalFov: active.fov,
        };
      };
    const measure = measurement(scene, overlay);
    const items = furniture(scene);
    const handles = gizmo(scene, canvas);
    let drag:
      | {
          id: string;
          move: (free: boolean) => PlacedItem | undefined;
          live?: PlacedItem;
        }
      | undefined;
    // A click that began on a handle must not select what lies behind it.
    let onHandle = false;
    const showHandles = (item?: PlacedItem) => {
      const events = itemEvents?.();
      const found =
        events?.interactive && !events.placing
          ? items.find(events.selected)
          : undefined;
      const at = item ?? found?.item;
      handles.show(at, found?.asset, found && at && found.heightOf(at));
    };
    function endDrag(keep: boolean) {
      const done = drag;
      drag = undefined;
      if (!done) return;
      nav.hold(false);
      handles.turned(undefined);
      handles.guides([], 0);
      if (!done.live) return;
      if (!keep || !itemEvents?.()?.onChange(done.live)) items.preview(done.id);
      showHandles(keep ? done.live : undefined);
    }
    /** About ten pixels at this distance, within reason. */
    const snapReach = (at: Vector3) =>
      Math.min(200, Math.max(30, handles.metresPerPixel(at) * 10000));
    const direction = (p: Point) => new Vector3(p.x, 0, p.y);

    function startDrag(id: string, handle: Handle | undefined, at?: Vector3) {
      const events = itemEvents?.();
      const found = items.find(id);
      if (!events || !found) return;
      const { item, asset, floor, heightOf } = found;
      const size = itemSize(item, asset);
      const { u, v } = itemAxes(item.rotationDeg);
      const base = new Vector3(item.x / 1000, heightOf(item), item.y / 1000);
      const show = (fit: Fit | undefined) => {
        if (fit) handles.guides(fit.guides, heightOf(fit.item) + 0.01);
        return fit?.item;
      };
      let move: (free: boolean) => PlacedItem | undefined;
      if (handle?.kind === "turn") {
        const angle = () => {
          const p = handles.onPlane(base.y);
          return p && Math.atan2(p.y - item.y, p.x - item.x) / (Math.PI / 180);
        };
        const from = angle();
        if (from === undefined) return;
        handles.turned(0, scene.pointerX, scene.pointerY);
        move = (free) => {
          const to = angle();
          if (to === undefined) return undefined;
          const next = events.turn(item, item.rotationDeg + to - from, free);
          if (next)
            handles.turned(
              next.rotationDeg - item.rotationDeg,
              scene.pointerX,
              scene.pointerY,
            );
          return next;
        };
      } else if (handle) {
        // Everything else slides along a line.
        const grip = handle.kind === "size" ? handle : undefined;
        const axis = grip
          ? { widthMm: "u", depthMm: "v", heightMm: "up" }[grip.axis]
          : (handle as { along: string }).along;
        const dir =
          axis === "up" ? Vector3.Up() : direction(axis === "u" ? u : v);
        const start = handles.along(base, dir);
        if (start === undefined) return;
        move = (free) => {
          const now = handles.along(base, dir);
          if (now === undefined) return undefined;
          const by = (now - start) * 1000;
          if (grip)
            return events.resize(item, grip, size[grip.axis] + grip.side * by);
          const snapMm = free ? 0 : snapReach(base);
          if (axis === "up")
            return show(
              events.fit(
                {
                  ...item,
                  elevationMm:
                    Math.round((base.y * 1000 - floor + by) / 10) * 10,
                },
                // On the same wall.
                { axis: { dir: u, from: item } },
              ),
            );
          const plan = axis === "u" ? u : v;
          return show(
            events.fit(
              { ...item, x: item.x + plan.x * by, y: item.y + plan.y * by },
              { axis: { dir: plan, from: item }, snapMm },
            ),
          );
        };
      } else if (!at) return;
      else if (asset.mount === "wall") {
        const from = at.subtract(base);
        const aside = Vector3.Dot(from, direction(u)) * 1000;
        let now = item;
        move = (free) => {
          const hit = wallAt(scene.pointerX, scene.pointerY);
          if (!hit) return undefined;
          const side = itemAxes(now.rotationDeg).u;
          const next = show(
            events.fit(
              {
                ...item,
                x: hit.x - side.x * aside,
                y: hit.y - side.y * aside,
                elevationMm:
                  Math.round((hit.elevationMm! - from.y * 1000) / 10) * 10,
              },
              { snapMm: free ? 0 : snapReach(base) },
            ),
          );
          now = next ?? now;
          return next;
        };
      } else {
        const from = handles.onPlane(at.y);
        if (!from) return;
        move = (free) => {
          const p = handles.onPlane(at.y);
          return (
            p &&
            show(
              events.fit(
                {
                  ...item,
                  x: item.x + p.x - from.x,
                  y: item.y + p.y - from.y,
                },
                { snapMm: free ? 0 : snapReach(base), turn: "align" },
              ),
            )
          );
        };
      }
      drag = { id, move };
      nav.hold(true);
    }
    let display = defaultDisplay;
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
        const highlight = selected || mesh === hover;
        if (!highlight && display.wire === "off") continue;
        next.add(mesh);
        if (!outlined.has(mesh)) {
          mesh.enableEdgesRendering();
          // Bias the outline slightly toward the eye to avoid dashed coplanar edges.
          if (studio && mesh.edgesRenderer) {
            mesh.edgesRenderer.lineShader.zOffset = -1;
            mesh.edgesRenderer.lineShader.zOffsetUnits = -3;
          }
        }
        if (!highlight) {
          const v = display.wire === "white" ? 1 : 0.025;
          mesh.edgesWidth = 1.5;
          mesh.edgesColor.set(v, v, v, 1);
          continue;
        }
        if (display.wire === "off" && mesh.edgesRenderer)
          mesh.edgesRenderer.edgesWidthScalerForPerspective = 50;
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

    const surface = (x: number, y: number, kinds: ScenePick["kind"][]) => {
      const hit = scene.pick(
        x,
        y,
        (mesh) =>
          mesh.isEnabled() &&
          meshes.get(mesh.id) === mesh &&
          kinds.includes(pickMetadata(mesh)!.kind),
      );
      const p = hit?.pickedPoint,
        pick = pickMetadata(hit?.pickedMesh);
      return (
        p &&
        pick && {
          x: Math.round(p.x * 1000),
          y: Math.round(p.z * 1000),
          height: p.y * 1000,
          pick,
        }
      );
    };
    const floors = new Map<string, number>();
    /** The wall under a canvas position, with the height above its floor. */
    function wallAt(
      x: number,
      y: number,
    ): (Spot & { floor: number }) | undefined {
      const hit = surface(x, y, ["wall"]);
      if (!hit) return undefined;
      const floor = floors.get(hit.pick.levelId) ?? 0;
      return { x: hit.x, y: hit.y, elevationMm: hit.height - floor, floor };
    }
    /** Where the waiting catalogue item would go at a page position. */
    function spotAt(clientX: number, clientY: number) {
      const placing = itemEvents?.()?.placing;
      if (!placing) return undefined;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left,
        y = clientY - rect.top;
      const pose = nav.pose();
      const within = pose.mode === "walk" ? pose : undefined;
      const wall = placing.mount === "wall" ? wallAt(x, y) : undefined;
      if (wall)
        return {
          floor: wall.floor,
          at: {
            x: wall.x,
            y: wall.y,
            // Centred on the pointer.
            elevationMm:
              Math.round(
                (wall.elevationMm! - placing.dimensions.heightMm / 2) / 10,
              ) * 10,
            within,
          } as Spot,
        };
      const hit = surface(x, y, ["floor"]);
      return (
        hit && {
          floor: floors.get(hit.pick.levelId) ?? 0,
          at: { x: hit.x, y: hit.y, within } as Spot,
        }
      );
    }
    const reachAt = (at: Spot) =>
      snapReach(new Vector3(at.x / 1000, 0, at.y / 1000));
    function hoverPlace(clientX: number, clientY: number) {
      const events = itemEvents?.();
      const spot = events?.interactive && spotAt(clientX, clientY);
      const fit = spot && events.land(spot.at, reachAt(spot.at));
      if (fit) items.ghost(fit.item, events.placing, spot.floor);
      else items.ghost();
    }
    function dropPlace(clientX: number, clientY: number) {
      const spot = spotAt(clientX, clientY);
      items.ghost();
      if (spot) itemEvents?.()?.onPlace(spot.at, reachAt(spot.at));
    }
    const cancelGrab = () => endDrag(false);
    canvas.addEventListener("pointercancel", cancelGrab);
    scene.pointerMovePredicate = (mesh) =>
      mesh.isPickable &&
      mesh.isVisible &&
      mesh.isEnabled() &&
      (meshes.get(mesh.id) === mesh || !!items.idOf(mesh));
    scene.onPointerObservable.add(
      ({ type, pickInfo, event }) => {
        const picked = pickInfo?.pickedMesh;
        const mesh = picked ? meshes.get(picked.id) : undefined;
        const current = mesh === picked ? mesh : undefined;
        const item = items.idOf(picked);
        const events = itemEvents?.();
        if (type === PointerEventTypes.POINTERUP) return endDrag(true);
        const free = "altKey" in event && event.altKey;
        if (type === PointerEventTypes.POINTERDOWN) {
          const handle =
            "button" in event && event.button === 0
              ? handles.pick(scene.pointerX, scene.pointerY)
              : undefined;
          onHandle = !!handle;
          if (handle) return startDrag(events!.selected!, handle);
          // Select first, then drag. The camera can still start on furniture.
          if (
            item &&
            events?.interactive &&
            !events.placing &&
            item === events.selected &&
            "button" in event &&
            event.button === 0 &&
            pickInfo?.pickedPoint
          ) {
            startDrag(item, undefined, pickInfo.pickedPoint);
          }
          return;
        }
        if (type === PointerEventTypes.POINTERMOVE) {
          if (drag) {
            const next = drag.move(free || event.shiftKey);
            if (!next) return;
            drag.live = next;
            items.preview(drag.id, next);
            showHandles(next);
            return;
          }
          const idle = !("buttons" in event && event.buttons);
          if (events?.placing) hoverPlace(event.clientX, event.clientY);
          const handle = idle
            ? handles.pick(scene.pointerX, scene.pointerY)
            : undefined;
          handles.hover(handle);
          const next = idle && !handle ? current : undefined;
          if (next === hover) return;
          hover = next;
          updateHighlights();
        } else if (!("button" in event) || event.button === 0) {
          const pick = pickMetadata(current);
          if (onHandle) return;
          if (events?.interactive && events.placing) {
            dropPlace(event.clientX, event.clientY);
          } else if (item) {
            if (events?.interactive) events.onSelect(item);
          } else if (pick) {
            measure.pick(pick, meshes);
            onPick({ ...pick });
          }
        }
      },
      PointerEventTypes.POINTERDOWN |
        PointerEventTypes.POINTERUP |
        PointerEventTypes.POINTERMOVE |
        PointerEventTypes.POINTERTAP |
        PointerEventTypes.POINTERDOUBLETAP,
    );
    const leave = () => {
      clearHover();
      items.ghost();
    };
    canvas.addEventListener("pointerleave", leave);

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
    const render = () => {
      // Babylon perspective edges shrink with distance. Keep the outline readable
      // on large plans without thickening it at walking distance.
      if (studio && display.wire !== "off") {
        const distance = scene.activeCamera === camera ? camera.radius : 2.4;
        const scale =
          Math.max(1, canvas.clientHeight) / (2 * Math.max(distance, 0.5));
        for (const mesh of outlined) {
          if (mesh.edgesRenderer)
            mesh.edgesRenderer.edgesWidthScalerForPerspective = scale;
        }
      }
      scene.render();
      control?.publish(nav.pose());
    };
    engine.runRenderLoop(render);

    return {
      scene,
      nav,
      items,
      hoverPlace,
      dropPlace,
      /** Redraws the handles after the furniture or the selection changed. */
      refreshHandles(elevations: ReadonlyMap<string, number>) {
        floors.clear();
        for (const [id, mm] of elevations) floors.set(id, mm);
        if (!itemEvents?.()?.placing) items.ghost();
        if (drag?.live) return;
        showHandles();
      },
      update(
        next: ReadonlyMap<string, Mesh>,
        selected: SceneSelection | null | undefined,
        options: DisplaySettings = defaultDisplay,
      ) {
        if (display.performance !== options.performance)
          engine.setHardwareScalingLevel(options.performance ? 1.5 : 1);
        display = options;
        grid?.setEnabled(!display.hidden.grid);
        meshes = next;
        measure.update(meshes, display.distance);
        selection = selected;
        if (hover && (next.get(hover.id) !== hover || !hover.isEnabled()))
          hover = undefined;
        updateHighlights();
      },
      fit() {
        nav.clearPivot();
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
        nav.exit();
      },
      topDown() {
        camera.inertialAlphaOffset = 0;
        camera.inertialBetaOffset = 0;
        camera.alpha = NORTH_UP_ALPHA;
        camera.beta = TOP_BETA;
        nav.exit();
      },
      dispose() {
        disposeResize?.();
        canvas.removeEventListener("pointerleave", leave);
        handles.dispose();
        canvas.removeEventListener("pointercancel", cancelGrab);
        engine.stopRenderLoop(render);
        control?.attach(undefined);
        if (control) delete control.capture;
        control?.publish(undefined);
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
