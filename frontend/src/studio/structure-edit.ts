import type { CadEditableDraft, Level, Point } from "@scan-design/shared";
import type { Segment } from "../editor2d/cad-tools";
import { arcThrough, findArcs } from "@scan-design/shared/geometry";

/**
 * Columns, beams and fixtures are edited as boxes: move them by their
 * footprint, stretch them from corner/edge handles, and snap their *faces*
 * (not their centres) to wall faces, CAD linework and other structures, so a
 * column corner can sit flush in a wall corner.
 */
export type Box = {
  center: Point;
  widthMm: number;
  depthMm: number;
  rotationDeg: number;
  /** Round columns stay circular while stretching. */
  round?: boolean;
};
export type BeamLine = { a: Point; b: Point; widthMm: number };
/** Outdoor areas: a free polygon edited by its corners. */
/** A curved wall: a chain of short chords edited as one wall. */
export type ArcShape = {
  nodeIds: string[];
  wallIds: string[];
  points: Point[];
  thicknessMm: number;
};
export type Shape =
  | { box: Box }
  | { line: BeamLine }
  | { poly: Point[] }
  | { arc: ArcShape };
export type Handle =
  | "n"
  | "s"
  | "e"
  | "w"
  | "ne"
  | "nw"
  | "se"
  | "sw"
  | "a"
  | "b"
  | "rot"
  | "mid"
  | "t"
  | `v${number}`;
/** A straight face that box edges may align with: `at` along an axis, spanning `from..to` on the other. */
export type Face = { axis: "x" | "y"; at: number; from: number; to: number };
export type Guide = { a: Point; b: Point };

type DraftLevel = CadEditableDraft["level"];
const MIN = 50;
const rad = (deg: number) => (deg * Math.PI) / 180;

export function shapeOf(
  l: Level,
  id: string | undefined,
  cad?: DraftLevel,
): Shape | undefined {
  if (!id) return;
  const area = l.outdoorAreas?.find((x) => x.id === id);
  if (area) return { poly: area.polygon };
  const arc = arcOf(l, id);
  if (arc) return { arc };
  const f = l.fixtures?.find((x) => x.id === id);
  if (f)
    return {
      box: {
        center: f.center,
        widthMm: f.widthMm,
        depthMm: f.depthMm,
        rotationDeg: f.rotationDeg,
        ...(f.kind === "round" ? { round: true } : {}),
      },
    };
  const s = (cad?.structural ?? l.structural).find((x) => x.id === id);
  if (!s || s.status === "dismissed") return;
  const g = s.geometry;
  if (g.shape === "rect")
    return {
      box: {
        center: g.center,
        widthMm: g.widthMm,
        depthMm: g.depthMm,
        rotationDeg: g.rotationDeg,
      },
    };
  if (g.shape === "segment")
    return { line: { a: g.a, b: g.b, widthMm: g.widthMm } };
  return;
}

function axes(rotationDeg: number) {
  const r = rad(rotationDeg);
  return {
    ex: { x: Math.cos(r), y: Math.sin(r) },
    ey: { x: -Math.sin(r), y: Math.cos(r) },
  };
}
export function corners(b: Box): Point[] {
  const { ex, ey } = axes(b.rotationDeg);
  const w = b.widthMm / 2,
    d = b.depthMm / 2;
  return [
    [-w, -d],
    [w, -d],
    [w, d],
    [-w, d],
  ].map(([u, v]) => ({
    x: b.center.x + ex.x * u! + ey.x * v!,
    y: b.center.y + ex.y * u! + ey.y * v!,
  }));
}

/**
 * Handle positions in plan millimetres. `rotateOffsetMm` places a rotate grip
 * that far beyond the box's top edge (non-round boxes only).
 */
