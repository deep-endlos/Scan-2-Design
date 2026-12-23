import {FloorPatterns,FinishOutlines} from "./PlanFinishes";
import { ViewMarker } from "./ViewMarker";
import { PlanItems, snapReach } from "./PlanItems";
import type { Furniture } from "./DesignStudio";
import type { ViewControl } from "../viewer3d/pose";
import type {NicheDimensions} from "./niche";
import type { CadEditableDraft } from "@scan-design/shared";
import { cadOpeningFit } from "@scan-design/shared/scene";
import { useRasterImage } from "../editor2d/viewport";
import { roomLabelPosition } from "../editor2d/room-label";
import { levelBounds } from "../editor2d/PlanDrawing";
import { fitPlan, cadPlanForCamera } from "../editor2d/coordinates";
import { wallEndpoint } from "../editor2d/commands";
import type { PlanCanvasProps } from "../editor2d/PlanCanvas";
import { pairedWall } from "../editor2d/cad-tools";
import { useMemo, useLayoutEffect, useEffect, useRef, useState, type ReactNode } from "react";
import { insideRoom, roomSides } from "./dimensions";
import { Application, Graphics } from "pixi.js";
import {
  findArcs,
  strictlyInside,
  type ArcChain,
} from "@scan-design/shared/geometry";
import {
  type Level,
  type Point,
  type CadPlanCamera,
} from "@scan-design/shared";
import {
  floorHost,
  footprint,
  fixturePoint,
  stairParts,
  structureOutline,
} from "@scan-design/shared/geometry";
import { nearestHost, snapPoint, type Segment } from "../editor2d/cad-tools";
import {
  dragged,
  openingTarget,
  outdoorShape,
  path,
  pick,
  hosted,
  dist,
} from "./model";
import type { Tool } from "./Catalog";
import {
  corners,
  facesOf,
  handles,
  moveBeamEnd,
  movePolyVertex,
  moveShape,
  resizeBox,
  rotateBox,
  snapToFaces,
  arcInfo,
  arcThickness,
  bendArcShape,
  moveArcEndShape,
  rotateArc,
  polygonArea,
  shapeOf,
  snapBox,
  toolBox,
  withShape,
  type Guide,
  type Handle,
  type Shape,
} from "./structure-edit";

type Settings = {
  niche?: NicheDimensions;
  ceilingPlan?: boolean;
  placementWidth:number|undefined;
  jambs:boolean;
  walls: number;
  floors: number;
  grid: boolean;
  ortho: boolean;
  length: number | undefined;
};
type Props = {
  design?:import("@scan-design/shared").DesignState|undefined;
  readOnly?:boolean;
  furniture?: Furniture | undefined;
  /** Furniture can be picked, dragged and dropped in. */
  furnish?: boolean;
  onPlace?: (p: Point, snapMm: number) => void;
  settings?: Settings;
  grid?: boolean;
  issue?: Point | undefined;
  external?: PlanCanvasProps;
  underlayUrl?: string | undefined;
  cadLevel?: CadEditableDraft["level"] | undefined;

  level: Level;
  mini: boolean;
  /** With `mini`, draws the 3D camera on the plan and lets it be dragged. */
  viewer?: ViewControl | undefined;
  tool: Tool;
  points: Point[];
  selected: string | undefined;
  trace: boolean;
  lines: Segment[];
  camera: CadPlanCamera | undefined;
  sync: (c: CadPlanCamera) => void;
  click: (p: Point, r: number) => void;
  move: (id: string, p: Point) => void;
  /** Commits a moved or stretched column, beam or fixture footprint. */
  reshape?: ((id: string, shape: Shape) => void)|undefined;
  /** Saves a dragged room name position; undefined resets it. */
  moveLabel?: ((roomId: string, p: Point | undefined) => void)|undefined;
  /** Light wash over the CAD source (0 = CAD at full strength). */
  wash?: number;
};
const NO_LINES: Segment[] = [];

const cursorFor = (key: Handle) =>
  key === "rot" ? "grab" : key.startsWith("v") ? "move" : resizeCursor[key] ?? "move";
