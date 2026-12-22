/**
 * Where the 3D camera is, in plan millimetres, plus a way to move it.
 *
 * The viewer publishes its pose here every frame it changes and the 2D preview
 * subscribes, so only the small marker re-renders while the camera moves. The
 * preview can also place the camera (drag the marker). No Babylon imports.
 *
 * `heading` is the direction the camera looks, as a plan angle in radians
 * (0 = +x, counter-clockwise, y up). In `walk` mode (x, y) is the person; in
 * `orbit` mode it is the point the camera circles, which is the middle of the
 * view in the top-down preset.
 */
export interface ViewPose {
  mode: "walk" | "orbit";
  x: number;
  y: number;
  heading: number;
  /** Vertical field of view in radians. */
  fov: number;
}

export type ViewPlacement = Partial<Pick<ViewPose, "x" | "y" | "heading">>;

export interface ViewControl {
  capture?: () => import("@scan-design/shared").RenderSettings["camera"];
  get(): ViewPose | undefined;
  subscribe(listener: () => void): () => void;
  /** Called by the viewer. Ignores changes smaller than half a millimetre or a fifth of a degree. */
  publish(next: ViewPose | undefined): void;
  /** Moves the camera. A no-op until a viewer is attached. */
  place(at: ViewPlacement): void;
  /** Called by the viewer to provide (or withdraw) the placement handler. */
  attach(handler: ((at: ViewPlacement) => void) | undefined): void;
}

const same = (a: ViewPose | undefined, b: ViewPose | undefined) =>
  !!a &&
  !!b &&
  a.mode === b.mode &&
  Math.abs(a.x - b.x) < 0.5 &&
  Math.abs(a.y - b.y) < 0.5 &&
  Math.abs(a.heading - b.heading) < 0.0035 &&
  Math.abs(a.fov - b.fov) < 0.0035;

export function createViewControl(): ViewControl {
  let pose: ViewPose | undefined;
  let handler: ((at: ViewPlacement) => void) | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => pose,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    publish(next) {
      if (same(pose, next) || (!pose && !next)) return;
      pose = next;
      for (const listener of [...listeners]) listener();
    },
    place: (at) => handler?.(at),
    attach(next) {
      handler = next;
    },
  };
}