export function handles(
  shape: Shape,
  rotateOffsetMm?: number,
): { key: Handle; at: Point }[] {
  if ("poly" in shape)
    return shape.poly.map((at, i) => ({ key: `v${i}` as const, at }));
  if ("arc" in shape) {
    const info = arcInfo(shape.arc.points);
    if (!info) return [];
    const out = unit(info.mid, info.center);
    const face = shape.arc.thicknessMm / 2;
    const at = (k: number) => ({
      x: info.mid.x + out.x * k,
      y: info.mid.y + out.y * k,
    });
    return [
      { key: "a", at: shape.arc.points[0]! },
      { key: "b", at: shape.arc.points.at(-1)! },
      { key: "mid", at: info.mid },
      { key: "t", at: at(face) },
      ...(rotateOffsetMm
        ? [{ key: "rot" as const, at: at(face + rotateOffsetMm) }]
        : []),
    ];
  }
  if ("line" in shape)
    return [
      { key: "a", at: shape.line.a },
      { key: "b", at: shape.line.b },
    ];
  const b = shape.box;
  const { ex, ey } = axes(b.rotationDeg);
  const w = b.widthMm / 2,
    d = b.depthMm / 2;
  const at = (u: number, v: number) => ({
    x: b.center.x + ex.x * u + ey.x * v,
    y: b.center.y + ex.y * u + ey.y * v,
  });
  const all: { key: Handle; at: Point }[] = [
    { key: "sw", at: at(-w, -d) },
    { key: "se", at: at(w, -d) },
    { key: "ne", at: at(w, d) },
    { key: "nw", at: at(-w, d) },
  ];
  if (!b.round)
    all.push(
      { key: "n", at: at(0, d) },
      { key: "s", at: at(0, -d) },
      { key: "e", at: at(w, 0) },
      { key: "w", at: at(-w, 0) },
    );
  if (!b.round && rotateOffsetMm)
    all.push({ key: "rot", at: at(0, d + rotateOffsetMm) });
  return all;
}

const axisAligned = (a: Point, b: Point) => {
  const dx = Math.abs(b.x - a.x),
    dy = Math.abs(b.y - a.y);
  return dy <= dx * 0.009 ? "h" : dx <= dy * 0.009 ? "v" : undefined;
};

/** Wall faces, CAD lines and other structure edges that boxes snap to. */
export function facesOf(
  l: Level,
  options: {
    cad?: DraftLevel | undefined;
    lines?: Segment[];
    skip?: string;
    skipWalls?: Set<string> | undefined;
  } = {},
): Face[] {
  const faces: Face[] = [];
  const nodes = new Map(l.nodes.map((n) => [n.id, n]));
  for (const w of l.walls) {
    if (options.skipWalls?.has(w.id)) continue;
    const a = nodes.get(w.startNodeId),
      b = nodes.get(w.endNodeId);
    if (!a || !b) continue;
    const kind = axisAligned(a, b),
      h = w.thicknessMm / 2;
    if (kind === "h") {
      const from = Math.min(a.x, b.x) - h,
        to = Math.max(a.x, b.x) + h,
        y = (a.y + b.y) / 2;
      faces.push(
        { axis: "y", at: y - h, from, to },
        { axis: "y", at: y + h, from, to },
        { axis: "x", at: from, from: y - h, to: y + h },
        { axis: "x", at: to, from: y - h, to: y + h },
      );
    } else if (kind === "v") {
      const from = Math.min(a.y, b.y) - h,
        to = Math.max(a.y, b.y) + h,
        x = (a.x + b.x) / 2;
      faces.push(
        { axis: "x", at: x - h, from, to },
        { axis: "x", at: x + h, from, to },
        { axis: "y", at: from, from: x - h, to: x + h },
        { axis: "y", at: to, from: x - h, to: x + h },
      );
    }
  }
  for (const s of options.lines ?? []) {
    const kind = axisAligned(s.a, s.b);
    if (kind === "h")
      faces.push({
        axis: "y",
        at: (s.a.y + s.b.y) / 2,
        from: Math.min(s.a.x, s.b.x),
        to: Math.max(s.a.x, s.b.x),
      });
    else if (kind === "v")
      faces.push({
        axis: "x",
        at: (s.a.x + s.b.x) / 2,
        from: Math.min(s.a.y, s.b.y),
        to: Math.max(s.a.y, s.b.y),
      });
  }
  const others: Box[] = [];
  for (const s of options.cad?.structural ?? l.structural)
    if (
      s.id !== options.skip &&
      s.status !== "dismissed" &&
      s.geometry.shape === "rect"
    )
      others.push(s.geometry);
  for (const f of l.fixtures ?? []) if (f.id !== options.skip) others.push(f);
  for (const o of others) {
    const ring = corners(o);
    for (let i = 0; i < 4; i++) {
      const a = ring[i]!,
        b = ring[(i + 1) % 4]!,
        kind = axisAligned(a, b);
      if (kind === "h")
        faces.push({
          axis: "y",
          at: a.y,
          from: Math.min(a.x, b.x),
          to: Math.max(a.x, b.x),
        });
      else if (kind === "v")
        faces.push({
          axis: "x",
          at: a.x,
          from: Math.min(a.y, b.y),
          to: Math.max(a.y, b.y),
        });
    }
  }
  return faces;
}