const resizeCursor: Record<string, string> = {
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  nw: "nwse-resize",
  se: "nwse-resize",
  a: "move",
  b: "move",
};
function fit(level: Level, width: number, height: number) {
  const xs = level.nodes.map((n) => n.x),
    ys = level.nodes.map((n) => n.y);
  if (!xs.length)
    return { centerMm: { x: 4000, y: 3000 }, mmPerCssPixel: 10000 / width };
  const x = Math.min(...xs),
    y = Math.min(...ys),
    w = Math.max(...xs) - x,
    h = Math.max(...ys) - y;
  return {
    centerMm: { x: x + w / 2, y: y + h / 2 },
    mmPerCssPixel: Math.max((w + 500) / width, (h + 500) / height, 0.1) * 1.23,
  };
}
function draw(
  g: Graphics,
  l: Level,
  screen: (p: Point) => Point,
  scale: number,
  id: string | undefined,
  mini: boolean,
  ghost: Point[],
  hover: string | undefined,
  cad: Props["cadLevel"],
  wallsAlpha: number,
  floorsAlpha: number,
  invalid: boolean,
  extra: {
    finished?: Set<string>;
    ceilingPlan?: boolean;
    footprint?: Point[] | undefined;
    handles?: Point[] | undefined;
    guides?: Guide[] | undefined;
    rotor?: { from: Point; at: Point } | undefined;
    /** Outdoor area being drawn: corners so far plus the pointer. */
    outdoor?:
      | { drawn: Point[]; cursor: Point; bad: boolean; closing: boolean }
      | undefined;
    /** Plan is laid over the CAD source. */
    traced?: boolean | undefined;
    /** Every chord of a selected arc wall highlights as one wall. */
    group?: Set<string> | undefined;
  } = {},
) {
  g.clear();
  const blue = 0x2379fc,
    ink = 0x283344;
  function poly(points: Point[], color: number, alpha = 1, outline = ink) {
    const coords = points.flatMap((p) => {
      const v = screen(p);
      return [v.x, v.y];
    });
    if (coords.length >= 6)
      g.poly(coords)
        .fill({ color, alpha })
        .stroke({ color: outline, width: mini ? 0.6 : 1 });
  }
  function line(a: Point, b: Point, color: number, width = 1) {
    const p = screen(a),
      q = screen(b);
    g.moveTo(p.x, p.y).lineTo(q.x, q.y).stroke({ color, width });
  }
  function tint(key: string, color: number) {
    return key === id || extra.group?.has(key) ? blue : key === hover ? 0x669fee : color;
  }
  for (const area of l.outdoorAreas ?? []) {
    const lawn = area.surface === "lawn";
    poly(
      area.polygon,
      area.id === id ? 0xbfe0a8 : lawn ? 0xd3e8bf : 0xe7e3dc,
      floorsAlpha < 0.5 ? 0.6 : 1,
      tint(area.id, lawn ? 0x7fa65a : 0xa59d90),
    );
  }
  for (const room of l.rooms) {
    if (extra.ceilingPlan) {
      poly(
        room.polygon,
        room.id === id ? 0xd5e7ff : 0xfafaff,
        floorsAlpha,
        0x95a4ba,
      );
      for (const hole of room.holes ?? []) poly(hole, 0xe4eaf2);
      continue;
    }
    if (extra.finished?.has(room.id)) continue;
    if (extra.traced) {
      // Konva overlay palette: bright, slightly translucent rooms over the
      // blueprint so the CAD reads through without fighting the plan.
      const t = room.type;
      poly(
        room.polygon,
        room.id === id
          ? 0xa2d7ff
          : t === "balcony" || t === "outdoor"
            ? 0xdee8d6
            : t === "bathroom" || t === "toilet" || t === "utility"
              ? 0xecf6fb
              : t === "bedroom" || t === "master_bedroom"
                ? 0xf4e6d5
                : 0xfffdf8,
        floorsAlpha,
        0xc9d3dc,
      );
      continue;
    }
    poly(
      room.polygon,
      room.id === id
        ? 0xd7eaff
        : room.type === "bathroom"
          ? 0xdce9ef
          : room.type === "kitchen"
            ? 0xe9e8dd
            : room.type === "bedroom"
              ? 0xf3e2cb
              : 0xf4eddf,
      floorsAlpha,
      0xc7bfb5,
    );
    for (const h of room.holes ?? []) poly(h, 0xf5f7fa);
  }
  const nodes = new Map(l.nodes.map((n) => [n.id, n]));
  const walls = new Map(l.walls.map((w) => [w.id, w]));
  // Draw the outline pass first so adjoining wall cores meet across joints.
  const openings = cad?.openings ?? l.openings;
  const byWall = new Map<string, { start: number; end: number }[]>();
  for (const o of openings) {
    if(o.niche)continue;
    const spans = byWall.get(o.wallId) ?? [];
    spans.push({ start: o.offsetMm, end: o.offsetMm + o.widthMm });
    byWall.set(o.wallId, spans);
  }
  for (const spans of byWall.values()) spans.sort((a, b) => a.start - b.start);
  // Curved walls are stored as short chords; draw each one as a single smooth
  // band. Arcs carrying an opening keep chord drawing so the gap stays exact.
  const smoothArcs = findArcs(l).filter(
    (arc) => !arc.wallIds.some((w) => byWall.has(w)),
  );
  const smooth = new Set(smoothArcs.flatMap((arc) => arc.wallIds));
  const arcActive = (arc: ArcChain) =>
    arc.wallIds.some((w) => w === id || extra.group?.has(w));
  const arcHovered = (arc: ArcChain) =>
    arc.wallIds.some((w) => w === hover) ||
    arc.nodeIds.slice(1, -1).some((n) => n === hover);
  function band(arc: ArcChain, outline: boolean) {
    const ends = arc.nodeIds.map((n) => nodes.get(n)!);
    const first = l.walls.find((w) => w.id === arc.wallIds[0]);
    if (!first || ends.some((p) => !p)) return;
    const c = arc.center;
    const angle = (p: Point) => Math.atan2(p.y - c.y, p.x - c.x);
    let sweep = 0;
    for (let i = 1; i < ends.length; i++) {
      let d = angle(ends[i]!) - angle(ends[i - 1]!);
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d <= -Math.PI) d += 2 * Math.PI;
      sweep += d;
    }
    const pad = outline ? (mini ? 0.5 : 1) / scale : 0;
    const grow = (pad / arc.radius) * Math.sign(sweep || 1);
    const start = angle(ends[0]!) - grow,
      total = sweep + 2 * grow;
    const half = first.thicknessMm / 2 + pad;
    const steps = Math.max(8, Math.ceil(Math.abs(total) / (Math.PI / 90)));
    const ring: Point[] = [];
    for (const [r, dir] of [
      [arc.radius + half, 1],
      [Math.max(1, arc.radius - half), -1],
    ] as const)
      for (let i = 0; i <= steps; i++) {
        const t = start + (total * (dir > 0 ? i : steps - i)) / steps;
        ring.push({ x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) });
      }
    const active = arcActive(arc);
    const color = active
      ? blue
      : arcHovered(arc)
        ? 0x669fee
        : outline
          ? ink
          : 0xadb5be;
    g.poly(
      ring.flatMap((q) => {
        const v = screen(q);
        return [v.x, v.y];
      }),
    ).fill({ color, alpha: active ? 1 : wallsAlpha });
  }
  for (const outline of [true, false]) {
    for (const arc of smoothArcs) band(arc, outline);
    for (const w of l.walls) {
      if (smooth.has(w.id)) continue;
      const a = nodes.get(w.startNodeId)!,
        b = nodes.get(w.endNodeId)!,
        len = dist(a, b);
      if (!len) continue;
      const half = w.thicknessMm / 2;
      const at = (t: number) =>
        screen({
          x: a.x + ((b.x - a.x) * t) / len,
          y: a.y + ((b.y - a.y) * t) / len,
        });
      const width =
        Math.max(1, w.thicknessMm * scale) + (outline ? (mini ? 1 : 2) : 0);
      const color = tint(w.id, outline ? ink : 0xadb5be);
      let start = -half;
      const segment = (end: number) => {
        if (end <= start) return;
        const p = at(start),
          q = at(end);
        g.moveTo(p.x, p.y)
          .lineTo(q.x, q.y)
          .stroke({
            width,
            color,
            alpha: w.id === id ? 1 : wallsAlpha,
            cap: "butt",
          });
      };
      for (const gap of byWall.get(w.id) ?? []) {
        segment(Math.min(gap.start, len));
        start = Math.max(start, gap.end);
      }
      segment(len + half);
    }
  }
  for (const s of cad?.structural ?? l.structural)
    if (s.status !== "dismissed") {
      poly(
        structureOutline(s),
        tint(
          s.id,
          extra.ceilingPlan && s.kind === "beam"
            ? 0x5576a2
            : s.status === "suggested"
              ? 0xf3bb66
              : 0x85909d,
        ),
        0.85,
      );
      if (s.geometry.shape === "polygon")
        for (const h of s.geometry.holes) poly(h, 0xf5f7fa);
    }
  for (const o of openings) {
    const w = walls.get(o.wallId);
    if (!w) continue;
    const a = nodes.get(w.startNodeId)!,
      b = nodes.get(w.endNodeId)!,
      d = dist(a, b) || 1;
    const ux = (b.x - a.x) / d,
      uy = (b.y - a.y) / d;
    const pt = (x: number, y = 0) => ({
      x: a.x + ux * (x + o.offsetMm) - uy * y,
      y: a.y + uy * (x + o.offsetMm) + ux * y,
    });
    const m = o.widthMm,
      h = w.thicknessMm / 2;
    const fit = cad && "vertical" in o ? cadOpeningFit(cad, o) : undefined;
    const bad = fit && (fit.outside || fit.conflicts.length > 0);
    const c = bad ? 0xc11928 : tint(o.id, 0x314251);
    const pen = o.id === id ? 2.5 : mini ? 0.8 : 1.2;
    if(o.niche){
      const sign=o.niche.side==="A"?1:-1;
      const front=h*sign,back=(h-o.niche.depthMm)*sign;
      poly([pt(0,front),pt(0,back),pt(m,back),pt(m,front)],0xe7f5ff,1,c);
      line(pt(0,front),pt(m,front),bad?c:blue,2);
      const tip=pt(m/2,front+(sign*7)/scale);
      line(pt(m/2-4/scale,front),tip,blue,1.5);
      line(pt(m/2+4/scale,front),tip,blue,1.5);
      continue;
    }
    function dashed(y: number) {
      const step = Math.max(8 / scale, m / 500);
      for (let x = 0; x < m; x += step)
        line(pt(x, y), pt(Math.min(x + step * 0.6, m), y), c, pen);
    }
    if (o.kind === "window") {
      if (o.windowStyle === "linear") {
        for (let i = 0; i < 3; i++) {
          const x = m * i * 0.31,
            end = x + m * 0.38,
            y = (i - 1) * h * 0.58;
          poly(
            [
              pt(x, y - h * 0.27),
              pt(end, y - h * 0.27),
              pt(end, y + h * 0.27),
              pt(x, y + h * 0.27),
            ],
            0xf4fbff,
            0.92,
            c,
          );
        }
      } else if (o.windowStyle === "bay") {
        const sign = l.rooms.some(
          (r) =>
            strictlyInside(pt(m / 2, h + m / 4), r.polygon) &&
            !r.holes?.some((hole) =>
              strictlyInside(pt(m / 2, h + m / 4), hole),
            ),
        )
          ? -1
          : 1;
        const y = 450 * sign;
        poly([pt(0), pt(m), pt(m, y), pt(0, y)], 0xe0f2ff, 0.8, c);
        for (const x of [m / 3, (m * 2) / 3]) line(pt(x), pt(x, y), c, pen);
        line(pt(0, y * 0.87), pt(m, y * 0.87), c, pen);
      } else {
        for (const y of [-h * 0.8, 0, h * 0.8])
          line(pt(0, y), pt(m, y), c, pen);
        if (o.windowStyle === "french")
          line(pt(m / 2, -h), pt(m / 2, h), c, pen);
      }
    } else {
      dashed(-h);
      dashed(h);
      if (o.kind === "arch") dashed(0);
    }
    for (const x of [0, m]) line(pt(x, -h), pt(x, h), c, pen);
  }
  for (const f of l.fixtures ?? []) {
    const r = footprint(f),
      c = tint(f.id, 0x697b92);
    const parts = stairParts(f);
    if (!parts.length) poly(r, f.kind === "void" ? 0xffffff : c, 1, c);
    for (const { x, y, w, d } of parts)
      poly(
        [
          fixturePoint(f, x - w / 2, y - d / 2),
          fixturePoint(f, x + w / 2, y - d / 2),
          fixturePoint(f, x + w / 2, y + d / 2),
          fixturePoint(f, x - w / 2, y + d / 2),
        ],
        0xdce4ec,
        1,
        c,
      );
    if (f.kind === "void") {
      line(r[0]!, r[2]!, c);
      line(r[1]!, r[3]!, c);
    }
    if (f.kind === "ramp") {
      line(r[0]!, r[2]!, 0xffffff);
      line(r[1]!, r[2]!, 0xffffff);
    }
  }
  if (!mini)
    for (const n of l.nodes) {
      const w = walls.get(id ?? "");
      if (
        !extra.group &&
        (n.id === id ||
          n.id === hover ||
          w?.startNodeId === n.id ||
          w?.endNodeId === n.id)
      ) {
        const p = screen(n);
        g.circle(p.x, p.y, 5).fill(0xffffff).stroke({ color: blue, width: 2 });
      }
    }
  // Like Coohom, the bend grip appears on the arc you point at or select.
  if (!mini)
    for (const arc of findArcs(l)) {
      if (!arcActive(arc) && !arcHovered(arc)) continue;
      const v = screen(arc.mid);
      g.circle(v.x, v.y, 4).fill(0xffdc95).stroke({ color: ink, width: 1 });
    }
  if (extra.outdoor) {
    // Shade exactly what will become lawn; dash the edge that closes it.
    const { drawn, cursor, bad, closing } = extra.outdoor;
    const ring = closing ? drawn : [...drawn, cursor];
    const edge = bad ? 0xc11928 : 0x3f7d22;
    if (ring.length >= 3) {
      const coords = ring.flatMap((p) => {
        const v = screen(p);
        return [v.x, v.y];
      });
      g.poly(coords).fill({ color: bad ? 0xf6b3b3 : 0x9fd37c, alpha: 0.45 });
    }
    for (let i = 1; i < ring.length; i++) line(ring[i - 1]!, ring[i]!, edge, 2);
    if (ring.length >= 3) {
      const a = screen(ring.at(-1)!),
        b = screen(ring[0]!);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      for (let t = 0; t < len; t += 10) {
        const u = t / len,
          w = Math.min(t + 6, len) / len;
        g.moveTo(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u)
          .lineTo(a.x + (b.x - a.x) * w, a.y + (b.y - a.y) * w)
          .stroke({ color: edge, width: closing ? 2 : 1.5 });
      }
    }
    for (const [i, p] of drawn.entries()) {
      const v = screen(p);
      if (i === 0 && drawn.length >= 3) {
        g.circle(v.x, v.y, closing ? 10 : 8)
          .fill({ color: closing ? 0x3f7d22 : 0xffffff })
          .stroke({ color: 0x3f7d22, width: 2 });
        g.circle(v.x, v.y, 3).fill(closing ? 0xffffff : 0x3f7d22);
      } else g.circle(v.x, v.y, 4).fill(0x3f7d22);
    }
    if (!closing) {
      const v = screen(cursor);
      g.circle(v.x, v.y, 4).fill(0xffffff).stroke({ color: edge, width: 2 });
    }
  }
  if (extra.footprint)
    poly(extra.footprint, 0xb9d6ff, 0.55, invalid ? 0xc11928 : blue);
  for (const guide of extra.guides ?? []) line(guide.a, guide.b, 0xf0399a, 1);
  if (extra.rotor) {
    line(extra.rotor.from, extra.rotor.at, blue, 1);
    const v = screen(extra.rotor.at);
    g.circle(v.x, v.y, 6).fill(0xffffff).stroke({ color: blue, width: 2 });
    // Start the glyph on its own path: arc() otherwise joins the last pen point.
    g.moveTo(v.x + 3 * Math.cos(-2.4), v.y + 3 * Math.sin(-2.4))
      .arc(v.x, v.y, 3, -2.4, 1.6)
      .stroke({ color: blue, width: 1.2 });
  }
  for (const h of extra.handles ?? []) {
    const v = screen(h);
    g.rect(v.x - 4.5, v.y - 4.5, 9, 9)
      .fill(0xffffff)
      .stroke({ color: blue, width: 2 });
  }
  for (const [i, p] of ghost.entries()) {
    if (i) line(ghost[i - 1]!, p, invalid ? 0xc11928 : blue, 3);
    const v = screen(p);
    g.circle(v.x, v.y, 4).fill(blue);
  }
}
export function Plan({
  level: l,
  settings,
  design,
  readOnly,
  furniture,
  furnish = false,
  onPlace,
  grid = true,
  issue,
  external,
  underlayUrl,
  cadLevel,
  mini,
  viewer,
  tool,
  selected,
  points,
  trace,
  lines,
  camera,
  sync,
  click,
  move,
  reshape,
  moveLabel,
  wash = 0,
}: Props) {
  const [labelDrag, setLabelDrag] = useState<{
    id: string;
    at: Point;
    moved: boolean;
  }>();
  const el = useRef<HTMLDivElement>(null);
  const [app, setApp] = useState<{ a: Application; g: Graphics }>();
  const [error, setError] = useState(false);
  const [{ width, height }, size] = useState({ width: 800, height: 600 });
  // Measure the new grid cell before accepting a click after swapping views.
  useLayoutEffect(() => {
    const host = el.current;
    if (host?.clientWidth && host.clientHeight)
      size({width:host.clientWidth, height:host.clientHeight});
  }, [mini]);
  const [view, storeView] = useState<CadPlanCamera>();
  const [cursor, point] = useState<Point>();
  const pointer = useRef<Point | undefined>(undefined);
  const drag = useRef<{
    origin: Point;
    start: Point;
    id?: string | undefined;
    pan: boolean;
    camera: CadPlanCamera;
    shapeId?: string | undefined;
    shape?: Shape | undefined;
    handle?: Handle | undefined;
    faces?: ReturnType<typeof facesOf>;
  } | null>(null);
  const [live, setLive] = useState<{
    id: string;
    shape: Shape;
    guides: Guide[];
  }>();
  const { image, failed } = useRasterImage(underlayUrl);
  const viewport = { width, height };
  const fitted =
    external || image
      ? cadPlanForCamera(
          fitPlan(viewport, levelBounds(l, image, cadLevel)),
          viewport,
        )
      : fit(l, width, height);
  const arcs = useMemo(() => findArcs(l), [l]);
  function hit(p: Point) {
    const handle = arcs.find((a) => dist(a.mid, p) < 9 * mm);
    return handle
      ? handle.nodeIds[Math.floor(handle.nodeIds.length / 2)]
      : pick(l, p, 8 * mm, cadLevel);
  }

  const cam = mini
    ? fitted
    : (trace || external) && camera
      ? camera
      : (view ?? fitted);
  const { centerMm: center, mmPerCssPixel: mm } = cam;
  const snapLines = trace ? lines : NO_LINES;
  const placeFaces = useMemo(
    () => facesOf(l, { cad: cadLevel, lines: snapLines }),
    [l, cadLevel, snapLines],
  );
  function setView(next: CadPlanCamera) {
    storeView(next);
    if ((trace || external) && camera && !mini) sync(next);
  }
  useEffect(() => {
    if (issue) setView({ centerMm: issue, mmPerCssPixel: Math.min(mm, 15) });
  }, [issue]);
  const screen = (p: Point) => ({
    x: (p.x - center.x) / mm + width / 2,
    y: (center.y - p.y) / mm + height / 2,
  });
  const world = (p: Point) => ({
    x: center.x + (p.x - width / 2) * mm,
    y: center.y - (p.y - height / 2) * mm,
  });
  function local(e: { clientX: number; clientY: number }) {
    const b = el.current!.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  }
  function snap(p: Point) {
    if (external || tool === "pair" || tool==="niche" ||
      (drag.current?.id && l.openings.some(o=>o.id===drag.current?.id && o.niche))) return p;
    if (hosted(tool)) return nearestHost(p, l, 15 * mm)?.point ?? p;
    // Columns, beams and fixtures snap by their faces so corners sit flush.
    const box = toolBox(tool, settings?.placementWidth);
    if (box) return snapBox({ ...box, center: p }, placeFaces, 10 * mm).box.center;
    const a = tool === "outdoor" ? points.at(-1) : points[0];
    if (tool === "outdoor") {
      const first = points[0];
      if (first && points.length >= 3 && dist(first, p) < 10 * mm) return first;
      const q = snapToFaces(p, placeFaces, 10 * mm).point;
      if (a) {
        if (Math.abs(a.x - q.x) < 8 * mm) q.x = a.x;
        if (Math.abs(a.y - q.y) < 8 * mm) q.y = a.y;
      }
      return q;
    }
    const grid = trace
      ? { ...p }
      : { x: Math.round(p.x / 50) * 50, y: Math.round(p.y / 50) * 50 };
    if (a && tool !== "arc") {
      if (Math.abs(a.x - p.x) < 8 * mm) grid.x = a.x;
      if (Math.abs(a.y - p.y) < 8 * mm) grid.y = a.y;
    }
    const nodes = new Map(l.nodes.map((n) => [n.id, n]));
    const s = snapPoint(
      grid,
      [
        ...l.walls.map((w) => ({
          a: nodes.get(w.startNodeId)!,
          b: nodes.get(w.endNodeId)!,
        })),
        ...(trace ? lines : []),
      ],
      9 * mm,
    );
    const q = s ? { x: s.x, y: s.y } : grid;
    if (
      a &&
      (tool === "line" || tool === "partition") &&
      (settings?.ortho || settings?.length)
    ) {
      const end = wallEndpoint(
        l,
        a,
        q,
        !!settings.ortho,
        settings.length,
        mm * 9,
      );
      return { x: end.x, y: end.y };
    }
    return q;
  }
  useEffect(() => {
    const host = el.current!,
      a = new Application();
    let dead = false;
    const resize = new ResizeObserver(() =>
      size({
        width: Math.max(1, host.clientWidth),
        height: Math.max(1, host.clientHeight),
      }),
    );
    resize.observe(host);
    let ready = false;
    void a
      .init({
        preference: "webgl",
        antialias: true,
        backgroundAlpha: 0,
        autoStart: false,
        preserveDrawingBuffer: !!external,
        resolution: Math.min(2, devicePixelRatio),
        autoDensity: true,
      })
      .then(() => {
        if (dead) {
          a.destroy(true, { children: true });
          return;
        }
        ready = true;
        const g = new Graphics();
        a.stage.addChild(g);
        host.prepend(a.canvas);
        setApp({ a, g });
      })
      .catch(() => {
        if (!dead) setError(true);
      });
    return () => {
      dead = true;
      resize.disconnect();
      if (ready) a.destroy(true, { children: true });
    };
  }, []);
  useEffect(() => {
    if (camera && trace && !mini) storeView(camera);
  }, [camera, trace, mini]);
  const hover = cursor && tool === "select" ? hit(cursor) : undefined;
  // A dragged wall, point or opening is drawn where it will land, live.
  const dragId = drag.current?.id;
  let moving: Level | undefined;
  if (
    dragId &&
    cursor &&
    drag.current &&
    Math.hypot(
      screen(cursor).x - drag.current.start.x,
      screen(cursor).y - drag.current.start.y,
    ) > 4
  )
    try {
      moving = dragged(l, dragId, cursor);
    } catch {
      moving = undefined;
    }
  const planView = moving ?? l;
  const movedOpening =
    moving && cadLevel && dragId
      ? moving.openings.find((o) => o.id === dragId)
      : undefined;
  const viewCad =
    movedOpening && cadLevel
      ? {
          ...cadLevel,
          openings: cadLevel.openings.map((o) =>
            o.id === movedOpening.id
              ? { ...o, wallId: movedOpening.wallId, offsetMm: movedOpening.offsetMm, niche:movedOpening.niche }
              : o,
          ),
        }
      : cadLevel;
  const placing =
    cursor && !mini && !external
      ? toolBox(tool, settings?.placementWidth)
      : undefined;
  const placed =
    placing && cursor
      ? snapBox({ ...placing, center: cursor }, placeFaces, 10 * mm)
      : undefined;
  const editing =
    !mini && tool === "select" && reshape
      ? (live?.shape ?? shapeOf(l, selected, cadLevel))
      : undefined;
  const grips = editing ? handles(editing, 30 * mm) : [];
  const rotor = grips.find((h) => h.key === "rot");
  const grip = (p: Point) =>
    grips.find((h) => {
      const v = screen(h.at);
      return Math.hypot(v.x - p.x, v.y - p.y) < 8;
    });
  const hoverGrip = cursor ? grip(screen(cursor)) : undefined;
  const closingOutdoor =
    tool === "outdoor" &&
    points.length >= 3 &&
    !!cursor &&
    dist(cursor, points[0]!) < 1;
  const outdoorCheck =
    tool === "outdoor" && cursor && points.length >= 2
      ? outdoorShape(closingOutdoor ? points : [...points, cursor])
      : undefined;
  const outline = (b: NonNullable<typeof placing>) =>
    b.round
      ? Array.from({ length: 32 }, (_, i) => ({
          x: b.center.x + (b.widthMm / 2) * Math.cos((i * Math.PI) / 16),
          y: b.center.y + (b.widthMm / 2) * Math.sin((i * Math.PI) / 16),
        }))
      : corners(b);
  const pair =
    cursor && tool === "pair" ? pairedWall(cursor, lines, mm * 9) : undefined;
  const target=cursor&&!mini&&hosted(tool)?openingTarget(l,tool,cursor,18*mm,{cad:cadLevel,lines,niche:settings?.niche,width:settings?.placementWidth,jambs:settings?.jambs}):undefined;
  const ghost = external
    ? (external.path ??
      (external.draftWall
        ? [external.draftWall.start, external.draftWall.end]
        : external.guide
          ? [external.guide]
          : []))
    : target ? target.points : pair
      ? [pair.a, pair.b]
      : tool === "pan" || placed || tool === "outdoor"
        ? []
        : cursor && !mini && tool !== "select"
          ? path(tool, points, cursor)
          : drag.current?.id && cursor && !moving
            ? [drag.current.origin, cursor]
            : [];
  useEffect(() => {
    if (!app) return;
    if (app.a.screen.width !== width || app.a.screen.height !== height)
      app.a.renderer.resize(width, height);
    const shown = live
      ? withShape(planView, viewCad, live.id, live.shape)
      : { level: planView, cad: viewCad };
    draw(
      app.g,
      shown.level,
      screen,
      1 / mm,
      selected,
      mini,
      ghost,
      hover,
      shown.cad,
      (settings?.walls ?? 100) / 100,
      (settings?.floors ?? (trace || image ? 25 : 100)) / 100,
      !!external?.invalidGuide || target?.valid===false,
      {
        finished:new Set(design?.finishes.flatMap(f=>"roomId" in f&&f.levelId===l.id?[f.roomId]:[])),
        ceilingPlan: !!settings?.ceilingPlan,
        footprint: placed ? outline(placed.box) : undefined,
        handles: grips.filter((h) => h.key !== "rot").map((h) => h.at),
        rotor:
          rotor && editing && "arc" in editing
            ? { from: grips.find((h) => h.key === "t")!.at, at: rotor.at }
            : rotor && editing && "box" in editing
            ? {
                from: {
                  x: (grips.find((h) => h.key === "nw")!.at.x + grips.find((h) => h.key === "ne")!.at.x) / 2,
                  y: (grips.find((h) => h.key === "nw")!.at.y + grips.find((h) => h.key === "ne")!.at.y) / 2,
                },
                at: rotor.at,
              }
            : undefined,
        guides: live?.guides ?? placed?.guides,
        outdoor:
          tool === "outdoor" && cursor && !mini
            ? {
                drawn: points,
                cursor,
                bad: !!outdoorCheck?.error?.includes("cross"),
                closing: closingOutdoor,
              }
            : undefined,
        traced: trace,
        group: editing && "arc" in editing ? new Set(editing.arc.wallIds) : undefined,
      },
    );
    app.a.render();
  });
  // Keep the pointer anchored to the moving drawing while tracing past an edge.
  useEffect(() => {
    const p = pointer.current;
    if (
      !p ||
      !cursor ||
      mini ||
      drag.current?.pan ||
      (!points.length && !drag.current?.id)
    )
      return;
    const speed = (v: number, span: number) =>
      v < 22 ? -8 : v > span - 22 ? 8 : 0;
    const dx = speed(p.x, width) * mm,
      dy = -speed(p.y, height) * mm;
    if (!dx && !dy) return;
    const timer = window.setTimeout(() => {
      const at = world(p);
      setView({
        centerMm: { x: center.x + dx, y: center.y + dy },
        mmPerCssPixel: mm,
      });
      point(snap({ x: at.x + dx, y: at.y + dy }));
    }, 32);
    return () => clearTimeout(timer);
  });
  function zoom(k: number, at = center) {
    if (mini) return;
    const next = Math.max(0.1, Math.min(5000, mm * k));
    setView({
      centerMm: {
        x: at.x + ((center.x - at.x) * next) / mm,
        y: at.y + ((center.y - at.y) * next) / mm,
      },
      mmPerCssPixel: next,
    });
  }
  const spacing =
    (500 * Math.pow(2, Math.round(Math.log2((45 * mm) / 500)))) / mm;
  const zero = screen({ x: 0, y: 0 });
  const finishView = design && !settings?.ceilingPlan
    ? {
        design,
        level: l,
        structural: cadLevel?.structural ?? l.structural,
        mm,
        width,
        height,
        screen,
      }
    : undefined;
  return (
    <div
      className="fp-plane"
      data-plan-viewport=""
      style={{
        backgroundImage:
          !grid || settings?.grid === false ? "none" : undefined,
        backgroundSize: spacing + "px " + spacing + "px",
        backgroundPosition: zero.x + "px " + zero.y + "px",
        cursor:
          tool !== "select"
            ? "crosshair"
            : hoverGrip
              ? cursorFor(hoverGrip.key)
              : hover
                ? "pointer"
                : "grab",
      }}
    >
      {image && l.underlay && (
        <img
          alt="Calibrated underlay"
          src={image.src}
          style={{
            position: "absolute",
            maxWidth: "none",
            left: screen(l.underlay.origin).x,
            top: screen(l.underlay.origin).y,
            width: (image.naturalWidth * l.underlay.scale) / mm,
            height: (image.naturalHeight * l.underlay.scale) / mm,
            transformOrigin: "top left",
            transform: "rotate(" + -l.underlay.rotationDeg + "deg)",
            opacity: l.underlay.opacity,
          }}
        />
      )}
      {failed && (
        <p role="alert">
          Could not load the calibrated underlay. Refresh its link in Review.
        </p>
      )}
      {finishView && (
        <FloorPatterns {...finishView} opacity={(settings?.floors ?? 100) / 100} />
      )}
      <div
        data-overlay={trace || undefined}
        tabIndex={mini ? -1 : 0}
        onKeyDown={(e) => {
          if (mini) return;
          const amount = (e.shiftKey ? 100 : 30) * mm;
          const offsets: Record<string, [number, number]> = {
            ArrowLeft: [-amount, 0],
            ArrowRight: [amount, 0],
            ArrowUp: [0, amount],
            ArrowDown: [0, -amount],
          };
          const step = offsets[e.key];
          if (step) {
            e.preventDefault();
            setView({
              ...cam,
              centerMm: { x: center.x + step[0], y: center.y + step[1] },
            });
          }
          if (["+", "=", "-"].includes(e.key))
            zoom(e.key === "-" ? 1.2 : 1 / 1.2);
          if (e.key === "Home" || (external && e.key === "f")) setView(fitted);
        }}
        ref={el}
        className="fp-pixi"
        style={
          wash > 0
            ? {
                // Grid above the wash, as in the Konva overlay, so the
                // blueprint keeps its faint squares.
                backgroundColor: "rgba(236, 240, 243, " + wash + ")",
                backgroundImage:
                  !grid || settings?.grid === false
                    ? "none"
                    : "linear-gradient(#c3d6e66b 1px, transparent 1px), linear-gradient(90deg, #c3d6e66b 1px, transparent 1px)",
                backgroundSize: spacing + "px " + spacing + "px",
                backgroundPosition: zero.x + "px " + zero.y + "px",
              }
            : undefined
        }
        aria-label="2D floor plan"
        onContextMenu={(e) => e.preventDefault()}
        onWheel={(e) =>
          zoom(Math.exp(Math.sign(e.deltaY) * 0.15), world(local(e)))
        }
        onPointerDown={(e) => {
          const start = local(e),
            origin = world(start);
          const id = hit(origin);
          if (tool === "select" && e.button === 0 && !mini && reshape) {
            // Grips stretch the selected footprint; dragging a body moves it.
            const handle = grip(start);
            const shapeId = handle ? selected : id;
            const shape = shapeId ? shapeOf(l, shapeId, cadLevel) : undefined;
            if (shape && shapeId) {
              drag.current = {
                start,
                origin,
                pan: false,
                camera: cam,
                shapeId,
                shape,
                handle: handle?.key,
                faces: facesOf(l, {
                  cad: cadLevel,
                  lines: snapLines,
                  skip: shapeId,
                  skipWalls: "arc" in shape ? new Set(shape.arc.wallIds) : undefined,
                }),
              };
              e.currentTarget.setPointerCapture(e.pointerId);
              return;
            }
          }
          // The small 2D preview beside the 3D view is for looking and
          // selecting only; nothing can be dragged there.
          const canDrag =
            !readOnly && !mini && tool === "select" && id && !l.rooms.some((r) => r.id === id);
          drag.current = {
            start,
            origin,
            id: canDrag ? id : undefined,
            pan:
              !mini &&
              (tool === "pan" ||
                e.button !== 0 ||
                (!canDrag && tool === "select")),
            camera: cam,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current,
            p = local(e);
          if (d?.shape && d.shapeId) {
            if (!live && dist(p, d.start) <= 3) return;
            const at = world(p),
              tol = 10 * mm,
              faces = d.faces ?? [];
            let next: { shape: Shape; guides: Guide[] };
            if ("arc" in d.shape) {
              const arc = d.shape.arc;
              const shape: Shape =
                d.handle === "a" || d.handle === "b"
                  ? { arc: moveArcEndShape(
                      arc,
                      d.handle,
                      snapToFaces(at, faces, tol).point,
                    ) }
                  : d.handle === "mid"
                    ? { arc: bendArcShape(arc, at) }
                    : d.handle === "t"
                      ? { arc: arcThickness(arc, at) }
                      : d.handle === "rot"
                        ? { arc: rotateArc(arc, d.origin, at).arc }
                        : moveShape(d.shape, {
                            x: at.x - d.origin.x,
                            y: at.y - d.origin.y,
                          });
              next = { shape, guides: [] };
            } else if (d.handle === "rot" && "box" in d.shape) {
              next = { shape: { box: rotateBox(d.shape.box, at) }, guides: [] };
            } else if (d.handle?.startsWith("v") && "poly" in d.shape) {
              const r = movePolyVertex(
                d.shape.poly,
                Number(d.handle.slice(1)),
                at,
                faces,
                tol,
              );
              next = { shape: { poly: r.poly }, guides: r.guides };
            } else if ((d.handle === "a" || d.handle === "b") && "line" in d.shape) {
              const r = moveBeamEnd(d.shape.line, d.handle, at, faces, tol);
              next = { shape: { line: r.line }, guides: r.guides };
            } else if (d.handle && "box" in d.shape) {
              const r = resizeBox(d.shape.box, d.handle, at, faces, tol);
              next = { shape: { box: r.box }, guides: r.guides };
            } else {
              const moved = moveShape(d.shape, {
                x: at.x - d.origin.x,
                y: at.y - d.origin.y,
              });
              if ("box" in moved) {
                const r = snapBox(moved.box, faces, tol);
                next = { shape: { box: r.box }, guides: r.guides };
              } else next = { shape: moved, guides: [] };
            }
            pointer.current = p;
            setLive({ id: d.shapeId, ...next });
            return;
          }
          if (d?.pan && dist(p, d.start) > 3) {
            setView({
              ...d.camera,
              centerMm: {
                x: d.camera.centerMm.x - (p.x - d.start.x) * mm,
                y: d.camera.centerMm.y + (p.y - d.start.y) * mm,
              },
            });
            return;
          }
          pointer.current = p;
          external?.onPlanHover?.(world(p), mm);
          point(tool === "select" && !d?.id ? world(p) : snap(world(p)));
        }}
        onPointerLeave={() => point(undefined)}
        onDragOver={(e) => {
          if (!furnish || !furniture?.placing) return;
          e.preventDefault();
          point(world(local(e)));
        }}
        onDragLeave={() => point(undefined)}
        onDrop={(e) => {
          if (!furnish || !furniture?.placing) return;
          e.preventDefault();
          point(undefined);
          onPlace?.(world(local(e)), snapReach(mm));
        }}
        onPointerCancel={() => {
          drag.current = null;
          setLive(undefined);
          point(undefined);
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          // Drawing tools keep their live preview under the pointer between clicks.
          if (tool === "select" || tool === "pan") point(undefined);
          if (!d || e.button !== 0 || tool === "pan") return;
          if (d.shapeId && live) {
            setLive(undefined);
            reshape?.(d.shapeId, live.shape);
            return;
          }
          const p = local(e),
            at = world(p);
          if (dist(p, d.start) > 4 && d.id) {
            move(d.id,l.openings.some(o=>o.id===d.id && o.niche)?at:snap(at));
            return;
          }
          if (dist(p, d.start) > 4 && (d.pan || mini)) return;
          if (!view && !mini) setView(cam);
          click(tool === "select" ? at : snap(at), mm * 9);
        }}
      >
        {finishView && (
          <FinishOutlines {...finishView} selected={selected} />
        )}
        {furniture && !settings?.ceilingPlan && (
          <PlanItems
            furniture={furniture}
            interactive={furnish && !mini && tool === "select"}
            ghost={furnish ? cursor : undefined}
            screen={screen}
            toPlan={(e) => world(local(e))}
            mm={mm}
          />
        )}
        {issue && (
          <span
            className="fp-marker"
            style={{ left: screen(issue).x, top: screen(issue).y }}
          >
            !
          </span>
        )}
        {error && (
          <p role="alert">2D view couldn’t start. Enable WebGL and reload.</p>
        )}
        {(() => {
          // Room names first (they reserve space), then inside side lengths,
          // then free-standing wall lengths; colliding labels are skipped.
          const taken: { x: number; y: number; w: number; h: number }[] = [];
          const clear = (box: { x: number; y: number; w: number; h: number }) =>
            taken.length < 800 &&
            !taken.some(
              (o) =>
                Math.abs(box.x - o.x) < (box.w + o.w) / 2 &&
                Math.abs(box.y - o.y) < (box.h + o.h) / 2,
            );
          const out: ReactNode[] = [];
          const draggable = !mini && tool === "select" && !!moveLabel;
          for (const room of planView.rooms) {
            const ys = room.polygon.map((v) => v.y);
            const auto = roomLabelPosition(room, Math.min(...ys), Math.max(...ys));
            const placed =
              labelDrag?.id === room.id
                ? labelDrag.at
                : room.labelPoint && insideRoom(room, room.labelPoint)
                  ? room.labelPoint
                  : undefined;
            if (!placed && (!auto || auto.width / mm < (mini ? 45 : 74))) continue;
            const at = screen(placed ?? auto!);
            const name = room.label || room.type || "Room";
            taken.push({ x: at.x, y: at.y, w: Math.max(64, name.length * 8), h: 36 });
            const area =
              room.areaSqMm -
              (planView.fixtures ?? [])
                .filter(
                  (f) => f.kind === "void" && floorHost(planView, f)?.id === room.id,
                )
                .reduce((t, f) => t + f.widthMm * f.depthMm, 0);
            out.push(
              <span
                className={"fp-label" + (draggable ? " fp-drag" : "")}
                key={room.id}
                data-room={room.id}
                title={draggable ? "Drag to move the name · double-click to reset" : undefined}
                style={{ left: at.x, top: at.y }}
                onPointerDown={
                  draggable
                    ? (e) => {
                        e.stopPropagation();
                        e.currentTarget.setPointerCapture(e.pointerId);
                        setLabelDrag({ id: room.id, at: placed ?? auto!, moved: false });
                      }
                    : undefined
                }
                onPointerMove={(e) => {
                  if (labelDrag?.id !== room.id) return;
                  e.stopPropagation();
                  const w = world(local(e));
                  // The name stays inside its own room.
                  if (insideRoom(room, w)) setLabelDrag({ id: room.id, at: w, moved: true });
                }}
                onPointerUp={(e) => {
                  if (labelDrag?.id !== room.id) return;
                  e.stopPropagation();
                  const done = labelDrag;
                  setLabelDrag(undefined);
                  if (done.moved) moveLabel?.(room.id, done.at);
                  // A plain click on the name still selects the room.
                  else click(world(local(e)), mm * 9);
                }}
                onDoubleClick={(e) => {
                  if (!draggable || !room.labelPoint) return;
                  e.stopPropagation();
                  moveLabel?.(room.id, undefined);
                }}
              >
                {name}
                <small>{(area / 1e6).toFixed(2)} m²</small>
              </span>,
            );
          }
          if (mini) return out;
          const dim = (
            key: string,
            a: Point,
            b: Point,
            text: string,
            push: Point,
            extra = "",
          ) => {
            const p = screen(a),
              q = screen(b);
            const len = Math.hypot(q.x - p.x, q.y - p.y);
            if (len < 56) return;
            let angle = (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI;
            if (angle > 90) angle -= 180;
            if (angle <= -90) angle += 180;
            const at = { x: (p.x + q.x) / 2 + push.x, y: (p.y + q.y) / 2 + push.y };
            const upright = Math.abs(Math.sin((angle * Math.PI) / 180)) > 0.7;
            const box = { x: at.x, y: at.y, w: upright ? 16 : 46, h: upright ? 46 : 16 };
            if (!extra && !clear(box)) return;
            taken.push(box);
            out.push(
              <span
                key={key}
                className={"fp-dim" + extra}
                style={{
                  left: at.x,
                  top: at.y,
                  width: len - 8,
                  transform: "translate(-50%,-50%) rotate(" + angle + "deg)",
                }}
              >
                <b>{text}</b>
              </span>,
            );
          };
          // Overall width and depth outside the plan, like the Konva editor.
          if (planView.walls.length) {
            const box = levelBounds(planView, undefined, cadLevel);
            if (box) {
              const gap = 30;
              dim("extent-x", { x: box.min.x, y: box.max.y }, { x: box.max.x, y: box.max.y }, String(Math.round(box.max.x - box.min.x)), { x: 0, y: -gap }, " fp-extent");
              dim("extent-y", { x: box.min.x, y: box.min.y }, { x: box.min.x, y: box.max.y }, String(Math.round(box.max.y - box.min.y)), { x: -gap, y: 0 }, " fp-extent");
            }
          }
          const bounding = new Set<string>();
          for (const room of planView.rooms) {
            for (const w of room.boundaryWallIds) bounding.add(w);
            for (const [i, side] of roomSides(room).entries())
              dim(
                room.id + ":" + i,
                side.a,
                side.b,
                String(Math.round(side.lengthMm)),
                { x: side.inward.x * 13, y: -side.inward.y * 13 },
              );
          }
          // Walls that bound no room (partitions, open runs), plus the one
          // being edited, keep their own centreline length.
          for (const w of planView.walls) {
            if (bounding.has(w.id) && selected !== w.id && !(moving && dragId === w.id)) continue;
            const a = planView.nodes.find((n) => n.id === w.startNodeId),
              b = planView.nodes.find((n) => n.id === w.endNodeId);
            if (!a || !b) continue;
            const d = dist(a, b) || 1;
            const n = { x: -(b.y - a.y) / d, y: (b.x - a.x) / d };
            const off = w.thicknessMm / (2 * mm) + 13;
            dim("wall:" + w.id, a, b, String(Math.round(d)), { x: n.x * off, y: -n.y * off });
          }
          return out;
        })()}
        {live && "box" in live.shape && drag.current?.handle === "rot" && (
          <span
            className="fp-length"
            style={{
              left: screen(live.shape.box.center).x,
              top: screen(live.shape.box.center).y,
            }}
          >
            {Math.round(live.shape.box.rotationDeg)}°
          </span>
        )}
        {(l.outdoorAreas ?? []).map((area) => {
          const ys = area.polygon.map((p) => p.y);
          const spot = roomLabelPosition(area, Math.min(...ys), Math.max(...ys));
          if (!spot) return null;
          const at = screen(spot);
          return (
            <span
              className="fp-label fp-outdoor"
              key={area.id}
              style={{ left: at.x, top: at.y }}
            >
              {area.label || (area.surface === "lawn" ? "Lawn" : "Paving")}
              <small>{(polygonArea(area.polygon) / 1e6).toFixed(2)} m²</small>
            </span>
          );
        })}
        {editing && "box" in editing && drag.current?.handle !== "rot" && (
          <span
            className="fp-length"
            style={{
              left: screen(editing.box.center).x,
              top:
                screen(editing.box.center).y +
                Math.max(editing.box.widthMm, editing.box.depthMm) / (2 * mm) +
                14,
            }}
          >
            {Math.round(editing.box.widthMm)} × {Math.round(editing.box.depthMm)}
          </span>
        )}
        {editing && "arc" in editing && (() => {
          const info = arcInfo(editing.arc.points);
          if (!info) return null;
          // Sit outside the curve, just past the grips, clear of the room.
          const out = {
            x: (info.mid.x - info.center.x) / (info.radius || 1),
            y: (info.mid.y - info.center.y) / (info.radius || 1),
          };
          const edge = screen(info.mid),
            reach = editing.arc.thicknessMm / (2 * mm) + 70;
          const at = { x: edge.x + out.x * reach, y: edge.y - out.y * reach + 22 };
          const turning = drag.current?.handle === "rot" && live;
          return (
            <span
              className="fp-length"
              style={{ left: at.x, top: at.y }}
            >
              {turning && drag.current?.shape && "arc" in drag.current.shape
                ? rotateArc(
                    drag.current.shape.arc,
                    drag.current.origin,
                    world(pointer.current ?? at),
                  ).deg + "°"
                : "R " +
                  Math.round(info.radius) +
                  " · " +
                  Math.abs(info.sweepDeg).toFixed(1) +
                  "° · L " +
                  Math.round(info.lengthMm) +
                  " · T " +
                  editing.arc.thicknessMm}
            </span>
          );
        })()}
        {editing && "line" in editing && (
          <span
            className="fp-length"
            style={{
              left: screen(editing.line.b).x + 12,
              top: screen(editing.line.b).y + 12,
            }}
          >
            {Math.round(dist(editing.line.a, editing.line.b))} mm
          </span>
        )}
        {cursor && target?.endClearance !== undefined && (
          <span className="fp-length fp-hint" style={{
            left:Math.max(10,Math.min(width-265,screen(cursor).x+14)),
            top:Math.max(35,Math.min(height-40,screen(cursor).y+28)),
            background:target.valid?"#1766c5":"#aa302c", color:"white"
          }}>
            {target.error ?? `Face ${target.opening.niche!.side} | ${Math.round(target.opening.offsetMm)} / ${Math.round(target.endClearance)} mm to ends`}
          </span>
        )}
        {tool === "outdoor" && cursor && !mini && (
          <span
            className="fp-length fp-hint"
            style={{ left: screen(cursor).x + 14, top: screen(cursor).y + 26 }}
          >
            {!points.length
              ? "Click the first corner of the outdoor area"
              : points.length < 2
                ? "Corner 2 · " + Math.round(dist(points.at(-1)!, cursor)) + " mm"
                : outdoorCheck?.error?.includes("cross")
                  ? "Edges cross: move this corner"
                  : (closingOutdoor
                      ? "Click to finish · "
                      : "Shaded area · ") +
                    (outdoorCheck!.areaSqMm / 1e6).toFixed(2) +
                    " m²" +
                    (closingOutdoor || points.length < 3
                      ? ""
                      : " · click ◎ or press Enter to finish")}
          </span>
        )}
        {cursor && points[0] && tool !== "outdoor" && (
          <span
            className="fp-length"
            style={{ left: screen(cursor).x + 12, top: screen(cursor).y + 12 }}
          >
            {Math.round(dist(points[0], cursor))} mm
          </span>
        )}
        {mini && viewer && (
          <ViewMarker
            control={viewer}
            screen={screen}
            toPlan={(e) => world(local(e))}
          />
        )}
      </div>
      {!mini && (
        <div className="fp-zoom">
          <button aria-label="Fit to view" onClick={() => setView(fitted)}>
            Fit
          </button>
          <button aria-label="Zoom out" onClick={() => zoom(1.2)}>
            −
          </button>
          {Math.round((fitted.mmPerCssPixel / mm) * 100)}%
          <button aria-label="Zoom in" onClick={() => zoom(1 / 1.2)}>
            +
          </button>
        </div>
      )}
    </div>
  );
}
