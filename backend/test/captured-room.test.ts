import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { parseCapturedRoom } from "../src/scan/captured-room.js";
import { normalizeRoomPlan, ScanGeometryError } from "../src/scan/roomplan.js";
import { capturedRoom } from "./captured-room.fixture.js";

const scanId = "00000000-0000-4000-8000-0000000000aa";
const convert = (input: unknown) =>
  normalizeRoomPlan(parseCapturedRoom(input, scanId));

function geometryFailure(
  change: (data: ReturnType<typeof capturedRoom>) => void,
) {
  const data = capturedRoom();
  change(data);
  try {
    convert(data);
  } catch (error) {
    if (error instanceof ScanGeometryError) return error.message;
    throw error;
  }
  throw new Error("Expected the scan to be rejected.");
}

const code = (input: unknown) => {
  try {
    parseCapturedRoom(input, scanId);
  } catch (error) {
    return (error as { body: { code: string } }).body.code;
  }
};

it("converts an export exactly as Apple encodes it", () => {
  const result = convert(capturedRoom());
  const [level] = result.document.levels;
  expect(result).toMatchObject({
    roomCount: 1,
    wallCount: 4,
    ceilingHeightMm: 2800,
  });
  // Scanned faces are treated as centrelines, as the ingest contract does.
  expect(level!.rooms[0]!.areaSqMm).toBe(3850 * 2850);
  expect(level!.walls.map((wall) => wall.heightMm)).toEqual([
    2800, 2800, 2800, 2800,
  ]);
  expect(level!.openings).toMatchObject([
    { kind: "door", widthMm: 900, heightMm: 2100, sillHeightMm: 0 },
    { kind: "window", widthMm: 1200, heightMm: 1000, sillHeightMm: 1000 },
  ]);
  expect(result.warnings.join(" ")).toMatch(/stepped outline/);
  // No room list in a single-room export, so no space count to disagree with.
  expect(result.warnings.join(" ")).not.toMatch(/scanner captured/);
});

it("accepts an export that omits Swift's nil optionals", () => {
  const omitted = new Set(["curve", "parentIdentifier", "polygonCorners"]);
  const data: unknown = JSON.parse(
    JSON.stringify(capturedRoom(), (key, value: unknown) =>
      omitted.has(key) &&
      (value === null || (Array.isArray(value) && !value.length))
        ? undefined
        : value,
    ),
  );
  expect(convert(data)).toMatchObject({ roomCount: 1, wallCount: 4 });
});

it("accepts a merged structure with its room list and section labels", () => {
  const result = convert({
    ...capturedRoom(),
    identifier: randomUUID(),
    version: 2,
    rooms: [{ identifier: randomUUID(), walls: [] }],
    sections: [{ label: "bedroom", center: [2, 0, -1.5], story: 0 }],
  });
  expect(result.document.levels[0]!.rooms[0]!.type).toBe("bedroom");
});

it("blocks geometry it cannot represent", () => {
  expect(
    geometryFailure((data) => {
      data.walls[0]!.polygonCorners[2] = [1.5, 1.25, 0];
    }),
  ).toMatch(/sloped/);
  expect(
    geometryFailure((data) => {
      data.walls[1]!.curve = { radius: 1 };
    }),
  ).toMatch(/Curved walls/);
});

it("rejects files that are not a RoomPlan export", () => {
  const repeated = capturedRoom();
  repeated.walls[1]!.identifier = repeated.walls[0]!.identifier;
  for (const input of [
    null,
    {},
    { walls: [] },
    { walls: [{ identifier: "x" }] },
    repeated,
  ])
    expect(code(input)).toBe("INVALID_FLOORPLAN_SCHEMA");
});

it("accepts a structure whose rooms have no identifier", () => {
  const data = { ...capturedRoom(), rooms: [{ story: 0 }, { story: 0 }] };
  expect(convert(data)).toMatchObject({ roomCount: 1, wallCount: 4 });
});