/**
 * World axis that a local box axis runs along, if the box is square to the
 * plan. Returns the world coordinate key and the sign mapping local→world.
 */
function worldAxis(v: Point): { key: "x" | "y"; sign: number } | undefined {
  if (Math.abs(Math.abs(v.x) - 1) < 1e-6) return { key: "x", sign: Math.sign(v.x) };
  if (Math.abs(Math.abs(v.y) - 1) < 1e-6) return { key: "y", sign: Math.sign(v.y) };
  return;
}

type Span = { lo: number; hi: number };
/**
 * Best snap for an edge line at world coordinate `value` on `key`, whose extent
 * along the other axis is `span`. Faces must overlap the span (with tolerance).
 */
function nearestFace(
  faces: Face[],
  key: "x" | "y",
  values: number[],
  span: Span,
  tol: number,
) {
  let best: { delta: number; face: Face } | undefined;
  for (const face of faces) {
    if (face.axis !== key) continue;
    if (face.to < span.lo - tol * 2 || face.from > span.hi + tol * 2) continue;
    for (const v of values) {
      const delta = face.at - v;
      if (Math.abs(delta) <= tol && (!best || Math.abs(delta) < Math.abs(best.delta)))
        best = { delta, face };
    }
  }
  return best;
}

function guide(face: Face, span: Span): Guide {
  const lo = Math.min(face.from, span.lo),
    hi = Math.max(face.to, span.hi);
  return face.axis === "x"
    ? { a: { x: face.at, y: lo }, b: { x: face.at, y: hi } }
    : { a: { x: lo, y: face.at }, b: { x: hi, y: face.at } };
}

function extent(b: Box) {
  const ring = corners(b);
  const xs = ring.map((p) => p.x),
    ys = ring.map((p) => p.y);
  return {
    x: { lo: Math.min(...xs), hi: Math.max(...xs) },
    y: { lo: Math.min(...ys), hi: Math.max(...ys) },
  };
}

/** Moves a box so that its nearest edges land on nearby faces (flush or corner-aligned). */
export function snapBox(
  box: Box,
  faces: Face[],
  tol: number,
): { box: Box; guides: Guide[] } {
  const e = extent(box);
  const guides: Guide[] = [];
  const center = { ...box.center };
  if (box.round || worldAxis(axes(box.rotationDeg).ex)) {
    const x = nearestFace(faces, "x", [e.x.lo, e.x.hi], e.y, tol);
    const y = nearestFace(faces, "y", [e.y.lo, e.y.hi], e.x, tol);
    if (x) center.x += x.delta;
    if (y) center.y += y.delta;
    const moved = extent({ ...box, center });
    if (x) guides.push(guide(x.face, moved.y));
    if (y) guides.push(guide(y.face, moved.x));
  }
  return { box: { ...box, center }, guides };
}

