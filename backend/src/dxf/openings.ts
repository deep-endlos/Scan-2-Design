import {
  DEFAULT_SNAP_TOLERANCE_MM,
  type Opening,
  type Point,
} from "@scan-design/shared";
import { SourceProcessingError } from "../worker/source/error.js";
import { axis, cross, distance } from "./vectors.js";
import { orderSegment, type WallRun } from "./walls.js";

export interface OpeningHint {
  kind: "door" | "window";
  ref: string;
  layer: string;
  points: Point[];
  arcCenter?: Point;
  gap?: [Point, Point];
}

export type OpeningDecision =
  | { status: "attached" | "duplicate"; opening: Opening }
  | { status: "no_wall" }
  | { status: "conflict"; opening: Opening };

const SNAP = DEFAULT_SNAP_TOLERANCE_MM;
const ATTACH_MM = 150;

export function bridgeDoorGaps(input: WallRun[], hints: OpeningHint[]) {
  const runs = [...input];
  let work = 0;
  for (const hint of hints) {
    if (hint.kind !== "door" || !hint.arcCenter) continue;
    const arcStart = hint.points[0];
    const arcEnd = hint.points.at(-1);
    if (!arcStart || !arcEnd) continue;
    const radius = Math.max(
      distance(hint.arcCenter, arcStart),
      distance(hint.arcCenter, arcEnd),
    );
    if (radius < 300 || radius > 2400) continue;
    let best:
      | {
          i: number;
          j: number;
          run: WallRun;
          gap: [Point, Point];
          score: number;
        }
      | undefined;
    for (const [i, first] of runs.entries()) {
      const line = axis(first.a, first.b);
      if (
        Math.abs(line.across(hint.arcCenter)) >
        ATTACH_MM + first.thicknessMm / 2
      )
        continue;
      const center = line.along(hint.arcCenter);
      const nearEnd = Math.abs(center - line.length) < Math.abs(center);
      if (
        Math.min(Math.abs(center), Math.abs(center - line.length)) > ATTACH_MM
      )
        continue;
      const near = nearEnd ? first.b : first.a;
      const far = nearEnd ? first.a : first.b;
      for (const [j, second] of runs.entries()) {
        if (++work > 10_000_000)
          throw new SourceProcessingError(
            "JOB_TIMEOUT",
            "The drawing exceeds the door gap matching complexity limit.",
          );
        if (i === j || Math.abs(first.thicknessMm - second.thicknessMm) > SNAP)
          continue;
        const secondLine = axis(second.a, second.b);
        if (
          Math.abs(cross(line.direction, secondLine.direction)) > 0.015 ||
          Math.max(
            Math.abs(line.across(second.a)),
            Math.abs(line.across(second.b)),
          ) > SNAP
        )
          continue;
        const [next, end] =
          distance(near, second.a) <= distance(near, second.b)
            ? [second.a, second.b]
            : [second.b, second.a];
        const gap = (line.along(next) - line.along(near)) * (nearEnd ? 1 : -1);
        if (gap < 300 || Math.abs(gap - radius) > Math.max(100, radius * 0.15))
          continue;
        const arcFit = Math.min(
          distance(next, arcStart),
          distance(next, arcEnd),
        );
        if (arcFit > ATTACH_MM + first.thicknessMm / 2) continue;
        const score =
          arcFit + Math.abs(gap - radius) + distance(near, hint.arcCenter);
        if (!best || score < best.score) {
          best = {
            i,
            j,
            score,
            gap: [near, next],
            run: orderSegment({
              ...first,
              a: far,
              b: line.at(line.along(end)),
              ref: `${first.ref}+${second.ref}`,
            }),
          };
        }
      }
    }
    if (!best) continue;
    hint.gap = best.gap;
    runs[best.i] = best.run;
    runs.splice(best.j, 1);
  }
  return runs;
}

export function attachOpenings(
  walls: (WallRun & { id: string })[],
  hints: OpeningHint[],
  unattached: (hint: OpeningHint) => void,
  makeId: (seed: string) => string,
  onDecision?: (hint: OpeningHint, decision: OpeningDecision) => void,
): Opening[] {
  const openings: Opening[] = [];
  const occupied = new Map<string, Opening[]>();
  let work = 0;
  for (const hint of hints) {
    let best:
      | { wallId: string; start: number; width: number; score: number }
      | undefined;
    for (const wall of walls) {
      if (++work > 10_000_000)
        throw new SourceProcessingError(
          "JOB_TIMEOUT",
          "The drawing exceeds the opening attachment complexity limit.",
        );
      const line = axis(wall.a, wall.b);
      let lo = Infinity;
      let hi = -Infinity;
      let closest = Infinity;
      let minAcross = Infinity;
      let maxAcross = -Infinity;
      for (const point of hint.gap ?? hint.points) {
        const along = line.along(point);
        const across = line.across(point);
        lo = Math.min(lo, along);
        hi = Math.max(hi, along);
        minAcross = Math.min(minAcross, across);
        maxAcross = Math.max(maxAcross, across);
        closest = Math.min(closest, Math.abs(across));
      }
      if (minAcross <= 0 && maxAcross >= 0) closest = 0;
      if (hint.arcCenter && !hint.gap)
        closest = Math.abs(line.across(hint.arcCenter));
      if (
        closest > ATTACH_MM + wall.thicknessMm / 2 ||
        lo < -SNAP ||
        hi > line.length + SNAP
      )
        continue;
      const start = Math.max(0, lo);
      const width = Math.min(line.length, hi) - start;
      if (width < 50) continue;
      const score = closest + Math.max(0, -lo, hi - line.length);
      if (!best || score < best.score)
        best = { wallId: wall.id, start, width, score };
    }
    if (!best) {
      unattached(hint);
      onDecision?.(hint, { status: "no_wall" });
      continue;
    }
    const { wallId, start, width } = best;
    const siblings = occupied.get(wallId) ?? [];
    const overlapping = siblings.find(
      (opening) =>
        start < opening.offsetMm + opening.widthMm &&
        start + width > opening.offsetMm,
    );
    if (overlapping) {
      const conflict =
        overlapping.kind !== hint.kind ||
        Math.abs(overlapping.offsetMm - start) > SNAP ||
        Math.abs(overlapping.widthMm - width) > SNAP;
      if (conflict) unattached(hint);
      onDecision?.(hint, {
        status: conflict ? "conflict" : "duplicate",
        opening: overlapping,
      });
      continue;
    }
    const opening: Opening = {
      id: makeId(JSON.stringify([hint.ref, wallId, start, width])),
      wallId,
      kind: hint.kind,
      offsetMm: start,
      widthMm: width,
      heightMm: hint.kind === "door" ? 2100 : 1200,
      sillHeightMm: hint.kind === "door" ? 0 : 900,
    };
    openings.push(opening);
    siblings.push(opening);
    occupied.set(wallId, siblings);
    onDecision?.(hint, { status: "attached", opening });
  }
  return openings;
}
