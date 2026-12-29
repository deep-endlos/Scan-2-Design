import type { SurfaceFinish } from "../contracts/catalogue.js";
import type {
  SceneMesh,
  SceneModel,
  ScenePick,
  ScenePoint,
  SceneSurface,
} from "../contracts/scene.js";
import { DEFAULT_SNAP_TOLERANCE_MM } from "../contracts/geometry.js";

type WallPick = Extract<ScenePick, { kind: "wall" }>;
/**
 * Junction pieces by mesh ID, with the wall faces each one continues: nearest
 * first, ending at a full wall face.
 */
export type WallContinuations = ReadonlyMap<string, readonly WallPick[]>;

type P = readonly [x: number, z: number];
/** An upright surface seen from above, with its outward direction. */
export interface PlanSegment {
  a: P;
  b: P;
  n: P;
}

const TOUCH_MM = 1;
const known = new WeakMap<SceneModel, WallContinuations>();

const minus = (p: P, q: P): P => [p[0] - q[0], p[1] - q[1]];
const dot = (p: P, q: P) => p[0] * q[0] + p[1] * q[1];
const gap = (p: P, q: P) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const middle = ({ a, b }: PlanSegment): P => [
  (a[0] + b[0]) / 2,
  (a[1] + b[1]) / 2,
];
const directionOf = ({ a, b }: PlanSegment): P => {
  const length = gap(a, b);
  return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
};
export function segmentDistance(p: P, { a, b }: Pick<PlanSegment, "a" | "b">) {
  const d = minus(b, a);
  const t = Math.max(0, Math.min(1, dot(minus(p, a), d) / (dot(d, d) || 1)));
  return gap(p, [a[0] + t * d[0], a[1] + t * d[1]]);
}

/** One segment for a flat face, or one per chord of a curved face. */
export function planSegments(mesh: SceneSurface): PlanSegment[] {
  const points = mesh.outer.concat(...(mesh.holes ?? []));
  const spanOf = (list: readonly ScenePoint[], n: P): PlanSegment[] => {
    const along = (p: ScenePoint) => n[1] * p.x - n[0] * p.z;
    const a = list.reduce((x, y) => (along(y) < along(x) ? y : x));
    const b = list.reduce((x, y) => (along(y) > along(x) ? y : x));
    return along(b) - along(a) < TOUCH_MM
      ? []
      : [{ a: [a.x, a.z], b: [b.x, b.z], n }];
  };
  const chords: PlanSegment[] = [];
  for (let i = 0; i < mesh.triangles.length; i += 3) {
    const triangle = mesh.triangles.slice(i, i + 3).map((k) => points[k]!);
    const [p, q, r] = triangle as [ScenePoint, ScenePoint, ScenePoint];
    const u = { x: q.x - p.x, y: q.y - p.y, z: q.z - p.z };
    const v = { x: r.x - p.x, y: r.y - p.y, z: r.z - p.z };
    const nx = u.y * v.z - u.z * v.y,
      ny = u.z * v.x - u.x * v.z,
      nz = u.x * v.y - u.y * v.x;
    const size = Math.hypot(nx, nz);
    if (size < 1e-6 || Math.abs(ny) > size * 1e-3) continue;
    chords.push(...spanOf(triangle, [nx / size, nz / size]));
  }
  const first = chords[0];
  if (!first) return [];
  return chords.every((c) => dot(c.n, first.n) > 1 - 1e-6)
    ? spanOf(points, first.n)
    : chords;
}

interface Face {
  mesh: SceneSurface;
  /** Undefined for a column. */
  pick?: WallPick;
  /** The wall or column it belongs to. */
  owner: string;
  segments: PlanSegment[];
  length: number;
  bottom: number;
  top: number;
}
const isFullFace = ({ pick }: Face) => pick?.side === "A" || pick?.side === "B";

