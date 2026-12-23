import type { SceneMesh, SceneModel } from "@scan-design/shared/contracts";
import { isColumnSurface } from "@scan-design/shared/scene";
import type { Renovation } from "./config";

/** World metres on the floor plane: [x, z]. */
type P = readonly [number, number];
export interface Placement {
  at: P;
  /** Unit direction the worker faces. */
  facing: P;
  floor: number;
  bucket?: P;
}
/** Body radius of the miniature worker, with a little room to move. */
const BODY = 0.26;
const BUCKET_RADIUS = 0.16;
const WORKER_TOP = 1.3;
/** Angles for reaching a narrow strip beside a column, door or corner. */
const ANGLES = [20, -20, 40, -40, 60, -60].map((deg) => (deg * Math.PI) / 180);

const corners = (m: SceneMesh) => {
  if (m.geometry === "surface")
    return m.outer.map((p) => [p.x / 1000, p.y / 1000, p.z / 1000] as const);
  const a = (m.yawDeg * Math.PI) / 180;
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].flatMap(([i, j]) => {
    const x = (i! * m.size.x) / 2000,
      z = (j! * m.size.z) / 2000;
    return [-1, 1].map(
      (k) =>
        [
          m.center.x / 1000 + x * Math.cos(a) + z * Math.sin(a),
          m.center.y / 1000 + (k * m.size.y) / 2000,
          m.center.z / 1000 - x * Math.sin(a) + z * Math.cos(a),
        ] as const,
    );
  });
};
function inside([x, y]: P, ring: readonly P[]) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i]!,
      [bx, by] = ring[j]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax)
      hit = !hit;
  }
  return hit;
}
function edgeDistance([x, y]: P, ring: readonly P[]) {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j]!,
      dx = ring[i]![0] - ax,
      dy = ring[i]![1] - ay;
    const t = Math.max(
      0,
      Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)),
    );
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return best;
}

export function targets(mesh: SceneMesh, { levelId, target }: Renovation) {
  const m = mesh.metadata;
  return (
    m.levelId === levelId &&
    ("roomId" in target
      ? m.kind === "floor" && m.id === target.roomId
      : "columnId" in target
        ? isColumnSurface(mesh) && m.id === target.columnId
        : m.kind === "wall" &&
          m.id === target.wallId &&
          // Wall tips can share the finish, so they change along with the face.
          (m.side === target.side || m.side === "end") &&
          mesh.material !== "skirting")
  );
}

interface Upright {
  n: P;
  along: P;
  outer: P[];
  holes: P[][];
  off: number;
  from: number;
  to: number;
}
const sameWay = (a: Upright, b: Upright) =>
  a.n[0] * b.n[0] + a.n[1] * b.n[1] > 0.99;
/** The standing faces of a mesh, each in its own (along, height) coordinates. */
function uprights(m: SceneMesh): Upright[] {
  type P3 = readonly [number, number, number];
  const face = (n: P, a: P3, rings: readonly (readonly P3[])[]): Upright => {
    const along: P = [n[1], -n[0]];
    const [outer, ...holes] = rings.map((ring) =>
      ring.map((p): P => [p[0] * along[0] + p[2] * along[1], p[1]]),
    ) as [P[], ...P[][]];
    return {
      n,
      along,
      outer,
      holes,
      off: a[0] * n[0] + a[2] * n[1],
      from: Math.min(...outer.map((p) => p[0])),
      to: Math.max(...outer.map((p) => p[0])),
    };
  };
  if (m.geometry === "box") {
    const all = corners(m);
    const cx = m.center.x / 1000,
      cz = m.center.z / 1000;
    return [0, 1, 2, 3].flatMap((i) => {
      const j = (i + 1) % 4;
      const a = all[i * 2]!,
        b = all[j * 2]!;
      const nx = (a[0] + b[0]) / 2 - cx,
        nz = (a[2] + b[2]) / 2 - cz;
      const l = Math.hypot(nx, nz);
      return l
        ? [face([nx / l, nz / l], a, [[a, b, all[j * 2 + 1]!, all[i * 2 + 1]!]])]
        : [];
    });
  }
  const rings = [m.outer, ...(m.holes ?? [])].map((ring) =>
    ring.map((p): P3 => [p.x / 1000, p.y / 1000, p.z / 1000]),
  );
  const [a, b, c] = m.triangles.slice(0, 3).map((i) => rings.flat()[i]) as [
    P3,
    P3,
    P3,
  ];
  const u = b.map((v, i) => v - a[i]!),
    v = c.map((q, i) => q - a[i]!);
  const nx = u[1]! * v[2]! - u[2]! * v[1]!,
    ny = u[2]! * v[0]! - u[0]! * v[2]!,
    nz = u[0]! * v[1]! - u[1]! * v[0]!;
  const l = Math.hypot(nx, nz);
  return l > Math.abs(ny) ? [face([nx / l, nz / l], a, rings)] : [];
}

