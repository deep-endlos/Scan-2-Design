import { defaultNiche, dimensions, nicheTarget, type NicheDimensions } from "./niche";
import {
  cadEditableDraftSchema,
  type CadEditableDraft,
  type FloorplanDocument,
  type Level,
  type Opening,
  type Point,
  type PlanFixture,
  type CadVerticalEvidence,
} from "@scan-design/shared";
import {
  detectRooms,
  floorHost,
  footprint,
  strictlyInside,
  structureOutline,
} from "@scan-design/shared/geometry";
import { findArcs, bendArc, moveArcEnd } from "../editor2d/arc-chains";
import type { PlanSelection } from "../editor2d/commands";
import {
  arcPoints,
  nearestHost,
  pairedWall,
  jambSpan,
  type Segment,
} from "../editor2d/cad-tools";
import {
  applyEditorCommand,
  openingError,
  type EditorCommand,
} from "../editor2d/commands";
import {cadOpeningFit} from "@scan-design/shared/scene";
import type { Tool } from "./Catalog";
export const uid = (prefix: string) => prefix + "_" + crypto.randomUUID();
export const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export const wallTool = (t: Tool) =>
  ["line", "rect", "arc", "partition", "l-wall", "u-wall", "box-wall"].includes(
    t,
  );
export const hosted = (t: Tool) =>
  [
    "single",
    "double",
    "sliding",
    "normal",
    "linear",
    "french",
    "bay",
    "opening",
    "arch",
    "niche",
  ].includes(t);
export function path(t: Tool, points: Point[], p: Point) {
  const [a, b] = points;
  if (!a) return [p];
  if (t === "outdoor")
    return points.length >= 2 ? [...points, p, a] : [...points, p];
  if (t === "arc" && b) return arcPoints(a, b, p);
  if (["line", "partition", "arc"].includes(t)) return [a, p];
  const corner = { x: p.x, y: a.y },
    end = { x: a.x, y: p.y };
  return t === "l-wall"
    ? [a, corner, p]
    : t === "u-wall"
      ? [a, corner, p, end]
      : [a, corner, p, end, a];
}
type DraftLevel = CadEditableDraft["level"];
export function selectionFor(
  l: Level,
  id: string | undefined,
  cad?: DraftLevel,
): PlanSelection | null {
  if (!id) return null;
  if (l.nodes.some((n) => n.id === id)) return { type: "node", id };
  if (l.walls.some((w) => w.id === id)) return { type: "wall", id };
  if (l.rooms.some((r) => r.id === id)) return { type: "room", id };
  if ((cad ?? l).structural.some((s) => s.id === id))
    return { type: "structural", id };
  if ((cad ?? l).openings.some((o) => o.id === id))
    return { type: "opening", id };
  return null;
}
export function arcMoves(l: Level, id: string, p: Point) {
  const arcs = findArcs(l);
  const arc = arcs.find((a) => a.nodeIds.slice(1, -1).includes(id));
  if (arc) return bendArc(arc, l, p);
  const moves = new Map<string, Point>();
  for (const a of arcs)
    for (const move of moveArcEnd(a, l, id, p) ?? [])
      moves.set(move.id, move.point);
  return moves.size
    ? [...moves].map(([id, point]) => ({ id, point }))
    : undefined;
}
export function pick(l: Level, p: Point, r: number, cad?: DraftLevel) {
  const host = nearestHost(p, l, r);
  const opening =
    host &&
    (cad ?? l).openings.find(
      (o) =>
        o.wallId === host.wall.id &&
        host.station >= o.offsetMm &&
        host.station <= o.offsetMm + o.widthMm,
    );
  if (opening) return opening.id;
  const fixture = l.fixtures?.findLast((f) => strictlyInside(p, footprint(f)));
  if (fixture) return fixture.id;
  // A wall endpoint under a column or beam stays reachable: it is only hit
  // within the pick radius, so the rest of the footprint still selects the
  // structure.
  // An arc's inner points are part of one curved wall, not separate corners.
  const inner = new Set(findArcs(l).flatMap((a) => a.nodeIds.slice(1, -1)));
  const node = l.nodes.find((n) => !inner.has(n.id) && dist(p, n) < r);
  if (node) return node.id;
  const structure = (cad ?? l).structural.find(
    (s) => s.status !== "dismissed" && strictlyInside(p, structureOutline(s)),
  );
  if (structure) return structure.id;
  if (host) return host.wall.id;
  const area = l.outdoorAreas?.findLast((a) => strictlyInside(p, a.polygon));
  const room = l.rooms.find(
    (room) =>
      strictlyInside(p, room.polygon) &&
      !room.holes?.some((h) => strictlyInside(p, h)),
  )?.id;
  return room ?? area?.id;
}
/** A free-standing outdoor area (lawn by default) from clicked corners. */
/**
 * Checks clicked corners as an outdoor area. The preview uses the same rules
 * so the shading turns red before an invalid shape is committed.
 */