/** Stretches a box from one handle, keeping the opposite edges fixed. */
export function resizeBox(
  box: Box,
  handle: Handle,
  p: Point,
  faces: Face[],
  tol: number,
): { box: Box; guides: Guide[] } {
  const { ex, ey } = axes(box.rotationDeg);
  const rel = { x: p.x - box.center.x, y: p.y - box.center.y };
  let u = rel.x * ex.x + rel.y * ex.y,
    v = rel.x * ey.x + rel.y * ey.y;
  let l = -box.widthMm / 2,
    r = box.widthMm / 2,
    bottom = -box.depthMm / 2,
    top = box.depthMm / 2;
  const guides: Guide[] = [];
  const e = extent(box);
  // Snap the moving edge in world space when the box is square to the plan.
  const snapEdge = (local: number, axis: Point, span: Span) => {
    const world = worldAxis(axis);
    if (!world) return local;
    const origin = box.center[world.key];
    const hit = nearestFace(faces, world.key, [origin + world.sign * local], span, tol);
    if (!hit) return local;
    guides.push(guide(hit.face, span));
    return (hit.face.at - origin) * world.sign;
  };
  const xSpan = worldAxis(ex)?.key === "x" ? e.y : e.x,
    ySpan = worldAxis(ey)?.key === "y" ? e.x : e.y;
  if (handle.includes("e")) r = Math.max(l + MIN, snapEdge(u, ex, xSpan));
  if (handle.includes("w")) l = Math.min(r - MIN, snapEdge(u, ex, xSpan));
  if (handle.includes("n")) top = Math.max(bottom + MIN, snapEdge(v, ey, ySpan));
  if (handle.includes("s")) bottom = Math.min(top - MIN, snapEdge(v, ey, ySpan));
  if (box.round) {
    // Keep circles circular: the larger stretch wins, anchored at the opposite corner.
    const size = Math.max(r - l, top - bottom);
    if (handle.includes("e")) r = l + size;
    else l = r - size;
    if (handle.includes("n")) top = bottom + size;
    else bottom = top - size;
  }
  u = (l + r) / 2;
  v = (bottom + top) / 2;
  return {
    box: {
      ...box,
      center: {
        x: box.center.x + ex.x * u + ey.x * v,
        y: box.center.y + ex.y * u + ey.y * v,
      },
      widthMm: Math.round(r - l),
      depthMm: Math.round(top - bottom),
    },
    guides,
  };
}

/** Moves one beam end, snapping it orthogonally and to faces. */
export function moveBeamEnd(
  line: BeamLine,
  handle: "a" | "b",
  p: Point,
  faces: Face[],
  tol: number,
): { line: BeamLine; guides: Guide[] } {
  const fixed = handle === "a" ? line.b : line.a;
  const q = { ...p };
  if (Math.abs(q.x - fixed.x) < tol) q.x = fixed.x;
  if (Math.abs(q.y - fixed.y) < tol) q.y = fixed.y;
  const guides: Guide[] = [];
  const x = nearestFace(faces, "x", [q.x], { lo: q.y, hi: q.y }, tol);
  const y = nearestFace(faces, "y", [q.y], { lo: q.x, hi: q.x }, tol);
  if (x && q.x !== fixed.x) {
    q.x = x.face.at;
    guides.push(guide(x.face, { lo: q.y, hi: q.y }));
  }
  if (y && q.y !== fixed.y) {
    q.y = y.face.at;
    guides.push(guide(y.face, { lo: q.x, hi: q.x }));
  }
  return { line: { ...line, [handle]: q }, guides };
}

/**
 * Turns a box to face the pointer. Within 5° of a 15° step it locks to the
 * step (0°, 45°, 90° …); otherwise it follows the pointer to the nearest degree.
 */
export function rotateBox(box: Box, p: Point): Box {
  const raw =
    (Math.atan2(p.y - box.center.y, p.x - box.center.x) * 180) / Math.PI - 90;
  const step = Math.round(raw / 15) * 15;
  const deg = Math.abs(raw - step) <= 5 ? step : Math.round(raw);
  return { ...box, rotationDeg: ((deg % 360) + 360) % 360 };
}

