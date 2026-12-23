import type { SurfaceFinish } from "../contracts/catalogue.js";
import type { SceneMesh, SceneModel, ScenePick } from "../contracts/scene.js";

type WallPick = Extract<ScenePick, { kind: "wall" }>;
/** Short wall faces by mesh ID, with the longer face each one continues. */
export type WallContinuations = ReadonlyMap<string, WallPick>;

/** Walls shorter than this are leftovers between a junction and a column. */
const STUB_MM = 300;
const known = new WeakMap<SceneModel, WallContinuations>();

/**
 * Plans split walls at junctions, which can leave a stub too small to notice or
 * pick. It continues the face it runs into: one in the same plane if there is
 * one, otherwise the longest at a right angle.
 */
export function wallContinuations(model: SceneModel): WallContinuations {
  const cached = known.get(model);
  if (cached) return cached;
  const faces = model.meshes.flatMap((mesh) => {
    const pick = mesh.metadata;
    if (
      mesh.geometry !== "surface" ||
      mesh.material !== "wall" ||
      pick.kind !== "wall" ||
      (pick.side !== "A" && pick.side !== "B")
    )
      return [];
    // The two plan points furthest apart are the ends of an upright face.
    const first = mesh.outer[0]!;
    const far = (from: typeof first) =>
      mesh.outer.reduce((a, b) =>
        Math.hypot(b.x - from.x, b.z - from.z) >
        Math.hypot(a.x - from.x, a.z - from.z)
          ? b
          : a,
      );
    const a = far(first),
      b = far(a);
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 1) return [];
    return [
      {
        mesh,
        pick,
        ends: [a, b],
        length,
        dir: [(b.x - a.x) / length, (b.z - a.z) / length] as const,
        key: JSON.stringify([pick.levelId, pick.id, pick.side]),
      },
    ];
  });
  const longest = new Map<string, number>();
  for (const { key, length } of faces)
    longest.set(key, Math.max(length, longest.get(key) ?? 0));
  const isStub = (key: string) => longest.get(key)! < STUB_MM;
  const result = new Map<string, WallPick>();
  for (const stub of faces) {
    if (!isStub(stub.key)) continue;
    let best: { pick: WallPick; rank: number } | undefined;
    for (const other of faces) {
      if (isStub(other.key) || other.pick.levelId !== stub.pick.levelId)
        continue;
      if (
        !stub.ends.some((p) =>
          other.ends.some((q) => Math.hypot(p.x - q.x, p.z - q.z) < 1),
        )
      )
        continue;
      const turn = Math.abs(
        stub.dir[0] * other.dir[0] + stub.dir[1] * other.dir[1],
      );
      // Skip slanted neighbours, such as the chords of a curved wall.
      if (turn < 0.999 && turn > 0.1) continue;
      const rank = other.length + (turn >= 0.999 ? 1e9 : 0);
      if (!best || rank > best.rank) best = { pick: other.pick, rank };
    }
    if (best) result.set(stub.mesh.meshId, best.pick);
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
 * The finish a scene surface shows. The bare tip of a wall has no face of its
 * own, so it continues face A, or face B when only that one is finished. A stub
 * without its own finish takes that of the wall it continues.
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
  if (isColumnSurface(mesh))
    return here.find((f) => "columnId" in f && f.columnId === m.id);
  if (m.kind !== "wall" || mesh.material !== "wall") return;
  const on = (side: string, id = m.id) =>
    here.find((f) => "wallId" in f && f.wallId === id && f.side === side);
  if (m.side === "end") return on("A") ?? on("B");
  const next = continuations?.get(mesh.meshId);
  return on(m.side) ?? (next && on(next.side, next.id));
}
