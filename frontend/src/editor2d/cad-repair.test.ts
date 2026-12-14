import { expect, it } from "vitest";
import { floorplanFixtures } from "@scan-design/shared/fixtures";
import { repairOptions } from "./cad-repair";

const level = structuredClone(floorplanFixtures["with-columns"].levels[0]!);
level.nodes = [0, 1000, 1900, 3000].map((x, i) => ({ x, y: 100, id: "n" + i }));
level.walls = [0, 2].map((i) => ({
  ...level.walls[0]!,
  id: "w" + i,
  startNodeId: "n" + i,
  endNodeId: "n" + (i + 1),
}));
const a = { x: 900, y: 0 },
  b = { x: 2100, y: 200 };
it("offers only inward facing loose wall ends inside the dragged box", () => {
  expect(repairOptions(level, b, a).map((g) => g.length)).toEqual([900]);
  expect(repairOptions(level, a, { x: 1700, y: 200 })).toEqual([]);
  const skew = structuredClone(level);
  skew.nodes[2]!.y += 50;
  expect(repairOptions(skew, a, b)).toEqual([]);
});
it("never bridges an intervening wall", () => {
  const crossed = structuredClone(level);
  crossed.nodes.push(
    { x: 1300, y: -100, id: "a" },
    { x: 1300, y: 300, id: "b" },
  );
  crossed.walls.push({
    ...level.walls[0]!,
    id: "other",
    startNodeId: "a",
    endNodeId: "b",
  });
  expect(repairOptions(crossed, a, b)).toEqual([]);
});
