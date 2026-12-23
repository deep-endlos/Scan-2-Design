import type {
  CatalogueAsset,
  ItemSize,
  PlacedItem,
} from "../contracts/catalogue.js";
import type { Level, Point } from "../contracts/floorplan.js";
import {
  along,
  bounds,
  cross,
  distance,
  dot,
  left,
  lineParameters,
  signedArea,
  simplifyRing,
  strictlyInside,
  subtract,
  unit,
} from "./math.js";
import { footprint } from "./studio.js";
import { structureOutline } from "./structural.js";

/** What placement needs to know about a catalogue item. */
export type ItemKind = Pick<
  CatalogueAsset,
  "dimensions" | "mount" | "mountHeightMm" | "resize"
>;
export interface Neighbour {
  item: PlacedItem;
  kind: ItemKind;
}
/** The room geometry. CAD plans pass the structure held in their draft. */
export type Space = Pick<
  Level,
  "id" | "rooms" | "walls" | "nodes" | "openings" | "fixtures"
> & {
  ceilingHeightMm?: number | null;
  structural: readonly (Parameters<typeof structureOutline>[0] & {
    kind: string;
    status: string;
  })[];
};
export interface Guide {
  kind: "wall" | "align";
  a: Point;
  b: Point;
}
export interface Fit {
  item: PlacedItem;
  /** What the item snapped to, for drawing. */
  guides: Guide[];
}
export interface FitOptions {
  /** How close a snap has to be. 0 turns snapping off. */
  snapMm?: number;
  /** "back" puts the back to a nearby wall. "align" squares up to it. */
  turn?: "back" | "align";
  /** Moves along one direction only, in the room or on the wall it starts from. */
  axis?: { dir: Point; from: Point };
  /** Stays in the room around this point. No effect when it is in no room. */
  within?: Point | undefined;
}

/** Overlap that rounding to whole millimetres can cause. */
const SLACK_MM = 2;
const TOUCH_MM = 1.2;
const ALIGN_REACH_MM = 3000;
const DEFAULT_CEILING_MM = 2700;

export const turnTo = (deg: number) =>
  (Math.round((((deg % 360) + 360) % 360) * 100) / 100) % 360;

/** The size as placed, which is the asset's own unless it was changed. */
export function itemSize(item: Pick<PlacedItem, "size">, kind: ItemKind) {
  const { widthMm, depthMm = widthMm, heightMm } = kind.dimensions;
  return item.size ?? { widthMm, depthMm, heightMm };
}
const baseOf = (item: Pick<PlacedItem, "elevationMm">, kind: ItemKind) =>
  kind.mount === "wall" ? (item.elevationMm ?? kind.mountHeightMm ?? 0) : 0;

/** Unit vectors to the item's right and towards its back. */
export function itemAxes(rotationDeg: number) {
  const r = (rotationDeg * Math.PI) / 180;
  const u = { x: Math.cos(r), y: Math.sin(r) };
  return { u, v: left(u) };
}
function corners(at: Point, rotationDeg: number, size: ItemSize): Point[] {
  const { u, v } = itemAxes(rotationDeg);
  const w = size.widthMm / 2,
    d = size.depthMm / 2;
  return (
    [
      [-w, -d],
      [w, -d],
      [w, d],
      [-w, d],
    ] as const
  ).map(([a, b]) => along(along(at, u, a), v, b));
}
/** Corners of a placed item, counter-clockwise from its front left. */
export const itemFootprint = (
  item: Pick<PlacedItem, "x" | "y" | "rotationDeg" | "size">,
  kind: ItemKind,
): Point[] => corners(item, item.rotationDeg, itemSize(item, kind));

