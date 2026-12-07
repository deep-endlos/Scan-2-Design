import {
  DEFAULT_SNAP_TOLERANCE_MM,
  DOUBLE_LINE_SPACING_MM,
  type Point,
} from "@scan-design/shared";
import { SourceProcessingError } from "../worker/source/error.js";
import { axis, comparePoints, cross, distance, subtract } from "./vectors.js";

export interface Segment {
  a: Point;
  b: Point;
  layer: string;
  ref: string;
}
export interface WallRun extends Segment {
  thicknessMm: number;
}

export interface WallFaceCandidate {
  first: Segment;
  second: Segment;
  spacingMm: number;
  overlapMm: number;
  coverage: number;
}
type Interval = [start: number, end: number];
const SNAP = DEFAULT_SNAP_TOLERANCE_MM;
const MIN_LENGTH = 1e-5;
const PARALLEL_SINE = Math.sin(Math.PI / 90);
const WORK_LIMIT = 10_000_000;

function checkWork(count: number) {
  if (count > WORK_LIMIT)
    throw new SourceProcessingError(
      "JOB_TIMEOUT",
      "The drawing exceeds the wall matching complexity limit.",
    );
}

export function orderSegment<T extends Segment>(segment: T): T {
  return comparePoints(segment.a, segment.b) <= 0
    ? segment
    : { ...segment, a: segment.b, b: segment.a };
}

export function pairWallFaces(
  input: Segment[],
  unpaired: (segment: Segment) => void,
  onCandidate?: (candidate: WallFaceCandidate) => void,
): WallRun[] {
  const faces = input
    .map(orderSegment)
    .sort((a, b) => comparePoints(a.a, b.a))
    .map((segment, index) => {
      const line = axis(segment.a, segment.b);
      return { segment, index, line, free: [[0, line.length]] as Interval[] };
    });
  type Face = (typeof faces)[number];
  const candidates: {
    firstFace: Face;
    secondFace: Face;
    spacing: number;
    overlap: number;
    coverage: number;
  }[] = [];
  let work = 0;
  for (const firstFace of faces) {
    const { segment: face, line: first } = firstFace;
    for (let j = firstFace.index + 1; j < faces.length; j++) {
      const secondFace = faces[j];
      if (!secondFace) break;
      const { segment: other, line: second } = secondFace;
      checkWork(++work);
      if (other.a.x > Math.max(face.a.x, face.b.x) + DOUBLE_LINE_SPACING_MM.max)
        break;
      if (Math.abs(cross(first.direction, second.direction)) > PARALLEL_SINE)
        continue;
      const projections = [first.along(other.a), first.along(other.b)];
      const start = Math.max(0, Math.min(...projections));
      const end = Math.min(first.length, Math.max(...projections));
      if (end - start < SNAP) continue;
      const near = second.across(first.at(start));
      const far = second.across(first.at(end));
      const min = Math.min(Math.abs(near), Math.abs(far));
      const max = Math.max(Math.abs(near), Math.abs(far));
      if (
        near * far <= 0 ||
        min < DOUBLE_LINE_SPACING_MM.min ||
        max > DOUBLE_LINE_SPACING_MM.max ||
        max - min > SNAP
      )
        continue;
      if (candidates.length >= 250_000)
        throw new SourceProcessingError(
          "JOB_MEMORY_LIMIT_EXCEEDED",
          "The drawing has too many overlapping wall-face candidates.",
        );
      const overlap = end - start;
      candidates.push({
        firstFace,
        secondFace,
        spacing: (min + max) / 2,
        overlap,
        coverage: overlap / Math.min(first.length, second.length),
      });
    }
  }

  candidates.sort(
    (a, b) =>
      b.overlap - a.overlap ||
      b.coverage - a.coverage ||
      a.spacing - b.spacing ||
      a.firstFace.index - b.firstFace.index ||
      a.secondFace.index - b.secondFace.index,
  );
  const paired: WallRun[] = [];
  function consume(face: Face, start: number, end: number) {
    face.free = face.free.flatMap(([lo, hi]) => {
      if (end <= lo || start >= hi) return [[lo, hi]];
      const remaining: Interval[] = [];
      if (start - lo > SNAP) remaining.push([lo, start]);
      if (hi - end > SNAP) remaining.push([end, hi]);
      return remaining;
    });
  }

  for (const {
    firstFace,
    secondFace,
    spacing,
    overlap,
    coverage,
  } of candidates) {
    onCandidate?.({
      first: firstFace.segment,
      second: secondFace.segment,
      spacingMm: spacing,
      overlapMm: overlap,
      coverage,
    });
    const first = firstFace.line;
    const second = secondFace.line;
    for (const [lo, hi] of firstFace.free) {
      for (const [otherLo, otherHi] of secondFace.free) {
        checkWork(++work);
        const a = first.along(second.at(otherLo));
        const b = first.along(second.at(otherHi));
        const start = Math.max(lo, Math.min(a, b));
        const end = Math.min(hi, Math.max(a, b));
        if (end - start < SNAP) continue;
        const secondStart = second.along(first.at(start));
        const secondEnd = second.along(first.at(end));
        consume(firstFace, start, end);
        consume(
          secondFace,
          Math.min(secondStart, secondEnd),
          Math.max(secondStart, secondEnd),
        );
        const lateral =
          -second.across(first.at((start + end) / 2)) *
          Math.sign(
            first.direction.x * second.direction.x +
              first.direction.y * second.direction.y,
          );
        paired.push({
          ...firstFace.segment,
          a: first.at(start, lateral / 2),
          b: first.at(end, lateral / 2),
          thicknessMm: Math.abs(lateral),
          ref: `${firstFace.segment.ref}+${secondFace.segment.ref}`,
        });
      }
    }
  }
  for (const face of faces) if (face.free.length) unpaired(face.segment);
  return paired;
}

