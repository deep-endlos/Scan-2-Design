import type { Level, Opening } from "../contracts/floorplan.js";
import type { SceneBox, SceneMesh, ScenePoint } from "../contracts/scene.js";
import { strictlyInside } from "../geometry/math.js";
import type { Pair } from "./clipping.js";
import { triangulateSurface } from "./surfaces.js";

export interface ApertureCut {
  opening: Opening;
  start: number;
  end: number;
  bottom: number;
  top: number;
}

const MAX_DOOR_ANGLE = (20 * Math.PI) / 180;
const degrees = (radians: number) => (radians * 180) / Math.PI;

export function openingMeshes(
  level: Level,
  cut: ApertureCut,
  direction: Pair,
  wallThickness: number,
  at: (along: number, across: number) => Pair,
): SceneMesh[] {
  const { start, end, bottom, top, opening } = cut;
  const width = end - start;
  const height = top - bottom;
  const middle = (start + end) / 2;
  const centerHeight = (bottom + top) / 2;
  const [dx, dy] = direction;
  const yaw = -degrees(Math.atan2(dy, dx));
  const name = `opening:${opening.id}`;
  const meshId = (part: string) =>
    `aperture:${JSON.stringify([opening.id, part])}`;
  const metadata = {
    kind: "opening",
    id: opening.id,
    levelId: level.id,
  } as const;
  function project(
    along: number,
    across: number,
    elevation: number,
  ): ScenePoint {
    const [x, z] = at(along, across);
    return { x, y: level.elevationMm + elevation, z };
  }

  function box(
    part: string,
    material: "door" | "window",
    center: ScenePoint,
    size: ScenePoint,
    rotation = 0,
  ): SceneBox {
    return {
      meshId: meshId(part),
      name,
      metadata,
      material,
      geometry: "box",
      center,
      size,
      yawDeg: yaw - degrees(rotation),
    };
  }

  // Room floors end at the interior faces. Bridge only the clear wall cut,
  // borrowing the adjacent floor's finish and world UVs without editing rooms.
  const thresholds: SceneMesh[] = [];
  if (bottom === 0 && opening.kind !== "window") {
    const half = wallThickness / 2;
    const host = roomAt(half + 1) ?? roomAt(-half - 1);
    const surface = triangulateSurface(
      {
        name: host ? "floor:" + host.id : name,
        metadata: host
          ? { kind: "floor", id: host.id, levelId: level.id }
          : metadata,
        material: "floor",
      },
      [
        [
          [start, -half],
          [end, -half],
          [end, half],
          [start, half],
        ],
      ],
      ([along, across]) => project(along, across, 0),
      { x: 0, y: 1, z: 0 },
    );
    if (surface) thresholds.push({ ...surface, meshId: meshId("threshold") });
  }
  if (opening.kind !== "door" && opening.kind !== "window") return thresholds;
  if (opening.kind === "window") {
    const bay =
      opening.windowStyle === "bay"
        ? entersRoom(1) && !entersRoom(-1)
          ? -450
          : 450
        : 0;
    const trim = Math.min(32, width / 5, height / 5);
    const depth = Math.min(42, wallThickness / 2);
    const a = start + trim;
    const b = end - trim;
    const sill = bottom + trim;
    const head = top - trim;
    const frame = [
      box("frame-start", "window", project(start + trim / 2, 0, centerHeight), {
        x: trim,
        y: height,
        z: depth,
      }),
      box("frame-end", "window", project(end - trim / 2, 0, centerHeight), {
        x: trim,
        y: height,
        z: depth,
      }),
      box("frame-sill", "window", project(middle, 0, bottom + trim / 2), {
        x: b - a,
        y: trim,
        z: depth,
      }),
      box("frame-head", "window", project(middle, 0, top - trim / 2), {
        x: b - a,
        y: trim,
        z: depth,
      }),
    ];
    if (bay) {
      for (const part of frame)
        part.center = {
          x: part.center.x - dy * bay,
          y: part.center.y,
          z: part.center.z + dx * bay,
        };
      for (const pos of [start + trim / 2, end - trim / 2]) {
        frame.push({
          ...box(
            "return" + pos,
            "window",
            project(pos, bay / 2, centerHeight),
            { x: trim, y: height, z: Math.abs(bay) },
          ),
          material: "glass",
        } as SceneBox);
      }
      for (const pos of [bottom + trim / 2, top - trim / 2])
        frame.push(
          box("ledge" + pos, "window", project(middle, bay / 2, pos), {
            x: width,
            y: trim,
            z: Math.abs(bay),
          }),
        );
    }
    if (bay || opening.windowStyle === "french")
      frame.push(
        box("mullion", "window", project(middle, bay, centerHeight), {
          x: trim,
          y: height,
          z: depth,
        }),
      );
    // A two-sided pane avoids blending two layers of glass when viewed from either room.
    const pane = triangulateSurface(
      { name, metadata, material: "glass" },
      [
        [
          [a, sill],
          [b, sill],
          [b, head],
          [a, head],
        ],
      ],
      ([along, elevation]) => project(along, bay, elevation),
      { x: -dy, y: 0, z: dx },
    );
    return pane ? [...frame, { ...pane, meshId: meshId("glass") }] : frame;
  }

  const swing = opening.swing ?? "left";
  const clearance = Math.min(4, width / 12, height / 12);
  const depth = Math.min(width / 8, wallThickness / 3, 42);
  const leafHeight = height - 2 * clearance;
  if (swing === "sliding") {
    return [
      ...thresholds,
      box(
        "leaf-end",
        "door",
        project(end - width / 4 - clearance / 2, 0, centerHeight),
        {
          x: width / 2 - clearance,
          y: leafHeight,
          z: depth,
        },
      ),
    ];
  }

  function entersRoom(side: number) {
    return !!roomAt(side * (wallThickness / 2 + width / 4));
  }

  function roomAt(across: number) {
    const [x, y] = at(middle, across);
    const point = { x, y };
    return level.rooms.find(
      ({ polygon, holes }) =>
        strictlyInside(point, polygon) &&
        !holes?.some((hole) => strictlyInside(point, hole)),
    );
  }

  // A schematic partial leaf leaves the passage visible. Keep its entire
  // rotated box between the jambs and wall faces, even for opposing doors.
  // The actual opening width and hinge remain unchanged in the plan.
  const side = entersRoom(-1) && !entersRoom(1) ? -1 : 1;
  const span = swing === "double" ? width / 2 : width;
  const leafWidth = span * 0.58;
  const inset = Math.min(clearance, span / 12) + depth / 2;
  const freeDepth =
    wallThickness - depth - 2 * Math.min(clearance, wallThickness / 8);
  const angle = Math.asin(
    Math.min(Math.sin(MAX_DOOR_ANGLE), freeDepth / leafWidth),
  );
  const travel = (Math.cos(angle) * leafWidth) / 2;
  const size = { x: leafWidth, y: leafHeight, z: depth };
  const leaves = [];
  if (swing !== "right") {
    leaves.push(
      box(
        "leaf-start",
        "door",
        project(start + inset + travel, 0, centerHeight),
        size,
        side * angle,
      ),
    );
  }
  if (swing !== "left") {
    leaves.push(
      box(
        "leaf-end",
        "door",
        project(end - inset - travel, 0, centerHeight),
        size,
        side * (Math.PI - angle),
      ),
    );
  }
  return [...thresholds, ...leaves];
}