interface Edge {
  a: Point;
  b: Point;
  length: number;
  /** Along the wall, with the room on the left. */
  u: Point;
  /** Out of the room and into the wall. */
  out: Point;
}
interface Zone {
  edges: Edge[];
  inside: (p: Point) => boolean;
  box: ReturnType<typeof bounds>;
}
/** Rooms seldom change, and a drag asks for them on every pointer move. */
const zoneCache = new WeakMap<object, Zone[]>();
function zonesOf(space: Space): Zone[] {
  const known = zoneCache.get(space.rooms);
  if (known) return known;
  const zones = space.rooms.map((room): Zone => {
    const holes = room.holes ?? [];
    const edges = [room.polygon, ...holes].flatMap((raw, i) => {
      const ring = simplifyRing(raw);
      if (signedArea(ring) > 0 === i > 0) ring.reverse();
      return ring.map((a, k): Edge => {
        const b = ring[(k + 1) % ring.length]!;
        const u = unit(a, b);
        return { a, b, length: distance(a, b), u, out: { x: u.y, y: -u.x } };
      });
    });
    return {
      edges,
      inside: (p) =>
        strictlyInside(p, room.polygon) &&
        !holes.some((h) => strictlyInside(p, h)),
      box: bounds(room.polygon),
    };
  });
  zoneCache.set(space.rooms, zones);
  return zones;
}

function hull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const p of list) {
      while (
        out.length > 1 &&
        cross(subtract(out.at(-1)!, out.at(-2)!), subtract(p, out.at(-1)!)) <=
          1e-6
      )
        out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}
/** Every centre at which a box with these corner offsets would touch the shape. */
const swell = (shape: Point[], offsets: Point[]) =>
  hull(
    shape.flatMap((p) => offsets.map((o) => ({ x: p.x + o.x, y: p.y + o.y }))),
  );
/** How far inside a convex counter-clockwise ring a point lies. */
function depthIn(ring: Point[], p: Point) {
  let depth = Infinity;
  for (const [i, a] of ring.entries()) {
    const u = unit(a, ring[(i + 1) % ring.length]!);
    depth = Math.min(depth, cross(u, subtract(p, a)));
    if (depth <= 0) return depth;
  }
  return depth;
}

interface Solid {
  ring: Point[];
  issue: string;
}
/** Things built into the level that a box between these heights would meet. */
function solids(space: Space, bottomMm: number, topMm: number): Solid[] {
  return [
    ...space.structural.flatMap((s) =>
      s.status !== "dismissed" && s.kind === "column"
        ? {
            ring: hull(structureOutline(s)),
            issue: "This item overlaps a column.",
          }
        : [],
    ),
    ...(space.fixtures ?? []).flatMap((f) =>
      f.kind === "void"
        ? bottomMm > 0
          ? []
          : {
              ring: hull(footprint(f)),
              issue: "This item stands over an opening in the floor.",
            }
        : f.heightMm > bottomMm && topMm > 0
          ? {
              ring: hull(footprint(f)),
              issue: "This item overlaps a built-in fixture.",
            }
          : [],
    ),
  ];
}
/** Doors, windows and niches in the wall behind an edge, as spans along it. */
function gaps(space: Space, edge: Edge, bottomMm: number, topMm: number) {
  return space.openings.flatMap((o): [number, number][] => {
    if (o.sillHeightMm >= topMm || o.sillHeightMm + o.heightMm <= bottomMm)
      return [];
    const wall = space.walls.find((w) => w.id === o.wallId);
    const a = space.nodes.find((n) => n.id === wall?.startNodeId),
      b = space.nodes.find((n) => n.id === wall?.endNodeId);
    if (!wall || !a || !b || distance(a, b) < 1) return [];
    const u = unit(a, b);
    const away = dot(subtract(a, edge.a), edge.out);
    if (
      Math.abs(cross(u, edge.u)) > 0.03 ||
      away < -20 ||
      away > wall.thicknessMm + 20
    )
      return [];
    const count = o.niche?.count ?? 1;
    const reach = count * o.widthMm + (count - 1) * (o.niche?.spacingMm ?? 0);
    const s = dot(subtract(along(a, u, o.offsetMm), edge.a), edge.u),
      e = dot(subtract(along(a, u, o.offsetMm + reach), edge.a), edge.u);
    return [[Math.min(s, e), Math.max(s, e)]];
  });
}

/** The rooms an item may go to. */
function openTo(space: Space, within: Point | undefined) {
  const zones = zonesOf(space);
  const room = within && zones.find((z) => z.inside(within));
  return room ? [room] : zones;
}

