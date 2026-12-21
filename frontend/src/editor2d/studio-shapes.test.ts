import { describe, expect, it } from "vitest";
import type { Level, Point } from "@scan-design/shared";
import { arcThrough } from "@scan-design/shared/geometry";
import {
  arcInfo,
  arcOf,
  arcThickness,
  bendArcShape,
  handles,
  moveArcEndShape,
  movePolyVertex,
  rotateArc,
  rotateBox,
  shapeOf,
  withShape,
} from "../studio/structure-edit";
import { addOutdoor, pick } from "../studio/model";

// A 90° arc wall of radius 2000 about the origin, as 8 chords.
const curve = arcThrough(
  { x: 2000, y: 0 },
  { x: 0, y: 2000 },
  { x: Math.SQRT1_2 * 2000, y: Math.SQRT1_2 * 2000 },
  8,
)!;
const level = {
  id: "level_1",
  name: "Ground",
  index: 0,
  elevationMm: 0,
  ceilingHeightMm: 2700,
  nodes: curve.map((p, i) => ({ id: "n" + i, x: p.x, y: p.y })),
  walls: curve.slice(1).map((_, i) => ({
    id: "w" + i,
    startNodeId: "n" + i,
    endNodeId: "n" + (i + 1),
    thicknessMm: 200,
    loadBearing: null,
    source: { kind: "draw" as const },
  })),
  openings: [],
  rooms: [],
  structural: [],
} as unknown as Level;
const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < 1;

describe("arc walls as one entity", () => {
  const arc = arcOf(level, "w3")!;
  it("selects the whole chain from any chord", () => {
    expect(arc.wallIds).toHaveLength(8);
    expect(shapeOf(level, "w5")).toMatchObject({ arc: { wallIds: arc.wallIds } });
    const info = arcInfo(arc.points)!;
    expect(info.radius).toBeCloseTo(2000, 0);
    expect(Math.abs(info.sweepDeg)).toBeCloseTo(90, 0);
    expect(handles({ arc }, 300).map((h) => h.key)).toEqual(["a", "b", "mid", "t", "rot"]);
  });
  it("bends through the middle grip while keeping both ends", () => {
    const bent = bendArcShape(arc, { x: 1800, y: 1800 });
    expect(near(bent.points[0]!, arc.points[0]!)).toBe(true);
    expect(near(bent.points.at(-1)!, arc.points.at(-1)!)).toBe(true);
    expect(arcInfo(bent.points)!.radius).toBeLessThan(2000);
  });
  it("stretches from an end and keeps the bulge", () => {
    const moved = moveArcEndShape(arc, "b", { x: 0, y: 3000 });
    expect(near(moved.points.at(-1)!, { x: 0, y: 3000 })).toBe(true);
    expect(near(moved.points[0]!, arc.points[0]!)).toBe(true);
    expect(moved.points).toHaveLength(arc.points.length);
  });
  it("sets one thickness for every chord", () => {
    const thick = arcThickness(arc, { x: 0, y: 2300 });
    expect(thick.thicknessMm).toBe(600);
    const next = withShape(level, undefined, "w0", { arc: thick }).level;
    expect(new Set(next.walls.map((w) => w.thicknessMm))).toEqual(new Set([600]));
  });
  it("rotates about the chord midpoint with 15° steps", () => {
    const a = arc.points[0]!,
      b = arc.points.at(-1)!;
    const pivot = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const from = { x: pivot.x + 1000, y: pivot.y };
    const turned = rotateArc(arc, from, { x: pivot.x + 30, y: pivot.y + 1000 });
    expect(turned.deg).toBe(90);
    expect(arcInfo(turned.arc.points)!.radius).toBeCloseTo(2000, 0);
  });
});

describe("rotating stairs and columns", () => {
  const box = { center: { x: 0, y: 0 }, widthMm: 900, depthMm: 3000, rotationDeg: 0 };
  it("faces the pointer and locks to 15° steps", () => {
    expect(rotateBox(box, { x: -1000, y: 20 }).rotationDeg).toBe(90);
    expect(rotateBox(box, { x: -1000, y: 1000 }).rotationDeg).toBe(45);
    expect(rotateBox(box, { x: -1000, y: 781 }).rotationDeg).toBe(52);
  });
  it("offers a rotate grip above square boxes only", () => {
    expect(handles({ box }, 300).some((h) => h.key === "rot")).toBe(true);
    expect(handles({ box: { ...box, round: true } }, 300).some((h) => h.key === "rot")).toBe(false);
  });
});

describe("outdoor areas", () => {
  const empty = { ...level, nodes: [], walls: [] } as Level;
  it("creates a free lawn polygon without walls or rooms", () => {
    const [next, id] = addOutdoor(empty, [
      { x: 0, y: 0 },
      { x: 0, y: 3000 },
      { x: 4000, y: 3000 },
      { x: 4000, y: 0 },
    ]);
    const zone = next.outdoorAreas![0]!;
    expect(zone).toMatchObject({ id, surface: "lawn", label: "Lawn" });
    expect(next.walls).toHaveLength(0);
    expect(next.rooms).toHaveLength(0);
    // Stored counter-clockwise, like rooms.
    const twice = zone.polygon.reduce((t, a, i) => {
      const b = zone.polygon[(i + 1) % zone.polygon.length]!;
      return t + a.x * b.y - b.x * a.y;
    }, 0);
    expect(twice).toBeGreaterThan(0);
    expect(pick(next, { x: 2000, y: 1500 }, 10)).toBe(id);
  });
  it("picks a wall endpoint under a column, and the column elsewhere", () => {
    const column = {
      id: "col_1",
      kind: "column",
      geometry: {
        shape: "rect",
        center: { x: 0, y: 0 },
        widthMm: 600,
        depthMm: 600,
        rotationDeg: 0,
      },
      elevation: { bottomMm: 0, topMm: 2700 },
      status: "confirmed",
      detectedBy: "user",
      confidence: 1,
    } as const;
    const under = {
      ...level,
      nodes: [
        { id: "node_a", x: 0, y: 0 },
        { id: "node_b", x: 5000, y: 0 },
      ],
      walls: [
        {
          id: "wall_a",
          startNodeId: "node_a",
          endNodeId: "node_b",
          thicknessMm: 115,
          loadBearing: null,
          source: { kind: "trace" },
        },
      ],
      structural: [column],
    } as unknown as Level;
    expect(pick(under, { x: 20, y: -10 }, 50)).toBe("node_a");
    expect(pick(under, { x: -250, y: 250 }, 50)).toBe("col_1");
  });
  it("rejects crossing edges and slivers", () => {
    expect(() =>
      addOutdoor(empty, [
        { x: 0, y: 0 },
        { x: 3000, y: 3000 },
        { x: 3000, y: 0 },
        { x: 0, y: 3000 },
      ]),
    ).toThrow(/cross/);
    expect(() =>
      addOutdoor(empty, [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ]),
    ).toThrow(/0.25/);
  });
  it("drags a corner into line with its neighbours", () => {
    const poly = [
      { x: 0, y: 0 },
      { x: 4000, y: 0 },
      { x: 4000, y: 3000 },
      { x: 0, y: 3000 },
    ];
    const r = movePolyVertex(poly, 2, { x: 4030, y: 3500 }, [], 50);
    expect(r.poly[2]).toEqual({ x: 4000, y: 3500 });
  });
});