/** Snaps a free point to nearby faces on each axis. */
export function snapToFaces(p: Point, faces: Face[], tol: number) {
  const r = snapBox(
    { center: p, widthMm: 0, depthMm: 0, rotationDeg: 0 },
    faces,
    tol,
  );
  return { point: r.box.center, guides: r.guides };
}

/** Moves one outdoor-area corner, lining it up with its neighbours and nearby faces. */
export function movePolyVertex(
  poly: Point[],
  index: number,
  p: Point,
  faces: Face[],
  tol: number,
): { poly: Point[]; guides: Guide[] } {
  const snapped = snapToFaces(p, faces, tol);
  const q = { ...snapped.point };
  const n = poly.length;
  for (const k of [(index + n - 1) % n, (index + 1) % n]) {
    const other = poly[k]!;
    if (Math.abs(q.x - other.x) < tol) q.x = other.x;
    if (Math.abs(q.y - other.y) < tol) q.y = other.y;
  }
  return {
    poly: poly.map((v, i) => (i === index ? q : v)),
    guides: snapped.guides,
  };
}

export function moveShape(shape: Shape, by: Point): Shape {
  const shift = (p: Point) => ({ x: p.x + by.x, y: p.y + by.y });
  if ("poly" in shape) return { poly: shape.poly.map(shift) };
  if ("arc" in shape)
    return { arc: { ...shape.arc, points: shape.arc.points.map(shift) } };
  return "line" in shape
    ? { line: { ...shape.line, a: shift(shape.line.a), b: shift(shape.line.b) } }
    : { box: { ...shape.box, center: shift(shape.box.center) } };
}

/** Footprint a placement tool will create, used for the snapped ghost. */
export function toolBox(tool: string, width?: number): Box | undefined {
  const sizes: Record<string, [number, number]> = {
    square: [350, 350],
    beam: [2400, 250],
    round: [350, 350],
    void: [1000, 1400],
    straight: [950, 3600],
    "u-stair": [1900, 2700],
    "l-stair": [2700, 2700],
    steps: [1200, 900],
    ramp: [1200, 2400],
  };
  const size = sizes[tool];
  if (!size) return;
  const [w, d] =
    width && (tool === "square" || tool === "round") ? [width, width] : size;
  return {
    center: { x: 0, y: 0 },
    widthMm: w,
    depthMm: d,
    rotationDeg: 0,
    ...(tool === "round" ? { round: true } : {}),
  };
}

type AnyGeometry =
  | Level["structural"][number]["geometry"]
  | DraftLevel["structural"][number]["geometry"];
function reshapeGeometry<G extends AnyGeometry>(g: G, shape: Shape): G {
  if (g.shape === "rect" && "box" in shape)
    return {
      ...g,
      center: shape.box.center,
      widthMm: shape.box.widthMm,
      depthMm: shape.box.depthMm,
      rotationDeg: shape.box.rotationDeg,
    };
  if (g.shape === "segment" && "line" in shape)
    return { ...g, a: shape.line.a, b: shape.line.b };
  return g;
}
/** Applies an edited footprint to a level (fixtures and structures) and its CAD draft. */
export function withShape<C extends DraftLevel | undefined>(
  l: Level,
  cad: C,
  id: string,
  shape: Shape,
): { level: Level; cad: C } {
  if ("arc" in shape) return { level: withArc(l, shape.arc), cad };
  const level: Level = {
    ...l,
    structural: l.structural.map((s) =>
      s.id === id ? { ...s, geometry: reshapeGeometry(s.geometry, shape) } : s,
    ),
    ...(l.fixtures
      ? {
          fixtures: l.fixtures.map((f) =>
            f.id === id && "box" in shape
              ? {
                  ...f,
                  center: shape.box.center,
                  widthMm: shape.box.widthMm,
                  depthMm: shape.box.depthMm,
                  rotationDeg: shape.box.rotationDeg,
                }
              : f,
          ),
        }
      : {}),
    ...(l.outdoorAreas
      ? {
          outdoorAreas: l.outdoorAreas.map((a) =>
            a.id === id && "poly" in shape ? { ...a, polygon: shape.poly } : a,
          ),
        }
      : {}),
  };
  const next = cad && {
    ...cad,
    structural: cad.structural.map((s) =>
      s.id === id ? { ...s, geometry: reshapeGeometry(s.geometry, shape) } : s,
    ),
  };
  return { level, cad: next as C };
}

