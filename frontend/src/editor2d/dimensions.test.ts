import { describe, expect, it } from "vitest";
import { insideRoom, roomSides } from "../studio/dimensions";

describe("room side dimensions", () => {
  it("measures each inside side once, merging runs split by T-junctions", () => {
    // 4470 × 3530 room whose top edge has an extra point from a T-junction.
    const sides = roomSides({
      polygon: [
        { x: 0, y: 0 },
        { x: 4470, y: 0 },
        { x: 4470, y: 3530 },
        { x: 2000, y: 3530 },
        { x: 0, y: 3530 },
      ],
    });
    expect(sides.map((s) => Math.round(s.lengthMm))).toEqual([4470, 3530, 4470, 3530]);
    // Inward normals point into the room.
    expect(sides[0]!.inward).toEqual({ x: -0, y: 1 });
  });
  it("handles clockwise rings and L-shapes", () => {
    const sides = roomSides({
      polygon: [
        { x: 0, y: 0 },
        { x: 0, y: 4000 },
        { x: 2000, y: 4000 },
        { x: 2000, y: 2000 },
        { x: 4000, y: 2000 },
        { x: 4000, y: 0 },
      ],
    });
    expect(sides).toHaveLength(6);
    const left = sides.find((s) => s.a.x === 0 && s.b.x === 0)!;
    expect(left.inward.x).toBeGreaterThan(0);
  });
  it("keeps dragged names inside the floor, not in holes", () => {
    const room = {
      polygon: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
        { x: 4000, y: 4000 },
        { x: 0, y: 4000 },
      ],
      holes: [
        [
          { x: 1000, y: 1000 },
          { x: 2000, y: 1000 },
          { x: 2000, y: 2000 },
          { x: 1000, y: 2000 },
        ],
      ],
    };
    expect(insideRoom(room, { x: 3000, y: 3000 })).toBe(true);
    expect(insideRoom(room, { x: 1500, y: 1500 })).toBe(false);
    expect(insideRoom(room, { x: 5000, y: 3000 })).toBe(false);
  });
});
