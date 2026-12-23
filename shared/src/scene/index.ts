import { alignWallEndpoints } from "../geometry/wall-graph.js";
import { strictlyInside } from "../geometry/math.js";
import {
  structuralElevation,
  structureOutline,
} from "../geometry/structural.js";
import {
  CAD_V3_LEVEL_DATUM,
  projectCadDraft,
  type CadEditableDraft,
} from "../contracts/cad-v3-draft.js";
import type {
  Level,
  Point,
  StructuralElement,
} from "../contracts/floorplan.js";
import type {
  BuildSceneModel,
  SceneBox,
  SceneMesh,
  SceneModel,
  ScenePoint,
} from "../contracts/scene.js";
import { triangulateSurface } from "./surfaces.js";
import { wallGeometry } from "./walls.js";
import {
  floorHost,
  footprint,
  fixturePoint,
  stairParts,
} from "../geometry/studio.js";
import { cadPolygonMeshes, cadSceneDependencies } from "./cad-structure.js";

export { cadSceneDependencies };
export {
  finishFor,
  isColumnSurface,
  wallContinuations,
  type WallContinuations,
} from "./finishes.js";
export {
  cadCeilingIssues,
  cadOpeningClearanceIssues,
  cadOpeningFit,
} from "./cad-structure.js";

function toScenePoint({ x, y }: Point, elevationMm: number): ScenePoint {
  return { x, y: elevationMm, z: y };
}

function structuralBox(
  level: Pick<Level, "id" | "elevationMm">,
  element: Pick<
    StructuralElement,
    "status" | "kind" | "id" | "geometry" | "elevation"
  >,
  range = structuralElevation(element),
): SceneBox | undefined {
  if (element.status === "dismissed") return;
  const { geometry, id, kind } = element;
  const { bottomMm, topMm } = range;
  const elevation = level.elevationMm + (bottomMm + topMm) / 2;
  let center: ScenePoint;
  let yawDeg: number;
  let size: ScenePoint;
  if (geometry.shape === "rect") {
    center = toScenePoint(geometry.center, elevation);
    yawDeg = -geometry.rotationDeg;
    size = { x: geometry.widthMm, y: topMm - bottomMm, z: geometry.depthMm };
  } else {
    const { a, b, widthMm } = geometry;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length === 0) return;
    center = toScenePoint(
      { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      elevation,
    );
    yawDeg = (-Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    size = { x: length, y: topMm - bottomMm, z: widthMm };
  }
  const name = `${kind}:${id}`;
  return {
    meshId: name,
    name,
    geometry: "box",
    center,
    size,
    yawDeg,
    metadata: { kind, id, levelId: level.id },
    material: kind,
  };
}

interface Solid {
  ring: Point[];
  bottom: number;
  top: number;
}
/** Column volumes of a level, in scene heights. */
function columnSolids(
  level: Level,
  cad: CadEditableDraft["level"] | undefined,
): Solid[] {
  const solids: Solid[] = [];
  const add = (ring: Point[], bottomMm: number, topMm: number) =>
    solids.push({
      ring,
      bottom: level.elevationMm + bottomMm,
      top: level.elevationMm + topMm,
    });
  if (cad) {
    for (const item of cad.structural)
      if (
        item.kind === "column" &&
        item.status !== "dismissed" &&
        item.vertical.status !== "unknown" &&
        !(item.geometry.shape === "polygon" && item.geometry.holes.length)
      )
        add(
          structureOutline(item),
          item.vertical.bottomMm,
          item.vertical.topMm,
        );
  } else
    for (const item of level.structural)
      if (item.kind === "column" && item.status !== "dismissed")
        add(
          structureOutline(item),
          item.elevation.bottomMm,
          item.elevation.topMm,
        );
  for (const f of level.fixtures ?? [])
    if (f.kind === "round") add(footprint(f), 0, f.heightMm);
  return solids;
}

const FLUSH_MM = 0.5;
/**
 * An upright wall surface inside a column or flush against it is never seen.
 * Left in, it shares a plane with the column and renders as black patches.
 */
function hiddenByColumn(points: ScenePoint[], solids: Solid[]) {
  const heights = points.map((p) => p.y);
  const bottom = Math.min(...heights),
    top = Math.max(...heights);
  if (top - bottom < FLUSH_MM) return false;
  return solids.some(
    (solid) =>
      solid.bottom <= bottom + FLUSH_MM &&
      solid.top >= top - FLUSH_MM &&
      points.every(({ x, z }) => {
        const p = { x, y: z };
        return (
          strictlyInside(p, solid.ring) ||
          solid.ring.some((a, i) => {
            const b = solid.ring[(i + 1) % solid.ring.length]!;
            const dx = b.x - a.x,
              dy = b.y - a.y;
            const t = Math.max(
              0,
              Math.min(
                1,
                ((p.x - a.x) * dx + (p.y - a.y) * dy) /
                  (dx * dx + dy * dy || 1),
              ),
            );
            return (
              Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) <= FLUSH_MM
            );
          })
        );
      }),
  );
}