/**
 * Plan-shape edit for a CAD draft structure. The server only accepts a
 * confirmation for the exact footprint it was made on, so a reshaped feature
 * gets a fresh user confirmation with the same heights; source-derived
 * heights no longer describe the new footprint and become unknown.
 */
export function reshapeCadStructure(
  cad: DraftLevel,
  id: string,
  shape: Shape,
  newConfirmationId: () => string = () => crypto.randomUUID(),
): DraftLevel {
  return {
    ...cad,
    structural: cad.structural.map((s) => {
      if (s.id !== id) return s;
      const geometry = reshapeGeometry(s.geometry, shape);
      if (JSON.stringify(geometry) === JSON.stringify(s.geometry)) return s;
      const { confidence: _dropped, ...rest } = s;
      void _dropped;
      return {
        ...rest,
        geometry,
        vertical:
          s.vertical.status === "user_confirmed"
            ? {
                status: "user_confirmed" as const,
                confirmationId: newConfirmationId(),
                datum: s.vertical.datum,
                bottomMm: s.vertical.bottomMm,
                topMm: s.vertical.topMm,
                sourceRefs: [],
              }
            : {
                status: "unknown" as const,
                reason: "no_elevation_data" as const,
                sourceRefs: [],
              },
      };
    }),
  };
}

const unit = (p: Point, from: Point) => {
  const d = Math.hypot(p.x - from.x, p.y - from.y) || 1;
  return { x: (p.x - from.x) / d, y: (p.y - from.y) / d };
};

/** The arc wall a chord belongs to, as one editable shape. */
export function arcOf(
  l: Pick<Level, "nodes" | "walls">,
  wallId: string,
): ArcShape | undefined {
  const chain = findArcs(l).find((a) => a.wallIds.includes(wallId));
  if (!chain) return;
  const nodes = new Map(l.nodes.map((n) => [n.id, n]));
  const points = chain.nodeIds.map((id) => nodes.get(id));
  if (points.some((p) => !p)) return;
  const first = l.walls.find((w) => w.id === chain.wallIds[0]);
  return {
    nodeIds: chain.nodeIds,
    wallIds: chain.wallIds,
    points: points.map((p) => ({ x: p!.x, y: p!.y })),
    thicknessMm: first?.thicknessMm ?? 150,
  };
}

/** Centre, radius, signed sweep (degrees), chord and midpoint of a chord chain. */
export function arcInfo(points: Point[]) {
  const a = points[0],
    b = points.at(-1),
    m = points[Math.floor(points.length / 2)];
  if (!a || !b || !m || points.length < 3) return;
  const ax = m.x - a.x,
    ay = m.y - a.y,
    bx = b.x - a.x,
    by = b.y - a.y;
  const den = 2 * (ax * by - ay * bx);
  if (Math.abs(den) < 1e-6) return;
  const center = {
    x: a.x + (by * (ax * ax + ay * ay) - ay * (bx * bx + by * by)) / den,
    y: a.y + (ax * (bx * bx + by * by) - bx * (ax * ax + ay * ay)) / den,
  };
  const radius = Math.hypot(a.x - center.x, a.y - center.y);
  const angle = (p: Point) => Math.atan2(p.y - center.y, p.x - center.x);
  let sweep = 0;
  for (let i = 1; i < points.length; i++) {
    let d = angle(points[i]!) - angle(points[i - 1]!);
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d <= -Math.PI) d += 2 * Math.PI;
    sweep += d;
  }
  const half = angle(a) + sweep / 2;
  return {
    center,
    radius,
    sweepDeg: (sweep * 180) / Math.PI,
    chordMm: Math.hypot(b.x - a.x, b.y - a.y),
    lengthMm: Math.abs(sweep) * radius,
    mid: {
      x: center.x + radius * Math.cos(half),
      y: center.y + radius * Math.sin(half),
    },
  };
}

