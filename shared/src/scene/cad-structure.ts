import {
  CAD_V3_LEVEL_DATUM,
  cadDraftDependencies,
  type CadEditableDraft,
} from "../contracts/cad-v3-draft.js";
import type { Point } from "../contracts/floorplan.js";
import type { SceneMesh } from "../contracts/scene.js";
import { signedArea, simplifyRing } from "../geometry/math.js";
import { difference, union, type Pair } from "./clipping.js";
import { triangulateSurface } from "./surfaces.js";

type Geometry = CadEditableDraft["level"]["structural"][number]["geometry"];
type PolygonGeometry = Extract<Geometry, { shape: "polygon" }>;

function supportedRings({
  outline,
  holes,
}: PolygonGeometry): Pair[][] | undefined {
  const origin = outline[0]!;
  const rings = [outline, ...holes].map((ring, i) => {
    const local = simplifyRing(
      ring.map(({ x, y }) => ({ x: x - origin.x, y: y - origin.y })),
    );
    return signedArea(local) > 0 === (i === 0) ? local : local.reverse();
  });
  if (
    rings.some((ring) => ring.length < 3 || Math.abs(signedArea(ring)) < 1e-6)
  )
    return;
  const toClosed = (ring: Point[]): Pair[] =>
    [...ring, ring[0]!].map(({ x, y }) => [x, y]);
  const unioned = union([[toClosed(rings[0]!)]]);
  const cuts = rings.slice(1).map((ring) => [toClosed([...ring].reverse())]);
  const result = unioned.length === 1 ? difference(unioned[0]!, cuts) : [];
  const actual = result[0];
  if (result.length !== 1 || !actual || actual.length !== rings.length) return;
  const sameVertices = (path: Pair[], ring: Point[]) => {
    const key = (x: number, y: number) =>
      `${Math.round(x * 1e6)}:${Math.round(y * 1e6)}`;
    const vertices = new Set(ring.map(({ x, y }) => key(x, y)));
    return (
      path.length === ring.length + 1 &&
      path.slice(0, -1).every(([x, y]) => vertices.delete(key(x, y)))
    );
  };
  if (
    !sameVertices(actual[0]!, rings[0]!) ||
    !rings
      .slice(1)
      .every((ring) => actual.slice(1).some((path) => sameVertices(path, ring)))
  )
    return;
  return rings.map((ring) =>
    ring.map(({ x, y }) => [x + origin.x, y + origin.y]),
  );
}

/** Native V3 rendering expands the subset of structures handled by the V1 projection. */
export function cadSceneDependencies(draft: CadEditableDraft) {
  const dependencies = cadDraftDependencies(draft);
  dependencies.structuralProjectionIds = draft.level.structural
    .filter(
      (item) =>
        item.status !== "dismissed" &&
        item.vertical.status !== "unknown" &&
        item.vertical.datum === CAD_V3_LEVEL_DATUM &&
        item.geometry.shape === "polygon" &&
        !supportedRings(item.geometry),
    )
    .map(({ id }) => id);
  return dependencies;
}

export function cadPolygonMeshes(
  geometry: PolygonGeometry,
  id: string,
  kind: "beam" | "column",
  levelId: string,
  bottomMm: number,
  topMm: number,
): SceneMesh[] {
  const rings = supportedRings(geometry);
  if (!rings) throw new Error("Unsupported CAD structural footprint.");
  const name = `${kind}:${id}`;
  const fields = { name, metadata: { kind, id, levelId }, material: kind };
  const meshes: SceneMesh[] = [];
  for (const [part, y, normal] of [
    ["top", topMm, 1],
    ["bottom", bottomMm, -1],
  ] as const) {
    const mesh = triangulateSurface(fields, rings, ([x, z]) => ({ x, y, z }), {
      x: 0,
      y: normal,
      z: 0,
    });
    if (!mesh) throw new Error("CAD structural cap could not be triangulated.");
    meshes.push({ ...mesh, meshId: `${name}:${part}` });
  }
  for (const [i, ring] of rings.entries()) {
    ring.forEach(([x, z], j) => {
      const [nextX, nextZ] = ring[(j + 1) % ring.length]!;
      const span = Math.hypot(nextX - x, nextZ - z);
      const mesh = triangulateSurface(
        fields,
        [
          [
            [0, bottomMm],
            [span, bottomMm],
            [span, topMm],
            [0, topMm],
          ],
        ],
        ([s, y]) => ({
          x: x + ((nextX - x) * s) / span,
          y,
          z: z + ((nextZ - z) * s) / span,
        }),
        { x: nextZ - z, y: 0, z: x - nextX },
      );
      if (mesh) meshes.push({ ...mesh, meshId: `${name}:side:${i}:${j}` });
    });
  }
  return meshes;
}