export function outdoorShape(corners: Point[]) {
  const polygon = corners.filter(
    (p, i) => i === 0 || dist(p, corners[i - 1]!) > 1,
  );
  if (polygon.length > 3 && dist(polygon[0]!, polygon.at(-1)!) <= 1)
    polygon.pop();
  let twice = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!,
      b = polygon[(i + 1) % polygon.length]!;
    twice += a.x * b.y - b.x * a.y;
  }
  const areaSqMm = Math.abs(twice) / 2;
  let error: string | undefined;
  if (polygon.length < 3) error = "Click at least three corners.";
  for (let i = 0; i < polygon.length && !error; i++)
    for (let j = i + 2; j < polygon.length; j++) {
      if (i === 0 && j === polygon.length - 1) continue;
      if (
        crosses(
          polygon[i]!,
          polygon[i + 1]!,
          polygon[j]!,
          polygon[(j + 1) % polygon.length]!,
        )
      ) {
        error = "Outdoor area edges cannot cross each other.";
        break;
      }
    }
  if (!error && areaSqMm < 250_000)
    error = "Outdoor areas must be at least 0.25 m².";
  return { polygon, twice, areaSqMm, error };
}
export function addOutdoor(l: Level, corners: Point[]): [Level, string] {
  const { polygon, twice, error } = outdoorShape(corners);
  if (error) throw Error(error);
  // Keep counter-clockwise rings like rooms.
  const ring = twice < 0 ? [...polygon].reverse() : polygon;
  const id = uid("outdoor");
  const count = (l.outdoorAreas ?? []).length;
  return [
    {
      ...l,
      outdoorAreas: [
        ...(l.outdoorAreas ?? []),
        {
          id,
          label: count ? "Lawn " + (count + 1) : "Lawn",
          surface: "lawn",
          polygon: ring,
        },
      ],
    },
    id,
  ];
}
function crosses(a: Point, b: Point, c: Point, d: Point) {
  const side = (p: Point, q: Point, r: Point) =>
    Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return (
    side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0
  );
}
export function run(l: Level, cmd: EditorCommand) {
  const result = applyEditorCommand(
    { levels: [l], schemaVersion: 1, units: "mm" },
    l.id,
    cmd,
    { detectRooms },
  );
  if (result.error) throw Error(result.error);
  return result.document.levels[0]!;
}
type Placement = {
    niche?: NicheDimensions|undefined;
    width?: number | undefined;
    lines?: Segment[] | undefined;
    jambs?: boolean | undefined;
    cad?:DraftLevel | undefined;
  };