function facesOf(model: SceneModel): Face[] {
  return model.meshes.flatMap((mesh) => {
    const { metadata } = mesh;
    if (mesh.geometry !== "surface") return [];
    const column = isColumnSurface(mesh);
    if (!column && (mesh.material !== "wall" || metadata.kind !== "wall"))
      return [];
    const segments = planSegments(mesh);
    if (!segments.length) return [];
    const heights = mesh.outer.map((p) => p.y);
    return [
      {
        mesh,
        ...(metadata.kind === "wall" ? { pick: metadata } : {}),
        owner: JSON.stringify([metadata.levelId, metadata.kind, metadata.id]),
        segments,
        length: segments.reduce((sum, s) => sum + gap(s.a, s.b), 0),
        bottom: Math.min(...heights),
        top: Math.max(...heights),
      },
    ];
  });
}

/** Distance between the two faces of every wall that shows both. */
function thicknesses(faces: readonly Face[]) {
  const sides = new Map<string, Record<"A" | "B", PlanSegment[]>>();
  for (const face of faces) {
    const side = face.pick?.side;
    if (side !== "A" && side !== "B") continue;
    const entry = sides.get(face.owner) ?? { A: [], B: [] };
    entry[side].push(...face.segments);
    sides.set(face.owner, entry);
  }
  return new Map(
    [...sides].flatMap(([owner, { A, B }]) => {
      if (!A.length || !B.length) return [];
      const main = A.reduce((x, y) => (gap(y.a, y.b) > gap(x.a, x.b) ? y : x));
      return [
        [owner, Math.min(...B.map((s) => segmentDistance(middle(main), s)))],
      ];
    }),
  );
}

/** Whether two pieces meet along an upright edge that one viewer can see. */
function meets(f: Face, g: Face) {
  if (Math.min(f.top, g.top) - Math.max(f.bottom, g.bottom) < TOUCH_MM)
    return false;
  // Plans often draw a column slightly off the wall.
  const reach = !f.pick !== !g.pick ? DEFAULT_SNAP_TOLERANCE_MM : TOUCH_MM;
  const walls = isFullFace(f) && isFullFace(g);
  /** An end of s stands on the visible side of t. */
  const stands = (s: PlanSegment, t: PlanSegment) => {
    const off = dot(minus(middle(s), t.a), t.n);
    return (
      (off > TOUCH_MM || (off > -reach && dot(s.n, t.n) > 0.99)) &&
      [s.a, s.b].some((p) => segmentDistance(p, t) < reach)
    );
  };
  return f.segments.some((s) =>
    g.segments.some((t) => {
      if (walls) {
        // Skip slanted neighbours, such as the chords of a curved wall.
        const turn = Math.abs(dot(s.n, t.n));
        if (turn < 0.999 && turn > 0.1) return false;
      }
      return (
        [s.a, s.b].some((p) => [t.a, t.b].some((q) => gap(p, q) < TOUCH_MM)) ||
        stands(s, t) ||
        stands(t, s)
      );
    }),
  );
}

/**
 * Finds the small pieces a junction leaves between full wall faces, and the
 * faces they continue. These are columns set into a wall, bare wall tips, and
 * wall pieces no longer than the walls and columns they join are thick. Sizes
 * come from the plan, so this holds for thin partitions and thick shells alike.
 *
 * A piece follows the nearest full face, passing over other junction pieces. At
 * equal distance one in the same plane wins, then the longest. This depends on
 * geometry only: next to an unpainted wall the piece stays unpainted too.
 */
