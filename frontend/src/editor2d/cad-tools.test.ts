import { describe, expect, it } from "vitest";
import {
  jambSpan,
  nearestHost,
  arcPoints,
  pairedWall,
  snapPoint,
} from "./cad-tools";

describe("CAD drawing guides", () => {
  const line = (x: number, y: number, u: number, v: number) => ({
    a: { x, y },
    b: { x: u, y: v },
  });
  it("uses only the pair of full-depth jambs bracketing the pointer", () => {
    const host = nearestHost(
      { x: 950, y: 0 },
      {
        nodes: [
          { id: "a", x: 0, y: 0 },
          { id: "b", x: 4000, y: 0 },
        ],
        walls: [
          {
            id: "w",
            startNodeId: "a",
            endNodeId: "b",
            thicknessMm: 150,
            source: { kind: "trace" },
            loadBearing: null,
          },
        ],
      },
      5,
    )!;
    const jambs = [
      line(400, -75, 400, 75),
      line(1300, 75, 1300, -75),
      line(900, 0, 900, 50),
    ];
    expect(jambSpan(host, jambs)).toEqual({ offsetMm: 400, widthMm: 900 });
    expect(jambSpan(host, jambs.slice(1))).toBeUndefined();
  });
  it("joins reversed paired faces at the perpendicular centreline", () => {
    const lines = [
      line(0, 0, 5000, 0),
      line(4800, 200, 200, 200),
      line(0, 0, 0, 3000),
      line(200, 200, 200, 3000),
    ];
    const wall = pairedWall({ x: 1800, y: 100 }, lines, 10)!;
    expect(wall.width).toBe(200);
    expect([wall.a, wall.b]).toContainEqual({ x: 100, y: 100 });
    expect([wall.a, wall.b]).toContainEqual({ x: 4800, y: 100 });
  });
  it("rejects displaced lines, skew pairs and widths outside the supported band", () => {
    const a = line(0, 0, 2000, 0);
    for (const b of [
      line(2100, 100, 4200, 100),
      line(0, 200, 2000, 300),
      line(0, 40, 2000, 40),
      line(0, 450, 2000, 450),
    ])
      expect(pairedWall({ x: 100, y: 100 }, [a, b], 20)).toBeUndefined();
  });
  it("prioritizes real intersections over a closer projected point", () => {
    const lines = [line(0, 0, 1000, 0), line(350, -90, 350, 90)];
    expect(snapPoint({ x: 352, y: 1 }, lines, 8)).toEqual({ x: 350, y: 0 });
    expect(snapPoint({ x: 100, y: 1 }, lines, 8)).toEqual({ x: 100, y: 0 });
    expect(snapPoint({ x: 100, y: 100 }, lines, 8)).toBeUndefined();
  });
  it("keeps the arc on the selected side and rejects collinear clicks", () => {
    const a = { x: -100, y: 0 },
      b = { x: 100, y: 0 };
    const arc = arcPoints(a, b, { x: 0, y: 100 });
    expect(arc[0]).toEqual(a);
    expect(arc.at(-1)).toEqual(b);
    expect(Math.max(...arc.map((p) => p.y))).toBeGreaterThan(94);
    expect(arcPoints(a, b, { x: 0, y: 0 })).toEqual([]);
  });
});