/**
 * Finds a clear, grounded spot inside a room. Returns undefined when the worker
 * would not fit; the finish then simply appears.
 * @param eye camera position and view direction. Someone walking through the home
 *   should see the worker, but not have it in their face.
 */
export function placeWorker(
  model: SceneModel,
  work: Renovation,
  reach: number,
  eye?: { x: number; y: number; z: number; dx?: number; dz?: number },
  furniture: readonly { x: number; y: number }[][] = [],
): Placement | undefined {
  const floor =
    (model.levels.find((l) => l.id === work.levelId)?.elevationMm ?? 0) / 1000;
  const own = model.meshes.filter((m) => m.metadata.levelId === work.levelId);
  const rooms = own.flatMap((m) =>
    m.metadata.kind === "floor" && m.geometry === "surface"
      ? [
          {
            id: m.metadata.id,
            rings: [m.outer, ...(m.holes ?? [])].map((ring) =>
              ring.map((p): P => [p.x / 1000, p.z / 1000]),
            ),
          },
        ]
      : [],
  );
  const obstacles = furniture.map((ring) =>
      ring.map((p): P => [p.x / 1000, p.y / 1000]),
    ),
    doors: P[][] = [];
  for (const m of own) {
    const { kind } = m.metadata;
    if (kind !== "column" && kind !== "fixture" && kind !== "opening") continue;
    // Tilted columns and round caps would block too much as a bounding box.
    if (
      kind !== "opening" &&
      (m.geometry === "box"
        ? (m.center.y - m.size.y / 2) / 1000 - floor < WORKER_TOP
        : m.outer.every((p) => p.y === m.outer[0]!.y) &&
          m.outer[0]!.y / 1000 - floor < WORKER_TOP)
    ) {
      obstacles.push(
        m.geometry === "box"
          ? corners(m)
              .filter((_, i) => i % 2 === 0)
              .map((p): P => [p[0], p[2]])
          : m.outer.map((p): P => [p.x / 1000, p.z / 1000]),
      );
      continue;
    }
    const points = corners(m);
    const bottom = Math.min(...points.map((p) => p[1])) - floor;
    if (bottom > WORKER_TOP || (kind === "opening" && bottom > 0.15)) continue;
    const xs = points.map((p) => p[0]),
      zs = points.map((p) => p[2]);
    // Faces are thin or slanted, so a bounding footprint is the safe test.
    const x0 = Math.min(...xs),
      x1 = Math.max(...xs),
      z0 = Math.min(...zs),
      z1 = Math.max(...zs);
    const box: P[] = [
      [x0, z0],
      [x1, z0],
      [x1, z1],
      [x0, z1],
    ];
    (kind === "opening" ? doors : obstacles).push(box);
  }
  /** Free radius around a point, or 0 outside every room. */
  function clearance(p: P, roomId?: string) {
    const room = rooms.find(
      (r) =>
        (!roomId || r.id === roomId) &&
        inside(p, r.rings[0]!) &&
        !r.rings.slice(1).some((hole) => inside(p, hole)),
    );
    if (!room || obstacles.some((o) => inside(p, o))) return 0;
    return Math.min(
      ...room.rings.map((r) => edgeDistance(p, r)),
      ...obstacles.map((o) => edgeDistance(p, o)),
    );
  }
  const byDoor = (p: P) =>
    doors.some((d) => inside(p, d) || edgeDistance(p, d) < 0.45);
  const walking = !!eye && eye.y - floor < 2.2 && eye.y > floor;
  const byEye = ([x, z]: P) =>
    walking && Math.hypot(eye.x - x, eye.z - z) < 0.8;
  /** Prefers spots a walking viewer looks at, about 2.6 m away to fit the frame. */
  const seen = ([x, z]: P) => {
    if (!walking || eye.dx === undefined || eye.dz === undefined) return 0;
    const [a, b] = [x - eye.x, z - eye.z];
    const far = Math.hypot(a, b);
    const ahead =
      (a * eye.dx + b * eye.dz) / (far * Math.hypot(eye.dx, eye.dz) || 1);
    return far > 1.4 && ahead > 0.88
      ? 50 - 8 * Math.abs(far - 2.6) - 150 * (1 - ahead)
      : 0;
  };
  const rank = (p: P) => seen(p) - (byDoor(p) ? 100 : 0);

  if (!("roomId" in work.target)) {
    const onWall = "wallId" in work.target;
    let spans = own.flatMap((m) =>
      targets(m, work) &&
      !(m.metadata.kind === "wall" && m.metadata.side === "end")
        ? uprights(m)
        : [],
    );
    if (onWall) {
      // Leave out short returns, such as a step between two thicknesses.
      const main = spans.reduce(
        (x, y) => (!x || y.to - y.from > x.to - x.from ? y : x),
        spans[0],
      );
      spans = spans.filter((q) => sameWay(q, main!));
    }
    /** The best spot straight in front, or at an angle to a narrow strip. */
    const search = (angles: readonly number[], narrow: boolean) => {
      let best: (Placement & { score: number }) | undefined;
      for (const s of spans) {
        const flush = spans.filter(
          (q) => sameWay(q, s) && (onWall || Math.abs(q.off - s.off) < 0.02),
        );
        const middle =
          (Math.min(...flush.map((q) => q.from)) +
            Math.max(...flush.map((q) => q.to))) /
          2;
        const aims: number[] = [];
        for (let u = s.from + 0.1; u < s.to; u += 0.1) aims.push(u);
        if (narrow) {
          // Middle of every strip between corners, doors and windows.
          const edges = [...s.outer, ...s.holes.flat()]
            .map((q) => q[0])
            .sort((x, y) => x - y);
          for (let i = 1; i < edges.length; i++)
            if (edges[i]! - edges[i - 1]! > 0.01)
              aims.push((edges[i]! + edges[i - 1]!) / 2);
        }
        for (const u of aims) {
          // The tool needs solid wall in front of it, not a door or window.
          const solid = [0.75, 1.05].every((h) =>
            flush.some(
              (q) =>
                inside([u, floor + h], q.outer) &&
                !q.holes.some((hole) => inside([u, floor + h], hole)),
            ),
          );
          if (!solid) continue;
          for (const angle of angles) {
            const cos = Math.cos(angle),
              sin = Math.sin(angle);
            const out: P = [
              s.n[0] * cos + s.along[0] * sin,
              s.n[1] * cos + s.along[1] * sin,
            ];
            const at: P = [
              s.along[0] * u + s.n[0] * s.off + out[0] * reach,
              s.along[1] * u + s.n[1] * s.off + out[1] * reach,
            ];
            if (clearance(at) < BODY || byEye(at)) continue;
            const score = rank(at) - Math.abs(u - middle) - Math.abs(angle);
            if (best && score <= best.score) continue;
            const bucket = [-0.42, 0.42]
              .map((side): P => [
                at[0] + out[1] * side - out[0] * reach * 0.25,
                at[1] - out[0] * side - out[1] * reach * 0.25,
              ])
              .find((q) => clearance(q) > BUCKET_RADIUS);
            best = {
              at,
              facing: [-out[0], -out[1]],
              floor,
              score,
              ...(bucket ? { bucket } : {}),
            };
          }
        }
      }
      return best;
    };
    return search([0], false) ?? search([0, ...ANGLES], true);
  }

  const { roomId } = work.target;
  // A room can also own small floor pieces, such as the threshold of an opening.
  const size = (ring: readonly P[]) => {
    const [x, z] = [0, 1].map((i) => ring.map((p) => p[i]!)) as [
      number[],
      number[],
    ];
    return (
      (Math.max(...x) - Math.min(...x)) * (Math.max(...z) - Math.min(...z))
    );
  };
  const room = rooms
    .filter((r) => r.id === roomId)
    .sort((a, b) => size(b.rings[0]!) - size(a.rings[0]!))[0];
  if (!room) return;
  const xs = room.rings[0]!.map((p) => p[0]),
    zs = room.rings[0]!.map((p) => p[1]);
  const x0 = Math.min(...xs),
    z0 = Math.min(...zs),
    w = Math.max(...xs) - x0,
    d = Math.max(...zs) - z0;
  const step = Math.max(0.1, Math.sqrt((w * d) / 400));
  let best: { at: P; score: number } | undefined;
  for (let x = x0 + step / 2; x < x0 + w; x += step)
    for (let z = z0 + step / 2; z < z0 + d; z += step) {
      const at: P = [x, z];
      const free = clearance(at, roomId);
      if (free < BODY + 0.05 || byEye(at)) continue;
      const score = rank(at) + Math.min(free, 1.2);
      if (!best || score > best.score) best = { at, score };
    }
  if (!best) return;
  const { at } = best;
  // Face the longest clear run, so the finish spreads away from the worker.
  let facing: P = [0, 1],
    longest = -1;
  for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI) / 8;
    const dir: P = [Math.sin(a), Math.cos(a)];
    let run = 0;
    while (
      run < 8 &&
      clearance([at[0] + dir[0] * run, at[1] + dir[1] * run], roomId) > 0.05
    )
      run += 0.15;
    if (run > longest + 0.01) [facing, longest] = [dir, run];
  }
  return longest < reach ? undefined : { at, facing, floor };
}