/** The wall edge a hanging item has its back against. */
function hostEdge(space: Space, item: PlacedItem, size: ItemSize) {
  const { v } = itemAxes(item.rotationDeg);
  const back = along(item, v, size.depthMm / 2);
  for (const zone of zonesOf(space)) {
    if (!zone.inside(item)) continue;
    for (const edge of zone.edges) {
      const t = dot(subtract(back, edge.a), edge.u);
      if (
        dot(v, edge.out) > 0.9995 &&
        Math.abs(dot(subtract(back, edge.a), edge.out)) <= SLACK_MM + 1 &&
        t >= size.widthMm / 2 - SLACK_MM &&
        t <= edge.length - size.widthMm / 2 + SLACK_MM
      )
        return { edge, t };
    }
  }
  return undefined;
}

/**
 * Why an item may not be where it is: it leaves the room or enters something
 * solid. The server refuses to save these.
 */
export function boundaryIssue(
  space: Space,
  item: PlacedItem,
  kind: ItemKind,
): string | undefined {
  const size = itemSize(item, kind);
  const bottom = baseOf(item, kind),
    top = bottom + size.heightMm;
  const offsets = corners({ x: 0, y: 0 }, item.rotationDeg, size);
  if (kind.mount === "wall") {
    const host = hostEdge(space, item, size);
    if (!host) return "This item has to hang on a wall.";
    if (bottom < 0 || top > (space.ceilingHeightMm ?? DEFAULT_CEILING_MM))
      return "This item does not fit between the floor and the ceiling.";
    if (
      gaps(space, host.edge, bottom, top).some(
        ([a, b]) =>
          a < host.t + size.widthMm / 2 - SLACK_MM &&
          b > host.t - size.widthMm / 2 + SLACK_MM,
      )
    )
      return "This item covers a door or a window.";
  } else {
    const zone = zonesOf(space).find((z) => z.inside(item));
    if (
      !zone ||
      zone.edges.some(
        (e) => depthIn(swell([e.a, e.b], offsets), item) > SLACK_MM,
      )
    )
      return "This item crosses a wall or stands outside a room.";
  }
  return solids(space, bottom, top).find(
    (s) => depthIn(swell(s.ring, offsets), item) > SLACK_MM,
  )?.issue;
}

/** Why an item does not fit where it stands, or undefined when it does. */
export function placementIssue(
  space: Space,
  item: PlacedItem,
  kind: ItemKind,
  others: Neighbour[],
): string | undefined {
  const blocked = boundaryIssue(space, item, kind);
  if (blocked) return blocked;
  const size = itemSize(item, kind);
  const bottom = baseOf(item, kind);
  const offsets = corners({ x: 0, y: 0 }, item.rotationDeg, size);
  return others.some((o) => {
    if (o.item.id === item.id || o.item.levelId !== item.levelId) return false;
    const low = baseOf(o.item, o.kind);
    return (
      low < bottom + size.heightMm &&
      bottom < low + itemSize(o.item, o.kind).heightMm &&
      depthIn(swell(itemFootprint(o.item, o.kind), offsets), item) > SLACK_MM
    );
  })
    ? "This item overlaps other furniture."
    : undefined;
}

