import type {
  FloorplanDocument,
  Level,
  PlanFixture,
  Point,
} from "../contracts/floorplan.js";
import { detectRooms } from "./rooms.js";
import { strictlyInside } from "./math.js";

export function starterPlan(
  starter: "rectangle" | "one-bedroom",
): FloorplanDocument {
  const home = starter === "one-bedroom";
  const coords = home
    ? [
        [0, 0],
        [4400, 0],
        [8000, 0],
        [8000, 2200],
        [8000, 6000],
        [4400, 6000],
        [0, 6000],
        [0, 3600],
        [4400, 3600],
        [4400, 2200],
      ]
    : [
        [0, 0],
        [8000, 0],
        [8000, 6000],
        [0, 6000],
      ];
  const edges = home
    ? [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 4],
        [4, 5],
        [5, 6],
        [6, 7],
        [7, 0],
        [1, 9],
        [9, 8],
        [8, 5],
        [7, 8],
        [9, 3],
      ]
    : [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 0],
      ];
  const level: Level = {
    id: "level_ground",
    index: 0,
    name: "Ground floor",
    ceilingHeightMm: 2700,
    elevationMm: 0,
    nodes: coords.map(([x, y], i) => ({ x: x!, y: y!, id: "node_" + i })),
    walls: edges.map(([a, b], i) => ({
      id: "wall_" + i,
      startNodeId: "node_" + a,
      endNodeId: "node_" + b,
      source: { kind: "draw" },
      loadBearing: null,
      thicknessMm: i < 8 ? 200 : 120,
    })),
    structural: [],
    rooms: [],
    openings: home
      ? [
          [0, 950],
          [8, 650],
          [9, 250],
          [11, 1650],
          [3, 1050],
          [5, 1100],
          [7, 950],
          [1, 1100],
        ].map(([wall, offset], i) => ({
          id: "open_" + i,
          wallId: "wall_" + wall,
          offsetMm: offset!,
          widthMm: i === 3 ? 1400 : i < 4 ? 850 : 1500,
          kind: i === 3 ? "opening" : i < 4 ? "door" : "window",
          heightMm: i < 4 ? 2100 : 1200,
          sillHeightMm: i < 4 ? 0 : 900,
        }))
      : [],
  };
  level.rooms = detectRooms(level);
  if (home)
    for (const room of level.rooms) {
      const p = room.polygon;
      const x = p.reduce((sum, v) => sum + v.x, 0) / p.length,
        y = p.reduce((sum, v) => sum + v.y, 0) / p.length;
      room.type =
        x < 4400
          ? y < 3600
            ? "living"
            : "kitchen"
          : y < 2200
            ? "bathroom"
            : "bedroom";
      room.label = room.type[0]!.toUpperCase() + room.type.slice(1);
    }
  return { schemaVersion: 1, units: "mm", levels: [level] };
}
export function fixturePoint(f: PlanFixture, x: number, y: number) {
  const a = (f.rotationDeg * Math.PI) / 180;
  return {
    x: f.center.x + x * Math.cos(a) - y * Math.sin(a),
    y: f.center.y + y * Math.cos(a) + x * Math.sin(a),
  };
}
export function footprint(f: PlanFixture) {
  if (f.kind === "round")
    return Array.from({ length: 32 }, (_, i) =>
      fixturePoint(
        f,
        (f.widthMm * Math.cos((i * Math.PI) / 16)) / 2,
        (f.widthMm * Math.sin((i * Math.PI) / 16)) / 2,
      ),
    );
  const w = f.widthMm / 2,
    d = f.depthMm / 2;
  return [
    fixturePoint(f, -w, -d),
    fixturePoint(f, w, -d),
    fixturePoint(f, w, d),
    fixturePoint(f, -w, d),
  ];
}
/** True when an edge of the ring touches or enters the fixture's rectangle. */
export function boxTouches(f: PlanFixture, other: Point[]) {
  const local = other.map((p) =>
    fixturePoint(
      { ...f, center: { x: 0, y: 0 }, rotationDeg: -f.rotationDeg },
      p.x - f.center.x,
      p.y - f.center.y,
    ),
  );
  return local.some((p, i) => {
    const q = local[(i + 1) % local.length]!;
    let lo = 0,
      hi = 1;
    for (const axis of ["x", "y"] as const) {
      const half = (axis === "x" ? f.widthMm : f.depthMm) / 2;
      const v = q[axis] - p[axis];
      if (!v) {
        if (Math.abs(p[axis]) > half) return false;
        continue;
      }
      const u = (-half - p[axis]) / v,
        t = (half - p[axis]) / v;
      lo = Math.max(lo, Math.min(u, t));
      hi = Math.min(hi, Math.max(u, t));
    }
    return lo <= hi;
  });
}
export function floorHost(level: Level, f: PlanFixture) {
  const intersects = (other: Point[]) => boxTouches(f, other);
  if (
    level.fixtures?.some(
      (g) =>
        g.kind === "void" &&
        g.id !== f.id &&
        (intersects(footprint(g)) || strictlyInside(f.center, footprint(g))),
    )
  )
    return;
  return level.rooms.find(
    (r) =>
      strictlyInside(f.center, r.polygon) &&
      !intersects(r.polygon) &&
      !r.holes?.some((h) => strictlyInside(f.center, h) || intersects(h)),
  );
}
export function stairParts(f: PlanFixture) {
  const w = f.widthMm,
    d = f.depthMm;
  const result: { x: number; y: number; w: number; d: number; h: number }[] =
    [];
  const add = (
    x: number,
    y: number,
    width: number,
    depth: number,
    ratio: number,
  ) =>
    result.push({
      x: x - w / 2,
      y: y - d / 2,
      w: width,
      d: depth,
      h: ratio * f.heightMm,
    });
  if (f.kind === "l-stair" || f.kind === "u-stair") {
    const u = f.kind === "u-stair",
      run = u ? Math.min(w / 2, d / 2) : Math.min(w, d) / 3;
    const t = (d - run) / 8;
    for (let i = 0; i < 8; i++) {
      add(run / 2, (i + 0.5) * t, run, t, (i + 1) / 17);
      if (u) add(w - run / 2, d - run - (i + 0.5) * t, run, t, (10 + i) / 17);
      else
        add(
          run + ((i + 0.5) * (w - run)) / 8,
          d - run / 2,
          (w - run) / 8,
          run,
          (10 + i) / 17,
        );
    }
    add(u ? w / 2 : run / 2, d - run / 2, u ? w : run, run, 9 / 17);
  } else if (f.kind === "straight" || f.kind === "steps") {
    const n = f.kind === "steps" ? 3 : 16;
    for (let i = 0; i < n; i++)
      add(w / 2, ((i + 0.5) * d) / n, w, d / n, (i + 1) / n);
  }
  return result;
}
