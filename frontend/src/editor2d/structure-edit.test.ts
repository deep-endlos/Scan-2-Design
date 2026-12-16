import { describe, expect, it } from "vitest";
import type { Level } from "@scan-design/shared";
import {
  facesOf,
  handles,
  moveBeamEnd,
  reshapeCadStructure,
  resizeBox,
  snapBox,
  withShape,
} from "../studio/structure-edit";

// An L-shaped corner: 200 mm walls along y = 0 and x = 0, plus a far wall at x = 1100.
const level = {
  id: "level_1",
  name: "Ground",
  index: 0,
  elevationMm: 0,
  ceilingHeightMm: 2700,
  nodes: [
    { id: "a", x: 0, y: 0 },
    { id: "b", x: 4000, y: 0 },
    { id: "c", x: 0, y: 3000 },
    { id: "d", x: 1100, y: 0 },
    { id: "e", x: 1100, y: 3000 },
  ],
  walls: [
    { id: "w1", startNodeId: "a", endNodeId: "b", thicknessMm: 200 },
    { id: "w2", startNodeId: "a", endNodeId: "c", thicknessMm: 200 },
    { id: "w3", startNodeId: "d", endNodeId: "e", thicknessMm: 200 },
  ].map((w) => ({ ...w, loadBearing: null, source: { kind: "draw" } })),
  openings: [],
  rooms: [],
  structural: [
    {
      id: "col",
      kind: "column",
      geometry: {
        shape: "rect",
        center: { x: 2000, y: 2000 },
        widthMm: 350,
        depthMm: 350,
        rotationDeg: 0,
      },
      elevation: { bottomMm: 0, topMm: 2700 },
      status: "confirmed",
      detectedBy: "user",
      confidence: 1,
    },
  ],
} as unknown as Level;
const faces = facesOf(level);
const box = {
  center: { x: 300, y: 290 },
  widthMm: 350,
  depthMm: 350,
  rotationDeg: 0,
};

describe("column and beam editing", () => {
  it("snaps a column corner flush into the inside wall corner, not by its centre", () => {
    const { box: snapped, guides } = snapBox(box, faces, 100);
    expect(snapped.center).toEqual({ x: 275, y: 275 });
    expect(guides).toHaveLength(2);
  });

  it("leaves a column alone when no face is within tolerance", () => {
    expect(snapBox({ ...box, center: { x: 600, y: 900 } }, faces, 100).box.center)
      .toEqual({ x: 600, y: 900 });
  });

  it("stretches from an edge handle with the opposite face fixed and snaps to the next wall", () => {
    const start = { ...box, center: { x: 275, y: 275 } };
    const { box: wide } = resizeBox(start, "e", { x: 980, y: 300 }, faces, 50);
    expect(wide.widthMm).toBe(900);
    expect(wide.center.x).toBe(550);
    expect(wide.depthMm).toBe(350);
    const { box: corner } = resizeBox(start, "ne", { x: 700, y: 800 }, [], 50);
    expect(corner).toMatchObject({
      center: { x: 400, y: 450 },
      widthMm: 600,
      depthMm: 700,
    });
  });

  it("never collapses a stretched box below 50 mm", () => {
    const { box: small } = resizeBox(box, "w", { x: 5000, y: 290 }, [], 10);
    expect(small.widthMm).toBe(50);
  });

  it("keeps round columns circular", () => {
    const { box: round } = resizeBox(
      { ...box, round: true },
      "ne",
      { x: 900, y: 500 },
      [],
      10,
    );
    expect(round.widthMm).toBe(round.depthMm);
    expect(handles({ box: { ...box, round: true } })).toHaveLength(4);
    expect(handles({ box })).toHaveLength(8);
  });

  it("moves one beam end and aligns it to a wall face", () => {
    const line = { a: { x: 500, y: 1500 }, b: { x: 900, y: 1500 }, widthMm: 250 };
    const { line: next } = moveBeamEnd(line, "b", { x: 980, y: 1510 }, faces, 40);
    expect(next.b).toEqual({ x: 1000, y: 1500 });
    expect(next.a).toEqual(line.a);
  });

  it("writes the edited footprint back to the level", () => {
    const { level: next } = withShape(level, undefined, "col", {
      box: { ...box, center: { x: 275, y: 275 } },
    });
    expect(next.structural[0]!.geometry).toMatchObject({
      center: { x: 275, y: 275 },
      widthMm: 350,
    });
  });
});

describe("reshaping CAD draft structures", () => {
  const ref = { handle: "5E", insertPath: [] };
  const column = (vertical: object) =>
    ({
      structural: [
        {
          id: "col",
          kind: "column",
          status: "confirmed",
          detectedBy: "user",
          confidence: 0.9,
          geometry: { shape: "rect", center: { x: 0, y: 0 }, widthMm: 350, depthMm: 350, rotationDeg: 0 },
          vertical,
        },
      ],
    }) as unknown as Parameters<typeof reshapeCadStructure>[0];
  const box = { box: { center: { x: 100, y: 0 }, widthMm: 600, depthMm: 350, rotationDeg: 0 } };
  it("re-confirms user heights for the new footprint instead of reusing the old confirmation", () => {
    const next = reshapeCadStructure(
      column({ status: "user_confirmed", confirmationId: "old", datum: "level_floor", bottomMm: 0, topMm: 2700, sourceRefs: [ref] }),
      "col",
      box,
      () => "fresh",
    ).structural[0]!;
    expect(next.vertical).toEqual({ status: "user_confirmed", confirmationId: "fresh", datum: "level_floor", bottomMm: 0, topMm: 2700, sourceRefs: [] });
    expect(next.confidence).toBeUndefined();
    expect(next.geometry).toMatchObject({ widthMm: 600, center: { x: 100, y: 0 } });
  });
  it("drops source-derived heights that described the old footprint", () => {
    const next = reshapeCadStructure(
      column({ status: "measured", datum: "level_floor", bottomMm: 0, topMm: 2700, sourceRefs: [ref] }),
      "col",
      box,
    ).structural[0]!;
    expect(next.vertical).toEqual({ status: "unknown", reason: "no_elevation_data", sourceRefs: [] });
  });
});