/** The nearest centre in a zone that keeps clear of every blocked ring. */
function nearestIn(
  zone: Zone,
  blocked: Point[][],
  p: Point,
  limit: number,
  axis?: Point,
) {
  const free = (q: Point) =>
    zone.inside(q) && !blocked.some((ring) => depthIn(ring, q) > TOUCH_MM);
  if (free(p)) return { p, d: 0 };
  let best: { p: Point; d: number } | undefined;
  const offer = (q: Point) => {
    const d = distance(p, q);
    if (d < (best?.d ?? limit) && free(q)) best = { p: q, d };
  };
  const sides = blocked.flatMap((ring, owner) =>
    ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      const u = unit(a, b),
        length = distance(a, b);
      const t = Math.min(length, Math.max(0, dot(subtract(p, a), u)));
      const nearest = along(a, u, t);
      return { owner, a, u, length, nearest, d: distance(p, nearest) };
    }),
  );
  sides.sort((x, y) => x.d - y.d);
  if (axis) {
    for (const s of sides) {
      const hit = lineParameters(p, axis, s.a, s.u);
      if (hit && hit.s >= -1e-6 && hit.s <= s.length + 1e-6)
        offer(along(p, axis, hit.t));
    }
    return best;
  }
  for (const s of sides) offer(s.nearest);
  // Otherwise the answer is a corner where two limits meet.
  for (const [i, s] of sides.entries()) {
    if (s.d >= (best?.d ?? limit)) break;
    for (const o of sides.slice(i + 1)) {
      if (o.d >= (best?.d ?? limit)) break;
      if (o.owner === s.owner) continue;
      const hit = lineParameters(s.a, s.u, o.a, o.u);
      if (
        hit &&
        hit.t >= -1e-6 &&
        hit.t <= s.length + 1e-6 &&
        hit.s >= -1e-6 &&
        hit.s <= o.length + 1e-6
      )
        offer(along(s.a, s.u, hit.t));
    }
  }
  return best;
}
const boxDistance = ({ minX, minY, maxX, maxY }: Zone["box"], p: Point) =>
  Math.hypot(
    Math.max(minX - p.x, 0, p.x - maxX),
    Math.max(minY - p.y, 0, p.y - maxY),
  );

const edgeDistance = (e: Edge, p: Point) =>
  distance(
    p,
    along(
      e.a,
      e.u,
      Math.min(e.length, Math.max(0, dot(subtract(p, e.a), e.u))),
    ),
  );
/** Rotation that puts an item's back against an edge. */
const backTo = (e: Edge) =>
  turnTo((Math.atan2(e.out.y, e.out.x) * 180) / Math.PI - 90);
/** The smallest turn from one angle to another, ignoring quarter turns. */
const offSquare = (from: number, to: number) => {
  const d = (((to - from) % 90) + 90) % 90;
  return d > 45 ? d - 90 : d;
};

/** The rotation nearest to this one that squares the item up to a close wall. */
export function squareTurn(space: Space, at: Point, deg: number, reachDeg = 4) {
  const zone = zonesOf(space).find((z) => z.inside(at));
  let best = reachDeg,
    result = deg;
  for (const e of zone?.edges ?? []) {
    const off = offSquare(deg, backTo(e));
    if (Math.abs(off) < best) {
      best = Math.abs(off);
      result = deg + off;
    }
  }
  return turnTo(result);
}

interface Snap {
  shift: number;
  guide: (at: Point) => Guide;
}
/** The best snap along one of the item's own axes. */
function snapAlong(
  p: Point,
  dir: Point,
  half: number,
  side: Point,
  sideHalf: number,
  reach: number,
  edges: Edge[],
  shapes: { ring: Point[]; flush: boolean }[],
): Snap | undefined {
  let best: Snap | undefined;
  const offer = (shift: number, guide: Snap["guide"]) => {
    if (Math.abs(shift) <= Math.min(reach, Math.abs(best?.shift ?? Infinity)))
      best = { shift, guide };
  };
  const at = dot(p, dir),
    across = dot(p, side);
  for (const e of edges) {
    if (Math.abs(dot(e.u, dir)) > 0.01) continue;
    const s = dot(e.a, side),
      t = dot(e.b, side);
    if (
      Math.max(s, t) < across - sideHalf ||
      Math.min(s, t) > across + sideHalf
    )
      continue;
    // Only the face that looks into the room can be touched.
    const sign = Math.sign(dot(e.out, dir));
    offer(dot(e.a, dir) - sign * half - at, () => ({
      kind: "wall",
      a: e.a,
      b: e.b,
    }));
  }
  if (best) return best;
  for (const { ring, flush } of shapes) {
    const along1 = ring.map((q) => dot(q, dir)),
      along2 = ring.map((q) => dot(q, side));
    const lo = Math.min(...along1),
      hi = Math.max(...along1),
      s0 = Math.min(...along2),
      s1 = Math.max(...along2);
    const beside = s0 < across + sideHalf - 1 && s1 > across - sideHalf + 1;
    const guide =
      (line: number): Snap["guide"] =>
      (q) => {
        const c = dot(q, side);
        const on = (v: number) =>
          along(along({ x: 0, y: 0 }, dir, line), side, v);
        return {
          kind: "align",
          a: on(Math.min(s0, c - sideHalf)),
          b: on(Math.max(s1, c + sideHalf)),
        };
      };
    if (beside) {
      if (!flush) continue;
      offer(lo - half - at, guide(lo));
      offer(hi + half - at, guide(hi));
    } else if (Math.max(s0 - across, across - s1) - sideHalf < ALIGN_REACH_MM) {
      offer((lo + hi) / 2 - at, guide((lo + hi) / 2));
      offer(lo + half - at, guide(lo));
      offer(hi - half - at, guide(hi));
    }
  }
  return best;
}

