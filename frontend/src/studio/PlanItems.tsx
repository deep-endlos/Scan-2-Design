import { useRef, useState, type PointerEvent } from "react";
import type { CatalogueAsset, PlacedItem, Point } from "@scan-design/shared";
import { itemFootprint } from "@scan-design/shared/geometry";
import type { Furniture } from "./DesignStudio";
import { dist } from "./model";

/** Distance from the back edge to the turning knob, in CSS pixels. */
const KNOB = 24;
const turn = (deg: number) => ((Math.round(deg) % 360) + 360) % 360;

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
  const drag = useRef<{ from: Point; item: PlacedItem; turning: boolean }>(
    undefined,
  );
  const [live, setLive] = useState<PlacedItem>();
  const { selected, placing } = furniture;

  function begin(item: PlacedItem, turning: boolean) {
    return (e: PointerEvent<SVGElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      furniture.onSelect(item.id);
      drag.current = { from: toPlan(e), item, turning };
    };
  }
  function move(e: PointerEvent<SVGElement>) {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    const p = toPlan(e);
    if (!live && dist(p, d.from) < 3 * mm) return;
    if (d.turning) {
      const angle =
        (Math.atan2(p.y - d.item.y, p.x - d.item.x) * 180) / Math.PI - 90;
      // Shift turns freely. Otherwise stop at every 15 degrees.
      setLive({
        ...d.item,
        rotationDeg: turn(e.shiftKey ? angle : Math.round(angle / 15) * 15),
      });
    } else
      setLive({
        ...d.item,
        x: Math.round(d.item.x + p.x - d.from.x),
        y: Math.round(d.item.y + p.y - d.from.y),
      });
  }
  function end(e: PointerEvent<SVGElement>) {
    if (!drag.current) return;
    e.stopPropagation();
    drag.current = undefined;
    setLive(undefined);
    if (live && e.type === "pointerup") furniture.change(live);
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
    const ring = itemFootprint(item, asset.dimensions);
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
    return (
      <g
        key={item.id}
        className={
          "fp-item" +
          (active || preview ? " fp-item--active" : "") +
          (issue ? " fp-item--issue" : "")
        }
      >
        <polygon
          points={points(ring)}
          data-item={preview ? undefined : item.id}
          {...(interactive && !preview
            ? {
                role: "button",
                tabIndex: 0,
                "aria-label": asset.name,
                "aria-pressed": active,
                onPointerDown: begin(item, false),
                onKeyDown: (e: React.KeyboardEvent) => {
                  const step = e.shiftKey ? 100 : 10;
                  const by = {
                    ArrowLeft: [-step, 0],
                    ArrowRight: [step, 0],
                    ArrowUp: [0, step],
                    ArrowDown: [0, -step],
                  }[e.key];
                  if (e.key === "Enter") furniture.onSelect(item.id);
                  else if (by)
                    furniture.change({
                      ...item,
                      x: item.x + by[0]!,
                      y: item.y + by[1]!,
                    });
                  else return;
                  e.preventDefault();
                  e.stopPropagation();
                },
                ...handlers,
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
        {interactive && active && !preview && (
          <>
            <path d={`M${back.x} ${back.y}L${knob.x} ${knob.y}`} />
            <circle
              cx={knob.x}
              cy={knob.y}
              r={7}
              onPointerDown={begin(item, true)}
              {...handlers}
            >
              <title>Drag to turn. Hold Shift for any angle.</title>
            </circle>
          </>
        )}
      </g>
    );
  }
  return (
    <svg
      className={
        "fp-items" + (interactive && !placing ? "" : " fp-items--still")
      }
      aria-label="Furniture"
    >
      {furniture.items.map((saved) => {
        const item = live?.id === saved.id ? live : saved;
        const asset = furniture.assetOf(item);
        return asset && shape(item, asset);
      })}
      {placing &&
        ghost &&
        shape(
          {
            id: "ghost",
            levelId: "",
            assetId: placing.assetId,
            revision: placing.revision,
            ...ghost,
            rotationDeg: 0,
          },
          placing,
          true,
        )}
    </svg>
  );
}
