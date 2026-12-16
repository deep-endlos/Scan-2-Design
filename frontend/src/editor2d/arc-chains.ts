import type { Level, Point } from "@scan-design/shared";

import { arcThrough, type ArcChain } from "@scan-design/shared/geometry";
export { arcThrough, circleThrough, findArcs, type ArcChain } from "@scan-design/shared/geometry";

const sub = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

type Move = { id: string; point: Point };

/** Reshape an arc so it passes through `via`, keeping its end nodes. */
export function bendArc(
  arc: ArcChain,
  level: Pick<Level, "nodes">,
  via: Point,
): Move[] | undefined {
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const a = nodes.get(arc.nodeIds[0]!);
  const b = nodes.get(arc.nodeIds.at(-1)!);
  if (!a || !b) return;
  const points = arcThrough(a, b, via, arc.nodeIds.length - 1);
  if (!points) return;
  return arc.nodeIds
    .slice(1, -1)
    .map((id, k) => ({ id, point: points[k + 1]! }));
}

/**
 * Moving one end of an arc carries the whole curve along: the arc keeps its
 * bulge relative to the chord, and its inner nodes are redistributed.
 */
export function moveArcEnd(
  arc: ArcChain,
  level: Pick<Level, "nodes">,
  endId: string,
  point: Point,
): Move[] | undefined {
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const a = nodes.get(arc.nodeIds[0]!);
  const b = nodes.get(arc.nodeIds.at(-1)!);
  if (!a || !b || (endId !== arc.nodeIds[0] && endId !== arc.nodeIds.at(-1)))
    return;
  const chord = dist(a, b);
  if (chord < 1) return;
  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const normal = { x: -(b.y - a.y) / chord, y: (b.x - a.x) / chord };
  const bulge = dot(sub(arc.mid, middle), normal) / chord;
  const nextA = endId === arc.nodeIds[0] ? point : a;
  const nextB = endId === arc.nodeIds.at(-1) ? point : b;
  const nextChord = dist(nextA, nextB);
  if (nextChord < 1) return;
  const nextNormal = {
    x: -(nextB.y - nextA.y) / nextChord,
    y: (nextB.x - nextA.x) / nextChord,
  };
  const via = {
    x: (nextA.x + nextB.x) / 2 + nextNormal.x * bulge * nextChord,
    y: (nextA.y + nextB.y) / 2 + nextNormal.y * bulge * nextChord,
  };
  const inner = bendArc(arc, { nodes: [{ id: arc.nodeIds[0]!, ...nextA }, { id: arc.nodeIds.at(-1)!, ...nextB }] }, via);
  return inner && [{ id: endId, point }, ...inner];
}
