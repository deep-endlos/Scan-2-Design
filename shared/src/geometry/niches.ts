import {
  nicheError,
  type Level,
  type Opening,
  type Point,
} from "../contracts/floorplan.js";
import { along, distance, dot, left, subtract, unit } from "./math.js";
import { findArcs } from "./arc-chains.js";
import { structureOutline } from "./structural.js";

// Reject placements obscured by another wall, including T-junctions that
// don't split the host. Test the recess footprint on its actual face.
export function nichePlacementError(level: Level, o: Opening) {
  const n = o.niche;
  if (!n) return;
  const host = level.walls.find((w) => w.id === o.wallId);
  if (!host) return "Choose a wall for the niche.";
  const invalid = nicheError(o, host);
  if (invalid) return invalid;
  const nodes = new Map(level.nodes.map((p) => [p.id, p]));
  const a = nodes.get(host.startNodeId),
    b = nodes.get(host.endNodeId);
  const half = host.thicknessMm / 2;
  if (
    !a ||
    !b ||
    o.offsetMm < half ||
    o.offsetMm + o.widthMm > distance(a, b) - half + 1e-6
  )
    return "Leave at least half the wall thickness at each end of a niche.";
  if (findArcs(level).some((arc) => arc.wallIds.includes(host.id)))
    return "Choose a straight wall for a niche.";
  const axis = unit(a, b),
    normal = left(axis);
  const center = along(
    along(a, axis, o.offsetMm + o.widthMm / 2),
    normal,
    (n.side === "A" ? 1 : -1) * (half - n.depthMm / 2),
  );
  const overlaps = (points: Point[]) => {
    const axes = [
      axis,
      normal,
      ...points.flatMap((p, i) => {
        const q = points[(i + 1) % points.length]!;
        return distance(p, q) > 1e-6 ? [left(unit(p, q))] : [];
      }),
    ];
    return axes.every((dir) => {
      const extent =
        (Math.abs(dot(dir, axis)) * o.widthMm +
          Math.abs(dot(dir, normal)) * n.depthMm) /
        2;
      const projections = points.map((p) => dot(subtract(p, center), dir));
      return (
        Math.min(...projections) < extent - 1e-6 &&
        Math.max(...projections) > -extent + 1e-6
      );
    });
  };
  for (const wall of level.walls) {
    if (wall.id === host.id || (wall.heightMm ?? Infinity) <= o.sillHeightMm)
      continue;
    const p = nodes.get(wall.startNodeId),
      q = nodes.get(wall.endNodeId);
    if (!p || !q || distance(p, q) < 1e-6) continue;
    const v = left(unit(p, q)),
      h = wall.thicknessMm / 2;
    if (
      overlaps([
        along(p, v, h),
        along(q, v, h),
        along(q, v, -h),
        along(p, v, -h),
      ])
    )
      return "Move the niche clear of the wall junction.";
  }
  for (const s of level.structural) {
    if (
      s.status === "dismissed" ||
      s.elevation.topMm <= o.sillHeightMm ||
      s.elevation.bottomMm >= o.sillHeightMm + o.heightMm
    )
      continue;
    if (overlaps(structureOutline(s)))
      return "Move the niche clear of the column or beam.";
  }
}
