import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { floorplanFixtures } from "../../dist/fixtures/index.js";
import { detectRooms } from "../../dist/src/geometry/index.js";

const fc = createRequire(import.meta.url)("fast-check");

function grid(columns, rows, size) {
  const [fixture] = floorplanFixtures["simple-1bhk"].levels;
  const nodes = new Map();
  const walls = [];
  function add(x, y, endX, endY) {
    const node = (x, y) => {
      const id = "node_" + x + "_" + y;
      nodes.set(id, { id, x, y });
      return id;
    };
    walls.push({
      id: "wall_" + walls.length,
      startNodeId: node(x, y),
      endNodeId: node(endX, endY),
      thicknessMm: 150,
      loadBearing: null,
      source: { kind: "draw" },
    });
  }
  for (let column = 0; column <= columns; column++)
    add(column * size, 0, column * size, rows * size);
  for (let row = 0; row <= rows; row++)
    add(0, row * size, columns * size, row * size);
  return {
    ...fixture,
    nodes: [...nodes.values()],
    walls,
    rooms: [],
    openings: [],
  };
}

const shuffledAndReversed = (walls) =>
  fc
    .tuple(
      fc.shuffledSubarray(walls, { minLength: walls.length }),
      fc.array(fc.boolean(), {
        minLength: walls.length,
        maxLength: walls.length,
      }),
    )
    .map(([shuffled, reverse]) =>
      shuffled.map((wall, index) =>
        reverse[index]
          ? {
              ...wall,
              startNodeId: wall.endNodeId,
              endNodeId: wall.startNodeId,
            }
          : wall,
      ),
    );

test("unordered and reoriented T/X grids give identical rooms and stable IDs", () => {
  const gridCases = fc
    .record({
      columns: fc.integer({ min: 1, max: 6 }),
      rows: fc.integer({ min: 1, max: 6 }),
      size: fc.integer({ min: 700, max: 6000 }),
    })
    .chain(({ columns, rows, size }) => {
      const original = grid(columns, rows, size);
      return shuffledAndReversed(original.walls).map((walls) => ({
        original,
        changed: { ...original, nodes: original.nodes.toReversed(), walls },
        count: columns * rows,
        size,
      }));
    });
  fc.assert(
    fc.property(gridCases, ({ original, changed, count, size }) => {
      const expected = detectRooms(original);
      assert.equal(expected.length, count);
      for (const { areaSqMm } of expected)
        assert.equal(areaSqMm, (size - 150) ** 2);
      assert.deepEqual(detectRooms(changed), expected);
    }),
    { numRuns: 250 },
  );
});

test("fixture rooms, including the asymmetric plan, retain their canonical geometry and labels", () => {
  const fixtureCases = fc
    .constantFrom(...Object.values(floorplanFixtures))
    .chain(({ levels: [level] }) =>
      shuffledAndReversed(level.walls).map((walls) => ({ level, walls })),
    );
  fc.assert(
    fc.property(fixtureCases, ({ level, walls }) => {
      assert.deepEqual(
        detectRooms({ ...level, walls, nodes: level.nodes.toReversed() }),
        detectRooms(level),
      );
    }),
    { numRuns: 250 },
  );
});
