import type { PlacedItem } from "../contracts/catalogue.js";
import type { Level, PlanFixture, Point } from "../contracts/floorplan.js";
import { strictlyInside } from "./math.js";
import { boxTouches, floorHost, footprint } from "./studio.js";
import { structureOutline } from "./structural.js";

type Size = { widthMm: number; depthMm?: number; heightMm: number };

/** Lets furniture stand flush against a wall or another item. */
const CLEARANCE_MM = 2;

function box(
  {
    id,
    x,
    y,
    rotationDeg,
  }: Omit<PlacedItem, "levelId" | "assetId" | "revision">,
  size: Size,
  insetMm = 0,
): PlanFixture {
  const inset = (v: number) => Math.max(1, v - 2 * insetMm);
  return {
    id,
    kind: "straight",
    center: { x, y },
    rotationDeg,
    widthMm: inset(size.widthMm),
    depthMm: inset(size.depthMm ?? size.widthMm),
    heightMm: size.heightMm,
  };
}

/** Corners of a placed item, counter-clockwise from its front left. */
export const itemFootprint = (
  item: Parameters<typeof box>[0],
  size: Size,
): Point[] => footprint(box(item, size));

/** Why an item does not fit where it stands, or undefined when it does. */
export function placementIssue(
  level: Level,
  item: PlacedItem,
  size: Size,
  others: { item: PlacedItem; size: Size }[],
): string | undefined {
  const own = box(item, size, CLEARANCE_MM);
  const hits = (ring: Point[]) =>
    boxTouches(own, ring) || strictlyInside(own.center, ring);
  if (!floorHost(level, own))
    return "This item crosses a wall or stands outside a room.";
  if (
    level.structural.some(
      (s) =>
        s.status !== "dismissed" &&
        s.kind === "column" &&
        hits(structureOutline(s)),
    )
  )
    return "This item overlaps a column.";
  if (level.fixtures?.some((f) => f.kind !== "void" && hits(footprint(f))))
    return "This item overlaps a built-in fixture.";
  if (
    others.some(
      (o) =>
        o.item.id !== item.id &&
        o.item.levelId === item.levelId &&
        hits(footprint(box(o.item, o.size, CLEARANCE_MM))),
    )
  )
    return "This item overlaps other furniture.";
  return undefined;
}
