import {
  booleanOpDWithPolyTree,
  ClipType,
  FillRule,
  PolyTreeD,
  type PathD,
  type PolyPathD,
} from "clipper2-ts";

export type Pair = [number, number];
export type Polygon = Pair[][];

// Fixed sub-millimetre precision keeps intersecting diagonal strips and their
// aperture edges consistent across independently clipped height bands.
const PRECISION = 6;

function rings(polygons: Polygon[]): PathD[] {
  return polygons.flatMap((polygon) =>
    polygon.map((ring) => ring.slice(0, -1).map(([x, y]) => ({ x, y }))),
  );
}

function closed(path: PathD): Pair[] {
  return path.concat(path[0]!).map(({ x, y }) => [x, y]);
}

function clip(
  type: ClipType,
  subject: Polygon[],
  masks: Polygon[] = [],
): Polygon[] {
  const tree = new PolyTreeD();
  booleanOpDWithPolyTree(
    type,
    rings(subject),
    masks.length ? rings(masks) : null,
    tree,
    FillRule.NonZero,
    PRECISION,
  );
  const result: Polygon[] = [];

  function visit(parent: PolyPathD) {
    for (let i = 0; i < parent.count; i++) {
      const solid = parent.child(i);
      const polygon = [closed(solid.poly!)];
      for (let j = 0; j < solid.count; j++) {
        const hole = solid.child(j);
        polygon.push(closed(hole.poly!));
        visit(hole);
      }
      result.push(polygon);
    }
  }

  visit(tree);
  return result;
}

export function union(polygons: Polygon[]): Polygon[] {
  return clip(ClipType.Union, polygons);
}

export function intersect(polygon: Polygon, mask: Polygon): Polygon[] {
  return clip(ClipType.Intersection, [polygon], [mask]);
}

export function difference(polygon: Polygon, masks: Polygon[]): Polygon[] {
  return masks.length ? clip(ClipType.Difference, [polygon], masks) : [polygon];
}
