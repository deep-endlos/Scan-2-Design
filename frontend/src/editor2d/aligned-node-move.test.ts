import { expect, it } from "vitest";
import type { FloorplanDocument } from "@scan-design/shared";
import { detectRooms } from "@scan-design/shared/geometry";
import { applyEditorCommand, openingError } from "./commands";

function plan(): FloorplanDocument {
  return {
    schemaVersion: 1,
    units: "mm",
    levels: [
      {
        id: "level_probe",
        name: "Ground floor",
        index: 0,
        elevationMm: 0,
        ceilingHeightMm: 2700,
        nodes: [
          { id: "node_a", x: 3000, y: 1500 },
          { id: "node_b", x: 3992, y: 1500 },
          { id: "node_c", x: 4000, y: 0 },
          { id: "node_d", x: 4000, y: 3000 },
        ],
        walls: [
          {
            id: "wall_branch",
            startNodeId: "node_a",
            endNodeId: "node_b",
            thicknessMm: 150,
            loadBearing: null,
            source: { kind: "draw" },
          },
          {
            id: "wall_target",
            startNodeId: "node_c",
            endNodeId: "node_d",
            thicknessMm: 150,
            loadBearing: null,
            source: { kind: "draw" },
          },
        ],
        openings: [
          {
            id: "open_probe",
            wallId: "wall_branch",
            kind: "door",
            offsetMm: 0,
            widthMm: 999,
            heightMm: 2100,
            sillHeightMm: 0,
          },
        ],
        rooms: [],
        structural: [],
      },
    ],
  };
}

it("allows a node move when the existing opening still fits the rendered, aligned wall", () => {
  const document = plan();
  const level = document.levels[0]!;
  expect(openingError(level, level.openings[0]!)).toBeUndefined();
  const newPoint = { x: 3995, y: 1500 };
  const moved = {
    ...level,
    nodes: level.nodes.map((node) =>
      node.id === "node_b" ? { ...node, ...newPoint } : node,
    ),
  };
  expect(openingError(moved, level.openings[0]!)).toBeUndefined();
  const result = applyEditorCommand(
    document,
    level.id,
    { type: "move-node", id: "node_b", point: newPoint },
    { detectRooms },
  );
  expect(result.error).toBeUndefined();
  expect(result.document.levels[0]?.nodes[1]?.x).toBe(3995);
  expect(result.document.levels[0]?.walls).toEqual(level.walls);
  expect(result.document.levels[0]?.openings).toEqual(level.openings);
});

it.each([
  ["node_b", { x: 3970, y: 1500 }],
  ["node_d", { x: 3976, y: 3000 }],
] as const)(
  "rejects moving %s when an opening no longer fits an affected aligned wall",
  (id, point) => {
    const document = plan();
    const level = document.levels[0]!;
    const moved = {
      ...level,
      nodes: level.nodes.map((node) =>
        node.id === id ? { ...node, ...point } : node,
      ),
    };
    expect(openingError(moved, level.openings[0]!)).toMatch(/must fit/);
    const result = applyEditorCommand(
      document,
      level.id,
      { type: "move-node", id, point },
      { detectRooms },
    );
    expect(result.error).toMatch(/shorten a wall past an opening/);
    expect(result.document).toBe(document);
  },
);