function rebuild(arc: ArcShape, a: Point, b: Point, via: Point) {
  const points = arcThrough(a, b, via, arc.points.length - 1);
  return points ? { ...arc, points: points.map((p) => ({ x: p.x, y: p.y })) } : arc;
}

/** Bends the arc through `p`, keeping both ends. */
export function bendArcShape(arc: ArcShape, p: Point): ArcShape {
  return rebuild(arc, arc.points[0]!, arc.points.at(-1)!, p);
}

/** Moves one end; the curve keeps its bulge relative to the chord. */
export function moveArcEndShape(
  arc: ArcShape,
  end: "a" | "b",
  p: Point,
): ArcShape {
  const a = arc.points[0]!,
    b = arc.points.at(-1)!;
  const info = arcInfo(arc.points);
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  if (!info || chord < 1) return arc;
  const n = { x: -(b.y - a.y) / chord, y: (b.x - a.x) / chord };
  const bulge =
    ((info.mid.x - (a.x + b.x) / 2) * n.x + (info.mid.y - (a.y + b.y) / 2) * n.y) /
    chord;
  const na = end === "a" ? p : a,
    nb = end === "b" ? p : b;
  const next = Math.hypot(nb.x - na.x, nb.y - na.y);
  if (next < 100) return arc;
  const nn = { x: -(nb.y - na.y) / next, y: (nb.x - na.x) / next };
  return rebuild(arc, na, nb, {
    x: (na.x + nb.x) / 2 + nn.x * bulge * next,
    y: (na.y + nb.y) / 2 + nn.y * bulge * next,
  });
}

/** Thickness from the pointer's distance to the centre line (both faces move). */
export function arcThickness(arc: ArcShape, p: Point): ArcShape {
  const info = arcInfo(arc.points);
  if (!info) return arc;
  const off = Math.abs(
    Math.hypot(p.x - info.center.x, p.y - info.center.y) - info.radius,
  );
  return {
    ...arc,
    thicknessMm: Math.min(1000, Math.max(50, Math.round((off * 2) / 10) * 10)),
  };
}

/**
 * Turns the whole arc about its chord midpoint by the angle swept from
 * `from` to `p`, locking to 15° steps within 5°.
 */
export function rotateArc(arc: ArcShape, from: Point, p: Point) {
  const a = arc.points[0]!,
    b = arc.points.at(-1)!;
  const pivot = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const raw =
    ((Math.atan2(p.y - pivot.y, p.x - pivot.x) -
      Math.atan2(from.y - pivot.y, from.x - pivot.x)) *
      180) /
    Math.PI;
  const step = Math.round(raw / 15) * 15;
  const deg = Math.abs(raw - step) <= 5 ? step : Math.round(raw);
  const r = (deg * Math.PI) / 180,
    c = Math.cos(r),
    s = Math.sin(r);
  return {
    deg: ((deg % 360) + 540) % 360 - 180,
    arc: {
      ...arc,
      points: arc.points.map((q) => ({
        x: pivot.x + (q.x - pivot.x) * c - (q.y - pivot.y) * s,
        y: pivot.y + (q.x - pivot.x) * s + (q.y - pivot.y) * c,
      })),
    },
  };
}

/** Applies an edited arc to the level: node positions and one thickness for every chord. */
export function withArc(l: Level, arc: ArcShape): Level {
  const moved = new Map(arc.nodeIds.map((id, i) => [id, arc.points[i]!]));
  const walls = new Set(arc.wallIds);
  return {
    ...l,
    nodes: l.nodes.map((n) => {
      const p = moved.get(n.id);
      return p ? { ...n, x: p.x, y: p.y } : n;
    }),
    walls: l.walls.map((w) =>
      walls.has(w.id) ? { ...w, thicknessMm: arc.thicknessMm } : w,
    ),
  };
}

export function polygonArea(ring: Point[]) {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!,
      b = ring[(i + 1) % ring.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}
