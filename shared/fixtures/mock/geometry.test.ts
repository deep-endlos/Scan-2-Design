import { expect, it } from "vitest";
import { floorplanFixtures } from "../index.js";
import { validateMockFloorplan } from "./geometry.js";

it.each([
  ["simple-1bhk", true, true],
  ["l-shaped-2bhk", true, true],
  ["with-columns", true, false],
  ["broken-gaps", false, false],
] as const)(
  "validates %s for review (%s) and final (%s)",
  (name, review, final) => {
    const document = floorplanFixtures[name];
    expect(validateMockFloorplan(document, "review").passed).toBe(review);
    expect(validateMockFloorplan(document, "final").passed).toBe(final);
  },
);

it("reports the midpoint of the gap and requires opening clearance in review", () => {
  const gap = validateMockFloorplan(floorplanFixtures["broken-gaps"], "review");
  expect(gap.issues).toContainEqual(
    expect.objectContaining({
      code: "OPEN_ROOM_LOOP",
      point: { x: 2000, y: 0 },
    }),
  );
  const document = structuredClone(floorplanFixtures["simple-1bhk"]);
  document.levels[0]!.openings[0]!.heightMm = 3000;
  const review = validateMockFloorplan(document, "review");
  expect(review).toMatchObject({
    passed: false,
    issues: [
      expect.objectContaining({
        code: "OPENING_ABOVE_WALL",
        severity: "error",
      }),
    ],
  });
});