function boundsOf(meshes: SceneMesh[]): SceneModel["bounds"] {
  if (!meshes.length) return null;
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  function include({ x, y, z }: ScenePoint) {
    min.x = Math.min(min.x, x);
    min.y = Math.min(min.y, y);
    min.z = Math.min(min.z, z);
    max.x = Math.max(max.x, x);
    max.y = Math.max(max.y, y);
    max.z = Math.max(max.z, z);
  }
  for (const mesh of meshes) {
    if (mesh.geometry === "surface") {
      mesh.outer.forEach(include);
      mesh.holes?.forEach((hole) => hole.forEach(include));
    } else {
      const radians = (mesh.yawDeg * Math.PI) / 180;
      const sin = Math.abs(Math.sin(radians));
      const cos = Math.abs(Math.cos(radians));
      const x = (mesh.size.x * cos + mesh.size.z * sin) / 2;
      const y = mesh.size.y / 2;
      const z = (mesh.size.x * sin + mesh.size.z * cos) / 2;
      include({
        x: mesh.center.x - x,
        y: mesh.center.y - y,
        z: mesh.center.z - z,
      });
      include({
        x: mesh.center.x + x,
        y: mesh.center.y + y,
        z: mesh.center.z + z,
      });
    }
  }
  return { min, max };
}

export const buildSceneModel: BuildSceneModel = (document, options) =>
  buildScene(document, options);

export function buildCadSceneModel(draft: CadEditableDraft): SceneModel {
  if (Object.values(cadSceneDependencies(draft)).some((ids) => ids.length))
    throw new Error(
      "Resolve CAD elevation and footprint dependencies before building the scene.",
    );
  return buildScene(projectCadDraft(draft), undefined, draft.level);
}

