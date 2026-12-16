import { structureOutline } from "@scan-design/shared/geometry";
import type { Level, Point, CadEditableDraft } from "@scan-design/shared";
import { boundsOf, pixelToPlan } from "./coordinates";
type CadLevel = CadEditableDraft["level"];
export function levelBounds(
  level: Level,
  image?: HTMLImageElement,
  cadLevel?: CadLevel,
) {
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const extents: Point[] = [...level.nodes];
  for (const wall of level.walls) {
    const half = wall.thicknessMm / 2;
    for (const id of [wall.startNodeId, wall.endNodeId]) {
      const node = nodes.get(id);
      if (node)
        extents.push(
          { x: node.x - half, y: node.y - half },
          { x: node.x + half, y: node.y + half },
        );
    }
  }
  for (const room of level.rooms) extents.push(...room.polygon);
  for (const item of cadLevel?.structural ?? level.structural) {
    if (item.status !== "dismissed") extents.push(...structureOutline(item));
  }
  if (image && level.underlay) {
    const w = image.naturalWidth;
    const h = image.naturalHeight;
    for (const pixel of [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: h },
      { x: 0, y: h },
    ]) {
      extents.push(pixelToPlan(pixel, level.underlay));
    }
  }
  return boundsOf(extents);
}
