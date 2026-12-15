import { expect, it } from "vitest";
import { roomLabelPosition } from "./room-label";
import type { Level } from "@scan-design/shared";
it("places a room label outside its courtyard", () => {
  const ring = (a: number, b: number) => [
    { x: a, y: a },
    { x: a, y: b },
    { x: b, y: b },
    { x: b, y: a },
  ];
  const room = {
    polygon: ring(0, 100),
    holes: [ring(25, 75)],
  } as Level["rooms"][number];
  expect(roomLabelPosition(room, 0, 100)).toEqual({ x: 50, y: 20, width: 100 });
});
