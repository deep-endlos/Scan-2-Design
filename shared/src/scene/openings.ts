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
    material: "door" | "window" | "wall",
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
    // Chunky dark frame, as in Coohom, with a centre mullion on wide windows.
    const trim = Math.min(56, width / 6, height / 6);
    const depth = Math.min(70, wallThickness * 0.6);
    const a = start + trim;
    const b = end - trim;
    const sill = bottom + trim;
    const head = top - trim;
    // Outer faces sit a few millimetres inside the wall so they never share a
    // plane with the wall's cut-out faces (that flickers as the camera moves).
    const bury = 3;
    const frame = [
      box(
        "frame-start",
        "window",
        project(start + trim / 2 - bury / 2, 0, centerHeight),
        { x: trim + bury, y: height + 2 * bury, z: depth },
      ),
      box(
        "frame-end",
        "window",
        project(end - trim / 2 + bury / 2, 0, centerHeight),
        { x: trim + bury, y: height + 2 * bury, z: depth },
      ),
      box(
        "frame-sill",
        "window",
        project(middle, 0, bottom + trim / 2 - bury / 2),
        { x: b - a, y: trim + bury, z: depth },
      ),
      box(
        "frame-head",
        "window",
        project(middle, 0, top - trim / 2 + bury / 2),
        { x: b - a, y: trim + bury, z: depth },
      ),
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
    if (bay || opening.windowStyle === "french" || width >= 1000)
      frame.push(
        box("mullion", "window", project(middle, bay, centerHeight), {
          x: trim,
          y: height,
          z: depth,
        }),
      );
    if (!bay) {
      // Light casing around the opening and a sill board that stands proud of
      // both wall faces, so the window reads as fitted into the wall.
      const casing = Math.min(56, width / 8, height / 8);
      const proud = wallThickness + 30;
      frame.push(
        box(
          "casing-start",
          "wall",
          project(start - casing / 2 + bury / 2, 0, centerHeight),
          { x: casing + bury, y: height + 2 * casing, z: proud },
        ),
        box(
          "casing-end",
          "wall",
          project(end + casing / 2 - bury / 2, 0, centerHeight),
          { x: casing + bury, y: height + 2 * casing, z: proud },
        ),
        box(
          "casing-head",
          "wall",
          project(middle, 0, top + casing / 2 - bury / 2),
          { x: width, y: casing + bury, z: proud },
        ),
        box(
          "casing-sill",
          "wall",
          project(middle, 0, bottom - casing / 2 + bury / 2),
          { x: width + 2 * casing, y: casing + bury, z: wallThickness + 90 },
        ),
      );
      // Venetian blind, half lowered, on the room side of the glass.
      const glassHeight = head - sill;
      if (glassHeight >= 500 && b - a >= 300) {
        const roomSide = entersRoom(1) && !entersRoom(-1) ? 1 : -1;
        const across = roomSide * (depth / 2 + 26);
        const lowered = glassHeight * 0.45;
        const bottomOfBlind = head - lowered;
        frame.push(
          box("blind-rail", "wall", project(middle, across, head - 14), {
            x: b - a,
            y: 28,
            z: 40,
          }),
        );
        // One panel: the viewer paints the slats as a mip-mapped texture, which
        // stays stable at distance where 7 mm geometry slats would shimmer.
        const panel = lowered - 28;
        if (panel > 40)
          frame.push(
            box(
              "blind",
              "wall",
              project(middle, across, head - 28 - panel / 2),
              { x: b - a - 12, y: panel, z: 30 },
            ),
          );
        frame.push(
          box("blind-bar", "wall", project(middle, across, bottomOfBlind), {
            x: b - a,
            y: 14,
            z: 34,
          }),
        );
      }
    }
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
  // Architrave: two jambs and a head that stand a little proud of the wall
  // faces, so the door reads as a fitted door set instead of a loose slab.
  const jamb = Math.min(48, width / 8);
  const frameDepth = wallThickness + 20;
  const bury = 3; // keep outer faces off the wall's cut-out faces (no z-fighting)
  const doorFrame = [
    box(
      "frame-start",
      "door",
      project(start + jamb / 2 - bury / 2, 0, centerHeight),
      { x: jamb + bury, y: height, z: frameDepth },
    ),
    box(
      "frame-end",
      "door",
      project(end - jamb / 2 + bury / 2, 0, centerHeight),
      { x: jamb + bury, y: height, z: frameDepth },
    ),
    box(
      "frame-head",
      "door",
      project(middle, 0, top - jamb / 2 + bury / 2),
      { x: width, y: jamb + bury, z: frameDepth },
    ),
  ];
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

  // Doors are drawn closed, as in Coohom: each leaf fills the clear opening
  // between the jambs, flush in the wall plane, so the frame, leaf and handle
  // read as one fitted door. Hinge and swing stay in the plan symbol.
  const innerStart = start + jamb + clearance;
  const innerEnd = end - jamb - clearance;
  const gap = swing === "double" ? clearance : 0;
  const leafWidth =
    swing === "double"
      ? (innerEnd - innerStart - gap) / 2
      : swing === "sliding"
        ? (innerEnd - innerStart) * 0.5 + jamb
        : innerEnd - innerStart;
  const size = { x: leafWidth, y: leafHeight, z: depth };
  // `free` is the direction of the free (handle) edge along the wall.
  const placed: { part: string; center: number; free: 1 | -1 }[] = [];
  if (swing === "sliding")
    placed.push({ part: "leaf-end", center: innerEnd - leafWidth / 2, free: -1 });
  else {
    if (swing !== "right")
      placed.push({
        part: "leaf-start",
        center: swing === "double" ? innerStart + leafWidth / 2 : middle,
        free: 1,
      });
    if (swing !== "left")
      placed.push({
        part: "leaf-end",
        center: swing === "double" ? innerEnd - leafWidth / 2 : middle,
        free: -1,
      });
  }
  const leaves = placed.map(({ part, center }) =>
    box(part, "door", project(center, 0, centerHeight), size),
  );
  // A lever handle near the free edge of each leaf, 1 m above the floor.
  const reach = leafWidth / 2 - Math.min(70, leafWidth / 6);
  const handles =
    swing === "sliding"
      ? []
      : placed.map(({ center, free }) =>
          box(
            "handle",
            "window",
            project(
              center + free * reach,
              0,
              bottom + Math.min(1000, height / 2),
            ),
            { x: Math.min(130, leafWidth / 3), y: 24, z: depth + 56 },
          ),
        );
  return [...thresholds, ...doorFrame, ...leaves, ...handles];
}
