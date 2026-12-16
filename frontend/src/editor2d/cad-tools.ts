import {
  CAD_V3_LEVEL_DATUM,
  type CadEditableDraft,
  type Point,
  type Level,
} from "@scan-design/shared";

export type Segment = { a: Point; b: Point };
export type DrawTool =
  | "line"
  | "rectangle"
  | "arc"
  | "pair"
  | "door"
  | "window"
  | "opening"
  | "arch"
  | "column"
  | "beam"
  | "outdoor"
  | "partition";
const sub = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x;
const at = (a: Point, d: Point, t: number) => ({
  x: a.x + d.x * t,
  y: a.y + d.y * t,
});
const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export function projection(p: Point, { a, b }: Segment) {
  const v = sub(b, a),
    length = dist(a, b);
  if (!length) return;
  const d = { x: v.x / length, y: v.y / length };
  const station = Math.min(length, Math.max(0, dot(sub(p, a), d)));
  const point = at(a, d, station);
  return { point, station, length, d, distance: dist(p, point) };
}

export function snapPoint(p: Point, lines: readonly Segment[], radius: number) {
  const near = [];
  for (const line of lines) {
    const hit = projection(p, line);
    if (hit && hit.distance <= radius) near.push({ ...hit, line });
  }
  near.sort((a, b) => a.distance - b.distance);
  let best = radius,
    point: Point | undefined;
  const targets = near.slice(0, 24);
  for (const { line, length, d } of targets) {
    for (const v of [line.a, line.b]) {
      if (dist(v, p) <= best) {
        best = dist(v, p);
        point = v;
      }
    }
    for (const other of targets) {
      const det = cross(d, other.d);
      if (Math.abs(det) < 0.01) continue;
      const t = cross(sub(other.line.a, line.a), other.d) / det;
      const v = at(line.a, d, t);
      if (
        t >= 0 &&
        t <= length &&
        dist(v, p) <= best &&
        projection(v, other.line)!.distance < 0.01
      ) {
        best = dist(v, p);
        point = v;
      }
    }
  }
  return point ?? near[0]?.point;
}