/**
 * The legal place closest to where an item is wanted. It stays inside a room
 * and out of columns and fixtures, and snaps to walls and to other items.
 * Undefined when no room can hold it.
 */
export function fitItem(
  space: Space,
  item: PlacedItem,
  kind: ItemKind,
  others: Neighbour[],
  options: FitOptions = {},
): Fit | undefined {
  if (kind.mount === "wall") return hang(space, item, kind, others, options);
  const { snapMm = 0, turn, axis, within } = options;
  const size = itemSize(item, kind);
  const zones = openTo(space, within);
  const start = axis?.from ?? item;
  const home =
    zones.find((z) => z.inside(start)) ??
    zones.reduce<Zone | undefined>(
      (best, z) =>
        best && boxDistance(best.box, item) <= boxDistance(z.box, item)
          ? best
          : z,
      undefined,
    );
  if (turn && snapMm && home) {
    let close = Infinity,
      wanted = item.rotationDeg;
    for (const e of home.edges) {
      const d = edgeDistance(e, item);
      const turned =
        turn === "back"
          ? backTo(e)
          : item.rotationDeg + offSquare(item.rotationDeg, backTo(e));
      const { u, v } = itemAxes(turned);
      const half =
        (Math.abs(dot(u, e.out)) * size.widthMm +
          Math.abs(dot(v, e.out)) * size.depthMm) /
        2;
      if (d < close && d <= half + snapMm) {
        close = d;
        wanted = turned;
      }
    }
    wanted = turnTo(wanted);
    if (Math.abs(wanted - item.rotationDeg) > 0.02) {
      const turned = fitItem(
        space,
        { ...item, rotationDeg: wanted },
        kind,
        others,
        { snapMm, within },
      );
      if (turned) return turned;
    }
  }
  const offsets = corners({ x: 0, y: 0 }, item.rotationDeg, size);
  const shapes = solids(space, 0, size.heightMm);
  const solid = shapes.map((s) => swell(s.ring, offsets));
  const limits = (z: Zone) => [
    ...z.edges.map((e) => swell([e.a, e.b], offsets)),
    ...solid,
  ];
  let found:
    { p: Point; d: number; zone: Zone; blocked: Point[][] } | undefined;
  for (const zone of axis ? (home ? [home] : []) : zones) {
    const limit = found?.d ?? Infinity;
    if (!axis && boxDistance(zone.box, item) >= limit) continue;
    const blocked = limits(zone);
    const hit = nearestIn(zone, blocked, item, limit, axis?.dir);
    if (hit) found = { ...hit, zone, blocked };
    if (hit?.d === 0) break;
  }
  if (!found) return undefined;
  const { zone, blocked } = found;
  let p = { x: found.p.x, y: found.p.y };
  const guides: Guide[] = [];
  if (snapMm) {
    const { u, v } = itemAxes(item.rotationDeg);
    const square = [
      ...shapes.map((s) => ({ ring: s.ring, flush: true })),
      ...others.flatMap((o) =>
        o.item.id !== item.id &&
        o.item.levelId === item.levelId &&
        Math.abs(offSquare(item.rotationDeg, o.item.rotationDeg)) < 0.5
          ? {
              ring: itemFootprint(o.item, o.kind),
              flush: baseOf(o.item, o.kind) < size.heightMm,
            }
          : [],
      ),
    ];
    const w = size.widthMm / 2,
      d = size.depthMm / 2;
    const snaps = [
      { dir: u, snap: snapAlong(p, u, w, v, d, snapMm, zone.edges, square) },
      { dir: v, snap: snapAlong(p, v, d, u, w, snapMm, zone.edges, square) },
    ].filter(({ dir }) => !axis || Math.abs(dot(dir, axis.dir)) > 0.9999);
    for (const { dir, snap } of snaps) {
      if (!snap) continue;
      const q = along(p, dir, snap.shift);
      if (!zone.inside(q) || blocked.some((r) => depthIn(r, q) > TOUCH_MM))
        continue;
      p = q;
      guides.push(snap.guide(p));
    }
  }
  const placed = {
    ...item,
    x: Math.round(p.x),
    y: Math.round(p.y),
    rotationDeg: turnTo(item.rotationDeg),
  };
  delete placed.elevationMm;
  return boundaryIssue(space, placed, kind)
    ? undefined
    : { item: placed, guides };
}