function extendFaceJunctions(runs: WallRun[]) {
  return runs.map((run, index) => {
    const line = axis(run.a, run.b);
    const limits: [number, number] = [0, line.length];
    const scores: [number, number] = [Infinity, Infinity];
    for (const [otherIndex, other] of runs.entries()) {
      checkWork(index * runs.length + otherIndex);
      if (index === otherIndex) continue;
      const otherLine = axis(other.a, other.b);
      const angle = cross(line.direction, otherLine.direction);
      if (Math.abs(angle) < 0.5) continue;
      const offset = subtract(other.a, run.a);
      const along = cross(offset, otherLine.direction) / angle;
      const onOther = cross(offset, line.direction) / angle;
      const reach = (run.thicknessMm + other.thicknessMm) / 2 + SNAP;
      if (onOther < -reach || onOther > otherLine.length + reach) continue;
      const side = along < line.length / 2 ? 0 : 1;
      const change = Math.abs(along - limits[side]);
      const score = Math.abs(along - (side ? line.length : 0));
      if (change <= reach && score < scores[side] && score < line.length / 2) {
        limits[side] = along;
        scores[side] = score;
      }
    }
    return { ...run, a: line.at(limits[0]), b: line.at(limits[1]) };
  });
}

export function wallTopology(
  input: WallRun[],
  doubleLine: boolean,
  duplicate: (run: WallRun) => void,
  degenerate: (run: WallRun) => void,
) {
  const runs = doubleLine ? extendFaceJunctions(input) : input;
  const cells = new Map<string, Point[]>();
  const coordinate = (n: number) => Math.floor(n / SNAP);
  const cell = (x: number, y: number) => `${x},${y}`;
  function snap(p: Point) {
    const x = coordinate(p.x);
    const y = coordinate(p.y);
    let best = p;
    let nearest = Infinity;
    for (let i = x - 1; i <= x + 1; i++) {
      for (let j = y - 1; j <= y + 1; j++) {
        for (const q of cells.get(cell(i, j)) ?? []) {
          const delta = distance(p, q);
          if (delta <= SNAP && delta < nearest) {
            best = q;
            nearest = delta;
          }
        }
      }
    }
    if (nearest === Infinity) {
      const key = cell(x, y);
      const bucket = cells.get(key) ?? [];
      bucket.push(p);
      cells.set(key, bucket);
    }
    return best;
  }

  const snapped = runs.map((run) =>
    orderSegment({ ...run, a: snap(run.a), b: snap(run.b) }),
  );
  const nodes = [...cells.values()].flat();
  const incident = new Map<Point, Set<number>>();
  snapped.forEach((run, index) => {
    for (const node of [run.a, run.b]) {
      const entries = incident.get(node) ?? new Set<number>();
      entries.add(index);
      incident.set(node, entries);
    }
  });
  const tee = new Map<Point, { run: number; point: Point; delta: number }>();
  let work = 0;
  for (const [index, run] of snapped.entries()) {
    if (distance(run.a, run.b) < MIN_LENGTH) continue;
    const line = axis(run.a, run.b);
    for (const node of nodes) {
      checkWork(++work);
      if (incident.get(node)?.has(index)) continue;
      const along = line.along(node);
      if (along <= SNAP || along >= line.length - SNAP) continue;
      const point = line.at(along);
      const delta = distance(point, node);
      if (delta > SNAP || delta >= (tee.get(node)?.delta ?? Infinity)) continue;
      tee.set(node, { run: index, point, delta });
    }
  }

  const splits = new Map<number, Point[]>();
  for (const { run, point } of tee.values()) {
    const points = splits.get(run) ?? [];
    points.push(point);
    splits.set(run, points);
  }
  const seen = new Set<string>();
  return snapped.flatMap((run, index) => {
    const a = tee.get(run.a)?.point ?? run.a;
    const b = tee.get(run.b)?.point ?? run.b;
    if (distance(a, b) < MIN_LENGTH) {
      degenerate(run);
      return [];
    }
    const line = axis(a, b);
    const points = [
      a,
      ...(splits.get(index) ?? []).sort(
        (p, q) => line.along(p) - line.along(q),
      ),
      b,
    ];
    const segments: WallRun[] = [];
    for (const [i, start] of points.entries()) {
      const end = points[i + 1];
      if (!end || distance(start, end) < MIN_LENGTH) continue;
      const segment = orderSegment({ ...run, a: start, b: end });
      const key = JSON.stringify([segment.a, segment.b]);
      if (seen.has(key)) duplicate(run);
      else {
        seen.add(key);
        segments.push(segment);
      }
    }
    return segments;
  });
}
