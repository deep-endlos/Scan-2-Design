import { useRef, useState, type PointerEvent } from "react";
import type { CatalogueAsset, PlacedItem, Point } from "@scan-design/shared";
import {
  itemAxes,
  itemFootprint,
  itemSize,
  type Grip,
  type Guide,
} from "@scan-design/shared/geometry";
import type { Furniture } from "./DesignStudio";
import { dist } from "./model";

/** Distance from the back edge to the turning knob, in CSS pixels. */
const KNOB = 24;
/** How close a snap has to be: nine pixels, within reason. */
export const snapReach = (mm: number) => Math.min(200, Math.max(30, 9 * mm));
/** Part of a circle in screen coordinates. Angles are plan degrees. */
function arc(c: Point, r: number, from: number, to: number) {
  const at = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    return c.x + r * Math.cos(a) + " " + (c.y - r * Math.sin(a));
  };
  return `M${at(from)}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 0 ${at(to)}`;
}
type Action = "move" | "turn" | Grip;

/** Placed furniture on the plan: drag to move, drag the knob to turn. */
export function PlanItems({
  furniture,
  interactive,
  ghost,
  screen,
  toPlan,
  mm,
}: {
  furniture: Furniture;
  interactive: boolean;
  /** Pointer position while a catalogue item waits to be placed. */
  ghost: Point | undefined;
  screen: (p: Point) => Point;
  toPlan: (e: { clientX: number; clientY: number }) => Point;
  mm: number;
}) {
  const drag = useRef<{ from: Point; item: PlacedItem; action: Action }>(
    undefined,
  );
  const [live, setLive] = useState<{
    item: PlacedItem;
    guides: Guide[];
    /** How far it has turned, while turning. */
    turned?: number;
  }>();
  const { selected, placing } = furniture;

  function begin(item: PlacedItem, action: Action) {
    return (e: PointerEvent<SVGElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      furniture.onSelect(item.id);
      drag.current = { from: toPlan(e), item, action };
    };
  }
  function move(e: PointerEvent<SVGElement>) {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    const p = toPlan(e);
    if (!live && dist(p, d.from) < 3 * mm) return;
    const free = e.shiftKey || e.altKey;
    if (d.action === "turn") {
      const angle =
        (Math.atan2(p.y - d.item.y, p.x - d.item.x) * 180) / Math.PI - 90;
      // Shift turns freely. Otherwise stop at every 15 degrees.
      const item = furniture.turn(d.item, angle, free);
      if (item)
        setLive({
          item,
          guides: [],
          turned: item.rotationDeg - d.item.rotationDeg,
        });
    } else if (d.action === "move") {
      const fit = furniture.fit(
        {
          ...d.item,
          x: d.item.x + p.x - d.from.x,
          y: d.item.y + p.y - d.from.y,
        },
        { snapMm: free ? 0 : snapReach(mm), turn: "align" },
      );
      if (fit) setLive(fit);
    } else {
      const { u, v } = itemAxes(d.item.rotationDeg);
      const { axis, side } = d.action;
      const along = axis === "widthMm" ? u : v;
      const by = (p.x - d.from.x) * along.x + (p.y - d.from.y) * along.y;
      const size = itemSize(d.item, furniture.assetOf(d.item)!)[axis];
      setLive({
        item: furniture.resize(d.item, d.action, size + side * by),
        guides: [],
      });
    }
  }
  function end(e: PointerEvent<SVGElement>) {
    if (!drag.current) return;
    e.stopPropagation();
    drag.current = undefined;
    setLive(undefined);
    if (live && e.type === "pointerup") furniture.change(live.item);
  }
  const handlers = {
    onPointerMove: move,
    onPointerUp: end,
    onPointerCancel: end,
  };
  const points = (ring: Point[]) =>
    ring
      .map(screen)
      .map((p) => p.x + "," + p.y)
      .join(" ");

  function shape(item: PlacedItem, asset: CatalogueAsset, preview = false) {
    const ring = itemFootprint(item, asset);
    const hangs = asset.mount === "wall";
    const active = item.id === selected;
    const issue = furniture.issueOf(item, asset);
    const [a, b, c, d] = ring.map(screen) as [Point, Point, Point, Point];
    const centre = screen(item);
    const back = { x: (c.x + d.x) / 2, y: (c.y + d.y) / 2 };
    const reach = dist(back, centre) || 1;
    const knob = {
      x: back.x + ((back.x - centre.x) / reach) * KNOB,
      y: back.y + ((back.y - centre.y) / reach) * KNOB,
    };
    const turned = active && !preview ? live?.turned : undefined;
    const radius = dist(a, centre) + 14;
    const handlersOf = interactive &&
      !preview && { onPointerDown: begin(item, "move"), ...handlers };
    return (
      <g
        key={item.id}
        className={
          "fp-item" +
          (active || preview ? " fp-item--active" : "") +
          (issue ? " fp-item--issue" : "")
        }
      >
        {/* A mirror is only a few pixels deep from above. */}
        {hangs && handlersOf && (
          <polygon
            className="fp-item-reach"
            points={points(ring)}
            {...handlersOf}
          />
        )}
        <polygon
          points={points(ring)}
          data-item={preview ? undefined : item.id}
          {...(interactive && !preview
            ? {
                role: "button",
                tabIndex: 0,
                "aria-label": asset.name,
                "aria-pressed": active,
                ...handlersOf,
                onKeyDown: (e: React.KeyboardEvent) => {
                  const step = e.shiftKey ? 100 : 10;
                  const by = {
                    ArrowLeft: [-step, 0],
                    ArrowRight: [step, 0],
                    ArrowUp: [0, step],
                    ArrowDown: [0, -step],
                  }[e.key];
                  if (e.key === "Enter") furniture.onSelect(item.id);
                  else if (by) {
                    const fit = furniture.fit(
                      { ...item, x: item.x + by[0]!, y: item.y + by[1]! },
                      {
                        axis: {
                          dir: {
                            x: Math.abs(Math.sign(by[0]!)),
                            y: Math.abs(Math.sign(by[1]!)),
                          },
                          from: item,
                        },
                      },
                    );
                    if (fit) furniture.change(fit.item);
                  } else return;
                  e.preventDefault();
                  e.stopPropagation();
                },
              }
            : {})}
        />
        {/* The short mark shows which side is the front. */}
        <line
          x1={a.x + (b.x - a.x) * 0.3}
          y1={a.y + (b.y - a.y) * 0.3}
          x2={a.x + (b.x - a.x) * 0.7}
          y2={a.y + (b.y - a.y) * 0.7}
        />
        {interactive && active && !preview && turned === undefined && (
          <g className="fp-gaps">
            {furniture.clearances(item).map(({ a, b, mm }, i) => {
              const [p, q] = [screen(a), screen(b)];
              return (
                dist(p, q) > 22 && (
                  <g key={i}>
                    <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} />
                    <text x={(p.x + q.x) / 2} y={(p.y + q.y) / 2}>
                      {mm}
                    </text>
                  </g>
                )
              );
            })}
          </g>
        )}
        {turned !== undefined && (
          <g className="fp-dial">
            <circle cx={centre.x} cy={centre.y} r={radius} />
            <path
              d={arc(
                centre,
                radius,
                item.rotationDeg + 45,
                item.rotationDeg + 135,
              )}
            />
            {Array.from({ length: 8 }, (_, i) => (
              <path
                key={i}
                className="fp-dial-mark"
                d={arc(centre, radius, i * 45 - 1, i * 45 + 1)}
              />
            ))}
          </g>
        )}
        {interactive &&
          active &&
          !preview &&
          hangs &&
          asset.resize?.widthMm &&
          ([1, -1] as const).map((side) => {
            const [p, q] = side > 0 ? [b, c] : [a, d];
            return (
              <rect
                key={side}
                x={(p.x + q.x) / 2 - 5}
                y={(p.y + q.y) / 2 - 5}
                width={10}
                height={10}
                onPointerDown={begin(item, { axis: "widthMm", side })}
                {...handlers}
              >
                <title>Drag to change the width.</title>
              </rect>
            );
          })}
        {interactive && active && !preview && !hangs && (
          <>
            <path d={`M${back.x} ${back.y}L${knob.x} ${knob.y}`} />
            <circle
              cx={knob.x}
              cy={knob.y}
              r={7}
              onPointerDown={begin(item, "turn")}
              {...handlers}
            >
              <title>Drag to turn. Hold Shift for any angle.</title>
            </circle>
          </>
        )}
        {turned !== undefined && (
          <text className="fp-turned" x={knob.x} y={knob.y - 16}>
            {Math.round(((((turned % 360) + 540) % 360) - 180) * 10) / 10}°
          </text>
        )}
      </g>
    );
  }
  const landing = placing && ghost && furniture.land(ghost, snapReach(mm));
  return (
    <svg
      className={
        "fp-items" + (interactive && !placing ? "" : " fp-items--still")
      }
      aria-label="Furniture"
    >
      {furniture.items.map((saved) => {
        const item = live?.item.id === saved.id ? live.item : saved;
        const asset = furniture.assetOf(item);
        return asset && shape(item, asset);
      })}
      {landing && shape(landing.item, placing, true)}
      {(live ?? landing)?.guides.map(({ kind, a, b }, i) => {
        const [p, q] = [screen(a), screen(b)];
        return (
          <line
            key={i}
            className={"fp-guide fp-guide--" + kind}
            x1={p.x}
            y1={p.y}
            x2={q.x}
            y2={q.y}
          />
        );
      })}
    </svg>
  );
}