function buildScene(
  document: Parameters<BuildSceneModel>[0],
  options: Parameters<BuildSceneModel>[1],
  cadLevel?: CadEditableDraft["level"],
): SceneModel {
  const selected = options?.levelIds && new Set(options.levelIds);
  const levels = document.levels.filter(
    ({ id }) => !selected || selected.has(id),
  );
  const meshes: SceneMesh[] = [];
  for (const level of levels) {
    const counts = new Map<string, number>();
    const aligned = alignWallEndpoints(level);
    const { surfaces, openings } = wallGeometry(aligned);
    const walls = new Map(aligned.walls.map((wall) => [wall.id, wall]));
    const nodes = new Map(aligned.nodes.map((node) => [node.id, node]));
    const solids = columnSolids(
      level,
      cadLevel?.id === level.id ? cadLevel : undefined,
    );
    for (const surface of surfaces) {
      if (solids.length && hiddenByColumn(surface.outer, solids)) continue;
      const count = counts.get(surface.name) ?? 0;
      const meshId =
        count === 0
          ? surface.name
          : `part:${JSON.stringify([surface.name, count])}`;
      meshes.push({ ...surface, meshId });
      counts.set(surface.name, count + 1);

      // The clipped bottom edges already stop at jambs and wall junctions.
      // Only project a painted baseboard onto a finished room's side.
      const pick = surface.metadata;
      if (pick.kind !== "wall" || (pick.side !== "A" && pick.side !== "B"))
        continue;
      const wall = walls.get(pick.id)!;
      const start = nodes.get(wall.startNodeId)!;
      const end = nodes.get(wall.endNodeId)!;
      const along = Math.atan2(end.y - start.y, end.x - start.x);
      const side = pick.side === "A" ? 1 : -1;
      for (const [i, a] of surface.outer.entries()) {
        const b = surface.outer[(i + 1) % surface.outer.length]!;
        if (a.y !== level.elevationMm || b.y !== level.elevationMm) continue;
        const length = Math.hypot(a.x - b.x, a.z - b.z);
        if (length < 12) continue;
        let yaw = along;
        let dx = -Math.sin(yaw) * side;
        let dz = Math.cos(yaw) * side;
        if (Math.abs((b.x - a.x) * dx + (b.z - a.z) * dz) > length * 1e-3) {
          // A short return across the wall. Use its own outward direction.
          const [p, q, r] = surface.triangles
            .slice(0, 3)
            .map((index) => surface.outer[index]!) as [
            ScenePoint,
            ScenePoint,
            ScenePoint,
          ];
          const nx = (q.y - p.y) * (r.z - p.z) - (q.z - p.z) * (r.y - p.y);
          const nz = (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
          const size = Math.hypot(nx, nz);
          if (size === 0) continue;
          dx = nx / size;
          dz = nz / size;
          yaw = Math.atan2(b.z - a.z, b.x - a.x);
        }
        const x = (a.x + b.x) / 2 + dx * 6;
        const z = (a.z + b.z) / 2 + dz * 6;
        const sample = { x, y: z };
        if (
          !level.rooms.some(
            (room) =>
              room.type !== "outdoor" &&
              strictlyInside(sample, room.polygon) &&
              !room.holes?.some((hole) => strictlyInside(sample, hole)),
          )
        )
          continue;
        const name = `skirting:${meshId}:${i}`;
        meshes.push({
          meshId: name,
          name,
          metadata: pick,
          geometry: "box",
          material: "skirting",
          center: { x, y: level.elevationMm + 40, z },
          size: { x: length, y: 80, z: 12 },
          yawDeg: (-yaw * 180) / Math.PI,
        });
      }
    }
    for (const mesh of openings) meshes.push(mesh);

    const cuts = new Map<string, Point[][]>();
    for (const f of level.fixtures ?? []) {
      const ring = footprint(f);
      if (f.kind === "void") {
        const host = floorHost(level, f);
        if (host)
          cuts.set(host.id, [...(cuts.get(host.id) ?? []), ring.reverse()]);
        continue;
      }
      const { id } = f;
      const metadata = { kind: "fixture" as const, id, levelId: level.id };
      const name = "fixture:" + id;
      const y = level.elevationMm;
      if (f.kind === "round") {
        for (const mesh of cadPolygonMeshes(
          { shape: "polygon", outline: ring, holes: [] },
          id,
          "column",
          level.id,
          y,
          y + f.heightMm,
        ))
          meshes.push({ ...mesh, metadata, name });
      }
      if (f.kind === "ramp") {
        const points = ring.map((p, i) =>
          toScenePoint(p, y + (i > 1 ? f.heightMm : 0)),
        );
        const a = toScenePoint(ring[2]!, y),
          b = toScenePoint(ring[3]!, y);
        for (const [i, outer] of [
          points.slice().reverse(),
          [points[0]!, b, points[3]!],
          [points[1]!, points[2]!, a],
          [a, points[2]!, points[3]!, b],
        ].entries()) {
          meshes.push({
            meshId: name + ":" + i,
            name,
            metadata,
            material: "floor",
            geometry: "surface",
            outer,
            triangles: outer.length === 3 ? [0, 1, 2] : [0, 1, 2, 0, 2, 3],
          });
        }
      }
      for (const [i, part] of stairParts(f).entries()) {
        meshes.push({
          meshId: name + ":" + i,
          name,
          metadata,
          material: "floor",
          geometry: "box",
          center: toScenePoint(fixturePoint(f, part.x, part.y), y + part.h / 2),
          size: { x: part.w, y: part.h, z: part.d },
          yawDeg: -f.rotationDeg,
        });
      }
    }
    // Outdoor ground sits just below the floor so building floors cover it cleanly.
    for (const area of level.outdoorAreas ?? []) {
      const name = `outdoor:${area.id}`;
      const y = level.elevationMm - 5;
      const surface = triangulateSurface(
        {
          name,
          metadata: { kind: "outdoor", id: area.id, levelId: level.id },
          material: area.surface,
        },
        [area.polygon.map(({ x, y }): [number, number] => [x, y])],
        ([x, z]) => ({ x, y, z }),
        { x: 0, y: 1, z: 0 },
      );
      if (surface) meshes.push({ ...surface, meshId: name });
    }
    for (const room of level.rooms) {
      const rings = [room.polygon, ...(room.holes ?? [])].map((ring) =>
        ring.map(({ x, y }): [number, number] => [x, y]),
      );
      for (const kind of ["floor", "ceiling"] as const) {
        if (
          kind === "ceiling" &&
          (room.type === "outdoor" ||
            options?.includeCeilings === false ||
            level.ceilingHeightMm === null)
        )
          continue;
        const y =
          level.elevationMm + (kind === "ceiling" ? level.ceilingHeightMm! : 0);
        const name = `${kind}:${room.id}`;
        const surface = triangulateSurface(
          {
            name,
            metadata: { kind, id: room.id, levelId: level.id },
            material: kind,
          },
          kind === "floor"
            ? [
                ...rings,
                ...(cuts.get(room.id) ?? []).map((r) =>
                  r.map(({ x, y }): [number, number] => [x, y]),
                ),
              ]
            : rings,
          ([x, z]) => ({ x, y, z }),
          { x: 0, y: kind === "floor" ? 1 : -1, z: 0 },
        );
        if (surface) meshes.push({ ...surface, meshId: name });
      }
    }

    if (cadLevel?.id === level.id) {
      for (const {
        geometry,
        vertical,
        id,
        kind,
        status,
      } of cadLevel.structural) {
        if (
          status === "dismissed" ||
          vertical.status === "unknown" ||
          vertical.datum !== CAD_V3_LEVEL_DATUM
        )
          continue;
        const { bottomMm, topMm } = vertical;
        if (geometry.shape === "polygon") {
          meshes.push(
            ...cadPolygonMeshes(geometry, id, kind, level.id, bottomMm, topMm),
          );
        } else {
          const elevation = { bottomMm, topMm };
          const box = structuralBox(
            level,
            { geometry, id, kind, status, elevation },
            elevation,
          );
          if (box) meshes.push(box);
        }
      }
    } else {
      for (const element of level.structural) {
        const box = structuralBox(level, element);
        if (box) meshes.push(box);
      }
    }
  }
  return {
    schemaVersion: 1,
    units: "mm",
    levels: levels.map(({ id, index, elevationMm }) => ({
      id,
      index,
      elevationMm,
    })),
    meshes,
    bounds: boundsOf(meshes),
  };
}
