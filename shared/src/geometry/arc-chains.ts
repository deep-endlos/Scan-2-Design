import type { Level, Point } from "../contracts/floorplan.js";

// The canonical floorplan stores straight walls only, so a curved wall is a
// run of short chords joined at nodes. The editor recognises such runs and
// treats each one as a single curve: its inner nodes get no handle, and one
// curvature handle reshapes the whole run while the two ends stay joinable.

export interface ArcChain {
  /** Ordered node ids, both ends included. */
  nodeIds: string[];
  wallIds: string[];
  center: Point;
  radius: number;
  /** Point on the curve halfway along it; the curvature handle sits here. */
  mid: Point;
}

const MIN_TURN = (0.5 * Math.PI) / 180;
const MAX_TURN = (45 * Math.PI) / 180;

const sub = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y });
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x;
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export function circleThrough(a: Point, b: Point, c: Point) {
  const u = sub(b, a);
  const v = sub(c, a);
  const den = 2 * cross(u, v);
  if (Math.abs(den) < 1e-6) return;
  const center = {
    x: a.x + (v.y * dot(u, u) - u.y * dot(v, v)) / den,
    y: a.y + (u.x * dot(v, v) - v.x * dot(u, u)) / den,
  };
  return { center, radius: dist(a, center) };
}

/** Polylines of walls joined through nodes that belong to exactly two walls. */
function polylines(level: Pick<Level, "nodes" | "walls">) {
  const byNode = new Map<string, Level["walls"]>();
  for (const wall of level.walls)
    for (const id of [wall.startNodeId, wall.endNodeId])
      byNode.set(id, [...(byNode.get(id) ?? []), wall]);
  const seen = new Set<string>();
  const runs: { nodeIds: string[]; wallIds: string[] }[] = [];
  const other = (wall: Level["walls"][number], id: string) =>
    wall.startNodeId === id ? wall.endNodeId : wall.startNodeId;
  for (const first of level.walls) {
    if (seen.has(first.id) || first.startNodeId === first.endNodeId) continue;
    seen.add(first.id);
    const nodeIds = [first.startNodeId, first.endNodeId];
    const wallIds = [first.id];
    // Grow forwards, then backwards, through same-thickness degree-2 nodes.
    for (const forward of [true, false]) {
      for (;;) {
        const tip = forward ? nodeIds.at(-1)! : nodeIds[0]!;
        const attached = byNode.get(tip) ?? [];
        if (attached.length !== 2) break;
        const next = attached.find((wall) => !seen.has(wall.id));
        if (!next || next.thicknessMm !== first.thicknessMm) break;
        seen.add(next.id);
        const far = other(next, tip);
        if (forward) {
          nodeIds.push(far);
          wallIds.push(next.id);
        } else {
          nodeIds.unshift(far);
          wallIds.unshift(next.id);
        }
        if (far === (forward ? nodeIds[0] : nodeIds.at(-1))) break;
      }
    }
    runs.push({ nodeIds, wallIds });
  }
  return runs;
}