export function openingTarget(l:Level,t:Tool,p:Point,r:number,settings:Placement){
    if(t==="niche") return nicheTarget(l,p,r,settings.niche??defaultNiche,undefined,settings.cad);
    const host = nearestHost(p, l, r);
    if(!host)return;
    const windowStyle =
      t === "normal"
        ? "normal"
        : t === "linear" || t === "french" || t === "bay"
          ? t
          : undefined;
    const span = settings.jambs
      ? jambSpan(host, settings.lines ?? [])
      : undefined;
    const widthMm =
      span?.widthMm ??
      settings.width ??
      (t === "single"
        ? 900
        : t === "double" || t === "sliding" || t === "bay"
          ? 1600
          : 1200);
    const sillHeightMm = windowStyle && t !== "french" ? 900 : 0;
    const opening: Opening = {
      id: "preview",
      kind: windowStyle
        ? "window"
        : t === "opening" || t === "arch"
          ? t
          : "door",
      wallId: host.wall.id,
      widthMm,
      offsetMm:
        span?.offsetMm ??
        Math.max(
          0,
          Math.min(
            host.length - widthMm,
            Math.round(host.station - widthMm / 2),
          ),
        ),
      heightMm: 2100 - sillHeightMm,
      sillHeightMm,
      ...(windowStyle && windowStyle !== "normal" ? { windowStyle } : {}),
      ...(t === "single" || t === "double" || t === "sliding"
        ? { swing: t === "single" ? "left" : t }
        : {}),
    };

    let valid=widthMm<=host.length;
    if(settings.cad){
      const plan: Partial<Opening> & Omit<Opening, "heightMm" | "sillHeightMm"> = { ...opening };
      delete plan.heightMm;
      delete plan.sillHeightMm;
      const fit=cadOpeningFit(settings.cad,{...plan,vertical:{status:"unknown",reason:"no_elevation_data",sourceRefs:[]}});
      if(fit?.fix&&fit.maxWidth+1e-6>=widthMm) opening.offsetMm=fit.fix.offsetMm;
      else valid=false;
    }else if(openingError(l,opening))valid=false;
    const at=(x:number)=>({x:host.point.x+(x-host.station)*host.d.x,y:host.point.y+(x-host.station)*host.d.y});
    return {opening,valid,error:undefined,endClearance:undefined,points:[at(opening.offsetMm),at(opening.offsetMm+widthMm)]};
}
export function place(
  l: Level,
  t: Tool,
  points: Point[],
  p: Point,
  r: number,
  settings: Placement = {},
): [Level, string] {
  if (t === "pair") {
    const pair = pairedWall(p, settings.lines ?? [], r);
    if (!pair) throw Error("Choose parallel CAD faces 75 to 400 mm apart.");
    const id = uid("wall");
    return [
      run(l, {
        type: "add-wall",
        a: pair.a,
        b: pair.b,
        source: "trace",
        id,
        endIds: [uid("node"), uid("node")],
        snapMm: pair.width / 2 + 6,
        thicknessMm: pair.width,
      }),
      id,
    ];
  }
  if (wallTool(t)) {
    const vertices = path(t, points, p);
    if (vertices.length < 2)
      throw Error("Choose a point off the line for the curve.");
    let id = "";
    for (let i = 1; i < vertices.length; i++) {
      id = uid("wall");
      l = run(l, {
        type: "add-wall",
        source: "draw",
        id,
        endIds: [uid("node"), uid("node")],
        a: vertices[i - 1]!,
        b: vertices[i]!,
        thicknessMm:
          settings.width ??
          (t === "partition" || t.endsWith("-wall") ? 90 : 150),
      });
    }
    return [l, id];
  }
  if (hosted(t)) {
    const target=openingTarget(l,t,p,r,settings);
    if(!target)throw Error("Click on a wall to place this opening.");
    if(!target.valid)throw Error(target.error ?? "This opening does not fit. Choose a clear wall span or reduce the width.");
    const opening={...target.opening,id:uid("open")};
    return [run(l, { type: "save-opening", opening }), opening.id];
  }
  const topMm = l.ceilingHeightMm ?? 2700;
  if (t === "square" || t === "beam") {
    const id = uid("struct");
    return [
      {
        ...l,
        structural: [
          ...l.structural,
          {
            id,
            kind: t === "beam" ? "beam" : "column",
            geometry: {
              shape: "rect",
              center: p,
              widthMm: t === "beam" ? 2400 : (settings.width ?? 350),
              depthMm: t === "beam" ? 250 : (settings.width ?? 350),
              rotationDeg: 0,
            },
            confidence: 1,
            detectedBy: "user",
            status: "confirmed",
            elevation: {
              bottomMm: t === "beam" ? Math.max(0, topMm - 350) : 0,
              topMm,
            },
          },
        ],
      },
      id,
    ];
  }
  const sizes: Record<PlanFixture["kind"], [number, number, number]> = {
    round: [350, 350, topMm],
    void: [1000, 1400, 1],
    straight: [950, 3600, topMm],
    "u-stair": [1900, 2700, topMm],
    "l-stair": [2700, 2700, topMm],
    steps: [1200, 900, 450],
    ramp: [1200, 2400, 350],
  };
  const kind = t as PlanFixture["kind"];
  const [defaultWidth, defaultDepth, heightMm] = sizes[kind];
  const widthMm = kind === "round" ? (settings.width ?? defaultWidth) : defaultWidth,
    depthMm = kind === "round" ? (settings.width ?? defaultDepth) : defaultDepth;
  const f = {
    kind,
    id: uid("fixture"),
    center: p,
    widthMm,
    depthMm,
    heightMm,
    rotationDeg: 0,
  };
  return [{ ...l, fixtures: [...(l.fixtures ?? []), f] }, f.id];
}
export function check(l: Level) {
  for (const f of l.fixtures ?? [])
    if (f.kind === "void" && !floorHost(l, f))
      throw Error(
        "Fit the entire floor opening inside one room, clear of other openings.",
      );
  for (const o of l.openings) {
    const error = openingError(l, o);
    if (error) throw Error(error);
  }
}
export type Drawing = FloorplanDocument | CadEditableDraft;
// Preview values never replace CAD measurements or unknown elevations on unrelated edits.
export function mergeCad(
  original: CadEditableDraft,
  before: Level,
  l: Level,
): CadEditableDraft {
  const old = original.level;
  function range(
    bottomMm: number,
    topMm: number,
    prev?: CadVerticalEvidence,
  ): CadVerticalEvidence {
    return {
      status: "user_confirmed",
      confirmationId: crypto.randomUUID(),
      datum: "level_floor",
      bottomMm,
      topMm,
      sourceRefs: prev?.sourceRefs ?? [],
    };
  }
  function host(level: Level, id: string) {
    const w = level.walls.find((w) => w.id === id);
    return JSON.stringify([
      level.nodes.find((n) => n.id === w?.startNodeId),
      level.nodes.find((n) => n.id === w?.endNodeId),
    ]);
  }
  const unknown: CadVerticalEvidence = {
    status: "unknown",
    reason: "no_elevation_data",
    sourceRefs: [],
  };
  const openings = l.openings.map(({ heightMm, sillHeightMm, ...o }) => {
    const prior = old.openings.find((x) => x.id === o.id),
      base = before.openings.find((x) => x.id === o.id);
    const same =
      prior &&
      prior.wallId === o.wallId &&
      prior.offsetMm === o.offsetMm &&
      prior.widthMm === o.widthMm &&
      host(before, o.wallId) === host(l, o.wallId);
    const keep =
      base?.heightMm === heightMm && base.sillHeightMm === sillHeightMm;
    return {
      ...o,
      vertical:
        same && keep
          ? prior.vertical
          : prior && !same && keep && prior.vertical.status !== "user_confirmed"
            ? unknown
            : range(
                sillHeightMm,
                sillHeightMm + heightMm,
                same ? prior.vertical : undefined,
              ),
    };
  });
  const structural: CadEditableDraft["level"]["structural"] = l.structural.map(
    ({ elevation, ...s }) => {
      const prior = old.structural.find((x) => x.id === s.id),
        base = before.structural.find((x) => x.id === s.id);
      const same =
        prior && JSON.stringify(s.geometry) === JSON.stringify(prior.geometry);
      const keep =
        base?.elevation.bottomMm === elevation.bottomMm &&
        base.elevation.topMm === elevation.topMm;
      return {
        ...s,
        confidence: same ? prior.confidence : undefined,
        vertical:
          same && keep
            ? prior.vertical
            : prior &&
                !same &&
                keep &&
                prior.vertical.status !== "user_confirmed"
              ? unknown
              : range(
                  elevation.bottomMm,
                  elevation.topMm,
                  same ? prior.vertical : undefined,
                ),
      };
    },
  );
  for (const s of old.structural)
    if (!before.structural.some((x) => x.id === s.id)) structural.push(s);
  for (const o of old.openings)
    if (
      !before.openings.some((x) => x.id === o.id) &&
      l.walls.some((w) => w.id === o.wallId)
    )
      openings.push(o);
  const rooms = detectRooms(l, { cadStructures: structural }).map((r) => ({
    ...r,
    holes: r.holes ?? [],
  }));
  const next = cadEditableDraftSchema.safeParse({
    ...original,
    level: {
      ...l,
      index: 0,
      elevationMm: 0,
      ceilingHeightMm:
        l.ceilingHeightMm === before.ceilingHeightMm
          ? old.ceilingHeightMm
          : l.ceilingHeightMm,
      rooms,
      openings,
      structural,
    },
  });
  if (!next.success)
    throw Error(next.error.issues[0]?.message ?? "Invalid CAD edit");
  return next.data;
}