/** The nearest free stretch of wall for a hanging item. */
function hang(
  space: Space,
  item: PlacedItem,
  kind: ItemKind,
  others: Neighbour[],
  { snapMm = 0, axis, within }: FitOptions,
): Fit | undefined {
  const size = itemSize(item, kind);
  const half = size.widthMm / 2;
  const ceiling = space.ceilingHeightMm ?? DEFAULT_CEILING_MM;
  if (size.heightMm > ceiling) return undefined;
  const elevationMm = Math.round(
    Math.min(ceiling - size.heightMm, Math.max(0, baseOf(item, kind))),
  );
  const top = elevationMm + size.heightMm;
  const shapes = solids(space, elevationMm, top);
  const own =
    axis &&
    hostEdge(space, { ...item, x: axis.from.x, y: axis.from.y }, size)?.edge;
  let best: { d: number; fit: Fit } | undefined;
  for (const zone of openTo(space, within))
    for (const edge of zone.edges) {
      if (edge.length < size.widthMm) continue;
      const centre = along(item, edge.out, size.depthMm / 2);
      if (edgeDistance(edge, centre) >= (best?.d ?? Infinity)) continue;
      if (axis && edge !== own) continue;
      const rotationDeg = backTo(edge);
      const line = along(edge.a, edge.out, -size.depthMm / 2);
      const offsets = corners({ x: 0, y: 0 }, rotationDeg, size);
      const blocked = gaps(space, edge, elevationMm, top).map(
        ([a, b]): [number, number] => [a - half, b + half],
      );
      for (const s of shapes) {
        const ring = swell(s.ring, offsets);
        const hits = ring.flatMap((a, i) => {
          const b = ring[(i + 1) % ring.length]!;
          const hit = lineParameters(line, edge.u, a, unit(a, b));
          return hit && hit.s >= 0 && hit.s <= distance(a, b) ? hit.t : [];
        });
        if (hits.length > 1)
          blocked.push([Math.min(...hits), Math.max(...hits)]);
      }
      const free = (t: number) =>
        t >= half - 0.01 &&
        t <= edge.length - half + 0.01 &&
        !blocked.some(([a, b]) => t > a + 0.01 && t < b - 0.01);
      const wanted = dot(subtract(item, line), edge.u);
      let t = [
        Math.min(edge.length - half, Math.max(half, wanted)),
        half,
        edge.length - half,
        ...blocked.flat(),
      ]
        .filter(free)
        .sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted))[0];
      if (t === undefined) continue;
      const guides: Guide[] = [];
      if (snapMm) {
        // Centre over what stands below, such as a basin or a side table.
        const marks = [
          ...others
            .filter(
              (o) => o.item.id !== item.id && o.item.levelId === item.levelId,
            )
            .map((o) => itemFootprint(o.item, o.kind)),
          ...(space.fixtures ?? [])
            .filter((f) => f.kind !== "void")
            .map(footprint),
        ].flatMap((ring) => {
          const near = Math.min(
            ...ring.map((q) => -dot(subtract(q, edge.a), edge.out)),
          );
          const ts = ring.map((q) => dot(subtract(q, edge.a), edge.u));
          return near > -20 && near < 400
            ? [(Math.min(...ts) + Math.max(...ts)) / 2]
            : [];
        });
        const from = t;
        const mark = [...marks, half, edge.length - half, edge.length / 2]
          .filter((m) => Math.abs(m - from) <= snapMm && free(m))
          .sort((a, b) => Math.abs(a - from) - Math.abs(b - from))[0];
        if (mark !== undefined) {
          t = mark;
          const on = along(edge.a, edge.u, t);
          guides.push({
            kind: "align",
            a: on,
            b: along(on, edge.out, -600),
          });
        }
      }
      const p = along(line, edge.u, t);
      const d = distance(item, p);
      if (d >= (best?.d ?? Infinity)) continue;
      const placed = {
        ...item,
        x: Math.round(p.x),
        y: Math.round(p.y),
        rotationDeg,
        elevationMm,
      };
      if (!boundaryIssue(space, placed, kind))
        best = { d, fit: { item: placed, guides } };
    }
  return best?.fit;
}