export function findArcs(level: Pick<Level, "nodes" | "walls">): ArcChain[] {
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const arcs: ArcChain[] = [];
  for (const run of polylines(level)) {
    const points = run.nodeIds.map((id) => nodes.get(id));
    if (points.some((p) => !p) || points.length < 4) continue;
    let p = points as Point[];
    const turn = (i: number) => {
      const u = sub(p[i]!, p[i - 1]!);
      const v = sub(p[i + 1]!, p[i]!);
      return Math.atan2(cross(u, v), dot(u, v));
    };
    const similar = (i: number) => {
      const before = dist(p[i - 1]!, p[i]!);
      const after = dist(p[i]!, p[i + 1]!);
      return Math.min(before, after) / Math.max(before, after) >= 0.75;
    };
    // Start a closed room at a corner or a change in chord length so
    // the wall array's starting index never splits a curve in two.
    // Leave a complete circle node-editable (no distinct endpoints).
    if (run.nodeIds[0] === run.nodeIds.at(-1)) {
      const count = run.wallIds.length;
      p.push(p[1]!);
      let split = 1;
      while (
        split <= count &&
        similar(split) &&
        Math.abs(turn(split)) >= MIN_TURN &&
        Math.abs(turn(split)) <= MAX_TURN
      )
        split++;
      p.pop();
      if (split > count) continue;
      run.wallIds = run.wallIds
        .slice(split)
        .concat(run.wallIds.slice(0, split));
      run.nodeIds = run.nodeIds
        .slice(split)
        .concat(run.nodeIds.slice(1, split + 1));
      p = p.slice(split).concat(p.slice(1, split + 1));
    }
    // An interior vertex is on an arc when it turns gently, in the same
    // direction and by about the same angle as its neighbour, between
    // chords of similar length. Straight walls joining the arc fail the
    // chord-length test, so the arc ends where they meet.
    let i = 1;
    while (i < p.length - 1) {
      const first = turn(i);
      if (
        Math.abs(first) < MIN_TURN ||
        Math.abs(first) > MAX_TURN ||
        !similar(i)
      ) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < p.length - 1) {
        const next = turn(j + 1);
        if (
          Math.sign(next) !== Math.sign(first) ||
          Math.abs(next) < MIN_TURN ||
          Math.abs(next - first) > Math.max(0.3 * Math.abs(first), MIN_TURN) ||
          !similar(j + 1)
        )
          break;
        j++;
      }
      // Two or more inner vertices: at least three chords.
      if (j > i) {
        const from = i - 1;
        const to = j + 1;
        const span = p.slice(from, to + 1);
        const middle = span[Math.floor(span.length / 2)]!;
        const circle = circleThrough(span[0]!, middle, span.at(-1)!);
        const tolerance = circle && Math.max(3, circle.radius * 0.01);
        if (
          circle &&
          tolerance !== undefined &&
          span.every(
            (q) =>
              Math.abs(dist(q, circle.center) - circle.radius) <= tolerance,
          )
        ) {
          arcs.push({
            nodeIds: run.nodeIds.slice(from, to + 1),
            wallIds: run.wallIds.slice(from, to),
            ...circle,
            mid: pointOnArc(span[0]!, span.at(-1)!, middle, 0.5) ?? middle,
          });
        }
        i = j + 1;
      } else i++;
    }
  }
  return arcs;
}

/** Point at a fraction of the way along the arc from a to b through `via`. */
function pointOnArc(a: Point, b: Point, via: Point, t: number) {
  return arcThrough(a, b, via, 1, t)?.[1];
}

/**
 * n + 1 points from a to b on the circle through `via`, equally spaced by
 * angle. A `via` on the chord gives a straight run. With `fraction` set,
 * returns [a, point at that fraction].
 */
export function arcThrough(
  a: Point,
  b: Point,
  via: Point,
  n: number,
  fraction?: number,
): Point[] | undefined {
  const chord = dist(a, b);
  if (chord < 1 || n < 1) return;
  const circle = circleThrough(a, via, b);
  const steps = fraction === undefined ? n : 1;
  const at = (k: number) => (fraction === undefined ? k / n : fraction);
  // Nearly straight: avoid a huge, unstable radius.
  if (!circle || circle.radius > chord * 500) {
    return Array.from({ length: steps + 1 }, (_, k) => {
      const t = k === 0 ? 0 : at(k);
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    });
  }
  const { center, radius } = circle;
  const angle = (q: Point) => Math.atan2(q.y - center.y, q.x - center.x);
  const tau = Math.PI * 2;
  const base = angle(a);
  const delta = (q: Point) => (angle(q) - base + tau) % tau;
  const sweep = delta(via) <= delta(b) ? delta(b) : delta(b) - tau;
  return Array.from({ length: steps + 1 }, (_, k) => {
    if (k === 0) return a;
    if (fraction === undefined && k === n) return b;
    const theta = base + sweep * at(k);
    return {
      x: center.x + radius * Math.cos(theta),
      y: center.y + radius * Math.sin(theta),
    };
  });
}