export function wallContinuations(model: SceneModel): WallContinuations {
  const cached = known.get(model);
  if (cached) return cached;
  const all = facesOf(model);
  const thickness = thicknesses(all);
  const fullFaces = all.filter(isFullFace);
  // The part of a column inside a wall would link the rooms on either side.
  const buried = (face: Face) =>
    face.segments.every((s) => {
      const m = middle(s);
      const p: P = [m[0] + 2 * s.n[0], m[1] + 2 * s.n[1]];
      return fullFaces.some(
        (wall) =>
          wall.pick!.levelId === face.mesh.metadata.levelId &&
          wall.segments.some((t) => {
            const depth = -dot(minus(p, t.a), t.n);
            const along = dot(minus(p, t.a), directionOf(t));
            return (
              depth > TOUCH_MM &&
              depth < (thickness.get(wall.owner) ?? 0) - TOUCH_MM &&
              along > 0 &&
              along < gap(t.a, t.b)
            );
          }),
      );
    });
  const faces = all.filter((face) => face.pick || !buried(face));

  const links = new Map<Face, Face[]>(faces.map((face) => [face, []]));
  for (const [i, f] of faces.entries())
    for (const g of faces.slice(i + 1))
      if (f.mesh.metadata.levelId === g.mesh.metadata.levelId && meets(f, g)) {
        links.get(f)!.push(g);
        links.get(g)!.push(f);
      }

  const columns = new Map<string, PlanSegment[]>();
  for (const { pick, owner, segments } of all)
    if (!pick) columns.set(owner, [...(columns.get(owner) ?? []), ...segments]);
  const sizeAlong = (owner: string, direction: P) => {
    const spots = columns
      .get(owner)
      ?.flatMap(({ a, b }) => [dot(a, direction), dot(b, direction)]);
    return spots
      ? Math.max(...spots) - Math.min(...spots)
      : (thickness.get(owner) ?? 0);
  };
  const isJunction = (face: Face) => {
    if (!isFullFace(face)) return true;
    if (face.segments.length > 1) return false;
    const [s] = face.segments as [PlanSegment];
    // A door can cut one face into parts. They still count as one.
    const length = Math.max(
      ...fullFaces
        .filter(
          (g) =>
            g.owner === face.owner &&
            g.pick!.side === face.pick!.side &&
            dot(g.segments[0]!.n, s.n) > 0.999,
        )
        .map((g) => g.length),
    );
    const owners = new Set(links.get(face)!.map(({ owner }) => owner));
    owners.delete(face.owner);
    const [one = 0, two = 0] = [...owners]
      .map((owner) => sizeAlong(owner, directionOf(s)))
      .sort((x, y) => y - x);
    return length <= (thickness.get(face.owner) ?? 0) + one + two + TOUCH_MM;
  };
  const junctions = new Set(faces.filter(isJunction));

  const result = new Map<string, readonly WallPick[]>();
  for (const start of junctions) {
    const seen = new Set([start]);
    let layer: { face: Face; path: WallPick[] }[] = [{ face: start, path: [] }];
    while (layer.length) {
      const next: typeof layer = [];
      for (const { face, path } of layer)
        for (const other of links.get(face)!) {
          if (seen.has(other)) continue;
          seen.add(other);
          next.push({
            face: other,
            path: isFullFace(other) ? [...path, other.pick!] : path,
          });
        }
      const rank = ({ face }: (typeof layer)[number]) =>
        face.length +
        (dot(face.segments[0]!.n, start.segments[0]!.n) > 0.999 ? 1e9 : 0);
      const found = next
        .filter(({ face }) => !junctions.has(face))
        .sort((x, y) => rank(y) - rank(x))[0];
      if (found) {
        result.set(start.mesh.meshId, found.path);
        break;
      }
      layer = next;
    }
  }
  known.set(model, result);
  return result;
}

/** Structural columns, and the round columns drawn as fixtures. */
export function isColumnSurface({ material, metadata }: SceneMesh) {
  return (
    material === "column" &&
    (metadata.kind === "column" || metadata.kind === "fixture")
  );
}

/**
 * The finish a scene surface shows. Its own finish always wins. The bare tip of
 * a wall has no face of its own, so it takes face A, or face B when only that
 * one is finished. Any other junction piece continues the walls around it.
 */
export function finishFor(
  mesh: SceneMesh,
  finishes: readonly SurfaceFinish[],
  continuations?: WallContinuations,
): SurfaceFinish | undefined {
  const m = mesh.metadata;
  const here = finishes.filter((f) => f.levelId === m.levelId);
  if (m.kind === "floor")
    return here.find((f) => "roomId" in f && f.roomId === m.id);
  const on = (side: string, id: string) =>
    here.find((f) => "wallId" in f && f.wallId === id && f.side === side);
  let own: SurfaceFinish | undefined;
  if (isColumnSurface(mesh))
    own = here.find((f) => "columnId" in f && f.columnId === m.id);
  else if (m.kind !== "wall" || mesh.material !== "wall") return;
  else
    own =
      m.side === "end" ? (on("A", m.id) ?? on("B", m.id)) : on(m.side, m.id);
  if (own) return own;
  for (const next of continuations?.get(mesh.meshId) ?? []) {
    const finish = on(next.side, next.id);
    if (finish) return finish;
  }
  return;
}
