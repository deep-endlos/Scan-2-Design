import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { validateFloorplan } from "@scan-design/shared/geometry";
import { parseIngest, type RoomPlanIngest } from "../src/scan/dto.js";
import { normalizeRoomPlan, ScanGeometryError } from "../src/scan/roomplan.js";
import schemaCopy from "../src/scan/roomplan-ingest.schema.json" with { type: "json" };

const read = (file: string) =>
  JSON.parse(
    readFileSync(new URL("../../" + file, import.meta.url), "utf8"),
  ) as unknown;
const example = () => read("roomplan-ingest.example.json") as RoomPlanIngest;

function failure(change: (data: RoomPlanIngest) => void) {
  const data = example();
  change(data);
  try {
    normalizeRoomPlan(parseIngest(data));
  } catch (error) {
    if (error instanceof ScanGeometryError) return error.message;
    throw error;
  }
  throw new Error("Expected the scan to be rejected.");
}

it("ships the normative ingest schema unchanged", () => {
  expect(schemaCopy).toEqual(read("roomplan-ingest.schema.json"));
});

it("converts the contract example into an asymmetric two-room plan", () => {
  const result = normalizeRoomPlan(parseIngest(example()));
  const [level] = result.document.levels;
  const points = new Map(level!.nodes.map((node) => [node.id, node]));
  const xs = level!.nodes.map((node) => node.x);
  const ys = level!.nodes.map((node) => node.y);
  // Apple -Z is plan +Y; the plan is not mirrored.
  expect([Math.min(...xs), Math.max(...xs)]).toEqual([0, 7000]);
  expect([Math.min(...ys), Math.max(...ys)]).toEqual([0, 3000]);
  expect(result).toMatchObject({
    roomCount: 2,
    wallCount: 7,
    ceilingHeightMm: 2800,
    defaultWallThicknessMm: 150,
  });
  expect(level!.ceilingHeightMm).toBeNull();
  expect(level!.rooms.map((room) => room.type).sort()).toEqual([
    "kitchen",
    "living",
  ]);
  const door = level!.openings.find((opening) => opening.kind === "door")!;
  const host = level!.walls.find((wall) => wall.id === door.wallId)!;
  expect(points.get(host.startNodeId)).toMatchObject({ x: 4000, y: 0 });
  expect(points.get(host.endNodeId)).toMatchObject({ x: 4000, y: 3000 });
  expect(door).toMatchObject({
    offsetMm: 1050,
    widthMm: 900,
    heightMm: 2100,
    sillHeightMm: 0,
  });
  expect(
    level!.openings.find((opening) => opening.kind === "window"),
  ).toMatchObject({ widthMm: 1200, sillHeightMm: 1000 });
  expect(level!.walls.every((wall) => wall.source.kind === "scan")).toBe(true);
  expect(
    validateFloorplan(
      {
        ...result.document,
        levels: [{ ...level!, ceilingHeightMm: result.ceilingHeightMm }],
      },
      { stage: "final" },
    ).issues.filter((issue) => issue.severity === "error"),
  ).toEqual([]);
  // The same scan always yields the same identifiers.
  expect(normalizeRoomPlan(parseIngest(example())).document).toEqual(
    result.document,
  );
});

it("merges a repeated wall face and keeps one physical wall", () => {
  const data = example();
  data.structure.walls.push({
    ...structuredClone(data.structure.walls[1]!),
    appleId: "00000000-0000-4000-8000-000000000099",
  });
  expect(normalizeRoomPlan(parseIngest(data)).wallCount).toBe(7);
});

it("blocks ambiguous, open, tilted and unsupported geometry", () => {
  expect(
    failure((data) => {
      data.structure.walls[2]!.transform[3]![2] = -3.5;
    }),
  ).toMatch(/enclose|gap|closed/i);
  expect(
    failure((data) => {
      const face = structuredClone(data.structure.walls[1]!);
      face.appleId = "00000000-0000-4000-8000-000000000099";
      face.transform[3]![0]! += 0.08;
      data.structure.walls.push(face);
    }),
  ).toMatch(/too close/);
  expect(
    failure((data) => {
      data.structure.walls[0]!.transform[0] = [2, 0, 0, 0];
    }),
  ).toMatch(/scaled or mirrored/);
  expect(
    failure((data) => {
      data.structure.walls[0]!.transform[3]![1] = 1.9;
    }),
  ).toMatch(/floor/);
  expect(
    failure((data) => {
      data.structure.walls[0]!.story = 1;
    }),
  ).toMatch(/one floor/);
  expect(
    failure((data) => {
      data.structure.doors[0]!.transform[3]![0] = 2;
    }),
  ).toMatch(/exactly one wall/);
});

it("rejects payloads outside the ingest contract", () => {
  const code = (change: (data: Record<string, unknown>) => void) => {
    const data = example() as unknown as Record<string, unknown>;
    change(data);
    try {
      parseIngest(data);
    } catch (error) {
      return (error as { body: { code: string } }).body.code;
    }
  };
  expect(code((data) => (data.schemaVersion = 2))).toBe(
    "UNSUPPORTED_SCAN_VERSION",
  );
  expect(code((data) => (data.floorCount = 2))).toBe(
    "INVALID_FLOORPLAN_SCHEMA",
  );
  expect(code((data) => (data.surprise = true))).toBe(
    "INVALID_FLOORPLAN_SCHEMA",
  );
});