export function pairedWall(
  p: Point,
  lines: readonly Segment[],
  radius: number,
) {
  const near = lines
    .flatMap((line) => {
      const hit = projection(p, line);
      return hit && hit.distance <= 400 + radius ? [{ line, ...hit }] : [];
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 48);
  let best = Infinity,
    result: (Segment & { width: number }) | undefined;
  for (const [i, first] of near.entries()) {
    const {
      line: { a },
      d,
      length,
    } = first;
    for (const second of near.slice(i + 1)) {
      if (Math.abs(cross(d, second.d)) > 0.005) continue;
      const v = sub(second.line.a, a),
        w = sub(second.line.b, a);
      const shift = cross(d, v),
        width = Math.abs(shift);
      if (width < 75 || width > 400 || Math.abs(cross(d, w) - shift) > 6)
        continue;
      const lo = Math.max(0, Math.min(dot(d, v), dot(d, w))),
        hi = Math.min(length, Math.max(dot(d, v), dot(d, w)));
      if (hi - lo < Math.max(160, 1.5 * width)) continue;
      const center = at(a, { x: -d.y, y: d.x }, shift / 2);
      const candidate = {
        a: at(center, d, lo),
        b: at(center, d, hi),
        width: Math.round(width * 100) / 100,
      };
      const distance = projection(p, candidate)!.distance;
      if (distance > width / 2 + radius || distance >= best) continue;
      best = distance;
      result = candidate;
    }
  }
  if (!result) return;
  const { a, b, width } = result;
  const direction = projection(a, result)!.d;
  // At a corner the two paired spans stop at the inner faces. Extend each
  // centreline by half the measured return width to share the same node.
  function joint(point: Point, sign: number) {
    const sides = lines.flatMap((line) => {
      const hit = projection(point, line);
      if (!hit || hit.distance > 460 || Math.abs(dot(direction, hit.d)) > 0.005)
        return [];
      const v = dot(sub(line.a, point), direction) * sign;
      const sideA = cross(direction, sub(line.a, point)),
        sideB = cross(direction, sub(line.b, point));
      return [{ v, lo: Math.min(sideA, sideB), hi: Math.max(sideA, sideB) }];
    });
    for (const inner of sides) {
      if (Math.abs(inner.v) > 6) continue;
      for (const outer of sides) {
        const spacing = outer.v - inner.v;
        if (
          spacing < 75 ||
          spacing > 400 ||
          Math.min(outer.hi, inner.hi) - Math.max(outer.lo, inner.lo) < 160
        )
          continue;
        if (outer.lo <= -width / 2 + 6 && outer.hi >= width / 2 - 6)
          return at(point, direction, sign * (inner.v + spacing / 2));
      }
    }
    return point;
  }
  return { a: joint(a, -1), b: joint(b, 1), width };
}

export function nearestHost(
  p: Point,
  level: Pick<Level, "nodes" | "walls">,
  radius: number,
) {
  const nodes = new Map(level.nodes.map((n) => [n.id, n]));
  return level.walls
    .flatMap((w) => {
      const a = nodes.get(w.startNodeId),
        b = nodes.get(w.endNodeId);
      if (!a || !b) return [];
      const hit = projection(p, { a, b });
      return hit && hit.distance <= radius + w.thicknessMm / 2
        ? [{ ...hit, wall: w }]
        : [];
    })
    .sort((a, b) => a.distance - b.distance)[0];
}

// The canonical graph stores straight walls. Sample a three-point arc to a
// bounded chord error, retaining the exact endpoints.
export function arcPoints(a: Point, b: Point, through: Point) {
  const u = sub(b, a),
    v = sub(through, a),
    den = 2 * cross(u, v);
  if (Math.abs(den) < 1 || dist(a, b) < 10) return [];
  const center = {
    x: a.x + (v.y * dot(u, u) - u.y * dot(v, v)) / den,
    y: a.y + (u.x * dot(v, v) - v.x * dot(u, u)) / den,
  };
  const angle = (p: Point) => Math.atan2(p.y - center.y, p.x - center.x);
  const tau = Math.PI * 2,
    base = angle(a);
  const delta = (p: Point) => (angle(p) - base + tau) % tau;
  const sweep = delta(through) <= delta(b) ? delta(b) : delta(b) - tau;
  const r = dist(a, center);
  if (!Number.isFinite(r) || r * Math.abs(sweep) > 100000) return [];
  const n = Math.min(
    64,
    Math.max(
      2,
      Math.ceil(
        Math.abs(sweep) / Math.max(0.01, 2 * Math.acos(Math.max(0, 1 - 5 / r))),
      ),
    ),
  );
  return [
    a,
    ...Array.from({ length: n - 1 }, (_, i) => {
      const t = base + (sweep * (i + 1)) / n;
      return { x: center.x + r * Math.cos(t), y: center.y + r * Math.sin(t) };
    }),
    b,
  ];
}

// Read-only adapter for manual traces. These dimensions never enter an extraction trace.
export function tracePreview(level: Level): CadEditableDraft {
  const range = (bottomMm: number, topMm: number) => ({
    status: "user_confirmed" as const,
    datum: CAD_V3_LEVEL_DATUM,
    confirmationId: "preview_only",
    sourceRefs: [],
    bottomMm,
    topMm,
  });
  return {
    schemaVersion: 1,
    frame: "absolute_wcs_mm",
    units: "mm",
    level: {
      id: level.id,
      name: level.name,
      index: 0,
      elevationMm: 0,
      ceilingHeightMm: level.ceilingHeightMm,
      nodes: level.nodes,
      walls: level.walls,
      rooms: level.rooms.map((r) => ({ ...r, holes: r.holes ?? [] })),
      openings: level.openings.map(({ heightMm, sillHeightMm, ...o }) => ({
        ...o,
        vertical: range(sillHeightMm, sillHeightMm + heightMm),
      })),
      structural: level.structural.map(({ elevation, ...s }) => ({
        ...s,
        vertical: range(elevation.bottomMm, elevation.topMm),
      })),
    },
  };
}

// Two transverse jambs must actually span the host thickness. A longitudinal
// symbol or a nearby furniture edge cannot set the aperture width on its own.
export function jambSpan(
  host: NonNullable<ReturnType<typeof nearestHost>>,
  lines: readonly Segment[],
) {
  const { d, point, station, length, wall } = host;
  const half = wall.thicknessMm / 2;
  let left = -Infinity,
    right = Infinity;
  for (const line of lines) {
    const a = sub(line.a, point),
      b = sub(line.b, point);
    if (Math.abs(dot(a, d) - dot(b, d)) > 6) continue;
    const x = cross(a, d),
      y = cross(b, d);
    if (
      Math.abs(Math.min(x, y) + half) > 6 ||
      Math.abs(Math.max(x, y) - half) > 6
    )
      continue;
    const t = station + dot(a, d);
    if (t < 0 || t > length) continue;
    if (t <= station) left = Math.max(left, t);
    else right = Math.min(right, t);
  }
  const widthMm = right - left;
  if (widthMm >= 350 && widthMm <= 3000) return { offsetMm: left, widthMm };
}