export type Grip = { axis: keyof ItemSize; side: 1 | -1 };
/**
 * Changes one dimension with the opposite side held in place. It stops at the
 * asset's limits and at the first wall, column, opening or ceiling.
 */
export function resizeItem(
  space: Space,
  item: PlacedItem,
  kind: ItemKind,
  { axis, side }: Grip,
  toMm: number,
): PlacedItem {
  const range = kind.resize?.[axis];
  if (!range) return item;
  const size = itemSize(item, kind);
  const { u, v } = itemAxes(item.rotationDeg);
  const at = (value: number): PlacedItem => {
    const grow = value - size[axis];
    const next: PlacedItem = { ...item, size: { ...size, [axis]: value } };
    if (axis === "heightMm") {
      if (kind.mount === "wall")
        next.elevationMm = baseOf(item, kind) - (side < 0 ? grow : 0);
    } else {
      const p = along(item, axis === "widthMm" ? u : v, (side * grow) / 2);
      next.x = Math.round(p.x);
      next.y = Math.round(p.y);
    }
    return next;
  };
  const wanted = Math.round(Math.min(range[1], Math.max(range[0], toMm)));
  const fits = (value: number) => !boundaryIssue(space, at(value), kind);
  if (fits(wanted)) return at(wanted);
  if (!fits(size[axis])) return item;
  let good = size[axis],
    bad = wanted;
  while (Math.abs(bad - good) > 1) {
    const middle = Math.round((good + bad) / 2);
    if (fits(middle)) good = middle;
    else bad = middle;
  }
  // Give back the rounding allowance, so it ends at the limit and not past it.
  good -= SLACK_MM;
  return good > size[axis] ? at(good) : item;
}

/** Free distance from each side of an item to the wall it faces. */
export function clearances(
  space: Space,
  item: PlacedItem,
  kind: ItemKind,
): { a: Point; b: Point; mm: number }[] {
  const size = itemSize(item, kind);
  const zone = zonesOf(space).find((z) => z.inside(item));
  if (!zone) return [];
  const { u, v } = itemAxes(item.rotationDeg);
  const back = (q: Point) => ({ x: -q.x, y: -q.y });
  return (
    [
      [u, size.widthMm / 2],
      [back(u), size.widthMm / 2],
      [v, size.depthMm / 2],
      [back(v), size.depthMm / 2],
    ] as const
  ).flatMap(([dir, half]) => {
    let reach = Infinity;
    for (const e of zone.edges) {
      const hit = lineParameters(item, dir, e.a, e.u);
      if (hit && hit.t > 0 && hit.s >= 0 && hit.s <= e.length)
        reach = Math.min(reach, hit.t);
    }
    const mm = Math.round(reach - half);
    return Number.isFinite(reach) && mm > 5
      ? [{ a: along(item, dir, half), b: along(item, dir, reach), mm }]
      : [];
  });
}
