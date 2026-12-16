import { describe, expect, it } from "vitest";
import type { Level, Point } from "@scan-design/shared";
import { arcThrough, bendArc, findArcs, moveArcEnd } from "./arc-chains";
import { arcPoints } from "./cad-tools";

function plan(...runs: Point[][]): Pick<Level, "nodes" | "walls"> {
  const nodes = new Map<string, Level["nodes"][number]>();
  const walls: Level["walls"] = [];
  const id = ({ x, y }: Point) => {
    const key = `n_${Math.round(x * 1000)}_${Math.round(y * 1000)}`;
    nodes.set(key, { id: key, x, y });
    return key;
  };
  for (const run of runs)
    for (let i = 1; i < run.length; i++)
      walls.push({
        id: `w_${walls.length}`,
        startNodeId: id(run[i - 1]!),
        endNodeId: id(run[i]!),
        thicknessMm: 150,
        loadBearing: null,
        source: { kind: "draw" },
      });
  return { nodes: [...nodes.values()], walls };
}

describe("arc chains", () => {
  const curve = arcPoints({ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 2000, y: 1200 });

  it("recognises a drawn arc between straight walls as one curve", () => {
    const level = plan([{ x: 0, y: -3000 }, ...curve, { x: 4000, y: -3000 }]);
    const arcs = findArcs(level);
    expect(arcs).toHaveLength(1);
    const [arc] = arcs;
    expect(arc!.nodeIds).toHaveLength(curve.length);
    expect(arc!.wallIds).toHaveLength(curve.length - 1);
    expect(arc!.mid.x).toBeCloseTo(2000, 0);
    expect(arc!.mid.y).toBeCloseTo(1200, 0);
  });

  it("keeps a curved wall intact across the start of a closed room", () => {
    const mid = Math.floor(curve.length / 2);
    const level = plan([
      ...curve.slice(mid),
      { x: 4000, y: -3000 },
      { x: 0, y: -3000 },
      ...curve.slice(0, mid + 1),
    ]);
    const arcs = findArcs(level);
    expect(arcs).toHaveLength(1);
    expect(arcs[0]!.wallIds).toHaveLength(curve.length - 1);
    expect(arcs[0]!.mid.y).toBeCloseTo(1200, 0);
  });

  it("ignores rectangles, zig-zags and short runs", () => {
    expect(
      findArcs(plan([{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }, { x: 0, y: 0 }])),
    ).toHaveLength(0);
    expect(
      findArcs(plan([{ x: 0, y: 0 }, { x: 500, y: 100 }, { x: 1000, y: 0 }, { x: 1500, y: 100 }, { x: 2000, y: 0 }])),
    ).toHaveLength(0);
    expect(findArcs(plan(curve.slice(0, 3)))).toHaveLength(0);
  });

  it("bends the curve through the handle and keeps its ends", () => {
    const level = plan(curve);
    const [arc] = findArcs(level);
    const moves = bendArc(arc!, level, { x: 2000, y: 600 })!;
    expect(moves.map(({ id }) => id)).toEqual(arc!.nodeIds.slice(1, -1));
    const moved = new Map(moves.map(({ id, point }) => [id, point]));
    const next = {
      ...level,
      nodes: level.nodes.map((n) => ({ ...n, ...moved.get(n.id) })),
    };
    const [after] = findArcs(next);
    expect(after!.nodeIds).toEqual(arc!.nodeIds);
    expect(after!.mid.y).toBeCloseTo(600, 0);
  });

  it("flattens to a straight run when the handle is on the chord", () => {
    const points = arcThrough({ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 1500, y: 0 }, 3)!;
    expect(points.map(({ x, y }) => [Math.round(x), Math.round(y)])).toEqual([
      [0, 0],
      [1000, 0],
      [2000, 0],
      [3000, 0],
    ]);
  });

  it("carries the curve along when an end moves", () => {
    const level = plan(curve);
    const [arc] = findArcs(level);
    const end = arc!.nodeIds.at(-1)!;
    const moves = moveArcEnd(arc!, level, end, { x: 6000, y: 0 })!;
    expect(moves[0]).toEqual({ id: end, point: { x: 6000, y: 0 } });
    const moved = new Map(moves.map(({ id, point }) => [id, point]));
    const [after] = findArcs({
      ...level,
      nodes: level.nodes.map((n) => ({ ...n, ...moved.get(n.id) })),
    });
    // Same bulge ratio: 1200 / 4000 of the chord.
    expect(after!.mid.x).toBeCloseTo(3000, 0);
    expect(after!.mid.y).toBeCloseTo(1800, 0);
  });
});
