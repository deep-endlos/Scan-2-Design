import { alignWallEndpoints } from "../geometry/wall-graph.js";
import { structuralElevation } from "../geometry/structural.js";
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
    const { surfaces, openings } = wallGeometry(alignWallEndpoints(level));
    for (const surface of surfaces) {
      const count = counts.get(surface.name) ?? 0;
      const meshId =
        count === 0
          ? surface.name
          : `part:${JSON.stringify([surface.name, count])}`;
      meshes.push({ ...surface, meshId });
      counts.set(surface.name, count + 1);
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