/**
 * The plan after dragging a wall, wall point or opening to `p`. The canvas
 * draws this live under the pointer and the same result is saved on release,
 * so what the user sees while dragging is exactly what they get.
 */
export function dragged(l: Level, key: string, p: Point): Level {
  const wall = l.walls.find((w) => w.id === key),
    node = l.nodes.find((n) => n.id === key),
    opening = l.openings.find((o) => o.id === key);
  if (wall) {
    // Walls slide square to themselves; connected walls stretch to follow.
    const a = l.nodes.find((n) => n.id === wall.startNodeId)!,
      b = l.nodes.find((n) => n.id === wall.endNodeId)!;
    const len = dist(a, b),
      x = (a.y - b.y) / len,
      y = (b.x - a.x) / len,
      delta = (p.x - a.x) * x + (p.y - a.y) * y;
    return run(l, {
      type: "move-nodes",
      moves: [a, b].map((n) => ({
        id: n.id,
        point: { x: n.x + delta * x, y: n.y + delta * y },
      })),
    });
  }
  if (node)
    return run(l, {
      type: "move-nodes",
      moves: arcMoves(l, key, p) ?? [{ id: key, point: p }],
    });
  if (opening) {
    if(opening.niche){
      const target=nicheTarget(l,p,300,dimensions(opening),opening);
      if(!target?.valid) throw Error(target?.error??"Drop the niche on a wall face.");
      return run(l,{type:"save-opening",opening:target.opening});
    }
    const hit = nearestHost(p, l, 300);
    if (!hit) throw Error("Drop the opening on a wall.");
    return run(l, {
      type: "save-opening",
      opening: {
        ...opening,
        wallId: hit.wall.id,
        offsetMm: Math.max(
          0,
          Math.min(
            hit.length - opening.widthMm,
            hit.station - opening.widthMm / 2,
          ),
        ),
      },
    });
  }
  if (l.fixtures?.some((f) => f.id === key))
    return {
      ...l,
      fixtures: l.fixtures.map((f) => (f.id === key ? { ...f, center: p } : f)),
    };
  return {
    ...l,
    structural: l.structural.map((s) =>
      s.id === key && s.geometry.shape === "rect"
        ? { ...s, geometry: { ...s.geometry, center: p } }
        : s,
    ),
  };
}
