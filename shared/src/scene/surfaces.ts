import earcut from "earcut";
import type { ScenePoint, SceneSurface } from "../contracts/scene.js";
import type { Pair, Polygon } from "./clipping.js";

export type SurfaceFields = Pick<
  SceneSurface,
  "name" | "metadata" | "material"
>;

// Boolean clipping returns closed rings. Earcut and the scene contract use rings
// without a duplicated closing vertex.
export function clippedSurface(
  fields: SurfaceFields,
  polygon: Polygon,
  project: ([x, y]: Pair) => ScenePoint,
  outward: ScenePoint,
): Omit<SceneSurface, "meshId"> | undefined {
  return triangulateSurface(
    fields,
    polygon.map((ring) => ring.slice(0, -1)),
    project,
    outward,
  );
}

export function triangulateSurface(
  fields: SurfaceFields,
  rings: Pair[][],
  project: (point: Pair) => ScenePoint,
  outward: ScenePoint,
): Omit<SceneSurface, "meshId"> | undefined {
  const [outer, ...holes] = rings.map((ring) => ring.map(project));
  if (!outer || outer.length < 3) return;

  const holeIndices: number[] = [];
  let vertexCount = outer.length;
  for (const hole of holes) {
    holeIndices.push(vertexCount);
    vertexCount += hole.length;
  }

  const points = outer.concat(...holes);
  const triangles: number[] = [];
  const indices = earcut(rings.flat(2), holeIndices, 2);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]!;
    const b = indices[i + 1]!;
    const c = indices[i + 2]!;
    const origin = points[a]!;
    const u = points[b]!;
    const v = points[c]!;
    const ux = u.x - origin.x;
    const uy = u.y - origin.y;
    const uz = u.z - origin.z;
    const vx = v.x - origin.x;
    const vy = v.y - origin.y;
    const vz = v.z - origin.z;
    const orientation =
      (uy * vz - uz * vy) * outward.x +
      (uz * vx - ux * vz) * outward.y +
      (ux * vy - uy * vx) * outward.z;
    if (orientation > 0) triangles.push(a, b, c);
    if (orientation < 0) triangles.push(a, c, b);
  }
  if (!triangles.length) return;
  return {
    ...fields,
    geometry: "surface",
    outer,
    ...(holes.length ? { holes } : {}),
    triangles,
  };
}
