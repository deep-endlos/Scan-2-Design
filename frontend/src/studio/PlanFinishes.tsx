import type {
  CadEditableDraft,
  DesignState,
  Level,
  Point,
} from "@scan-design/shared";
import { footprint, structureOutline } from "@scan-design/shared/geometry";
import { fileUrl } from "./CatalogueSidebar";
import { dist } from "./model";

type Props = {
  design: DesignState;
  level: Level;
  structural: Level["structural"] | CadEditableDraft["level"]["structural"];
  mm: number;
  width: number;
  height: number;
  screen: (p: Point) => Point;
};
// The existing SVG texture patterns sit beneath Pixi's transparent canvas.
// Use the exact same camera transform for every zoom level, including the preview.
export function FloorPatterns({
  design,
  level: l,
  mm,
  width,
  height,
  screen,
  opacity,
}: Props & { opacity: number }) {
  const zero = screen({ x: 0, y: 0 });
  return (
    <svg
      className="finish-plan"
      aria-label="2D floor finishes"
      width={width}
      height={height}
    >
      <g
        transform={
          "translate(" + zero.x + " " + zero.y + ") scale(" + 1 / mm + ")"
        }
      >
        <defs>
          {design.assets
            .filter((a) => a.maps.color)
            .map((a) => (
              <pattern
                key={a.assetId + a.revision}
                id={a.assetId + "-" + a.revision}
                patternUnits="userSpaceOnUse"
                width={a.dimensions.widthMm}
                height={a.dimensions.heightMm}
              >
                <image
                  href={fileUrl(a, "color")}
                  width={a.dimensions.widthMm}
                  height={a.dimensions.heightMm}
                  preserveAspectRatio="none"
                />
              </pattern>
            ))}
        </defs>
        {l.rooms.map((room) => {
          const f = design.finishes.find(
            (f) => "roomId" in f && f.roomId === room.id && f.levelId === l.id,
          );
          const color = design.assets.find(
            (a) => a.assetId === f?.assetId && a.revision === f.revision,
          )?.color;
          return (
            <path
              key={room.id}
              data-room={room.id}
              fillRule="evenodd"
              d={[room.polygon, ...(room.holes ?? [])]
                .map(
                  (ring) =>
                    "M" + ring.map((p) => p.x + "," + -p.y).join("L") + "Z",
                )
                .join(" ")}
              fill={
                color ??
                (f ? "url(#" + f.assetId + "-" + f.revision + ")" : "none")
              }
              fillOpacity={opacity}
            />
          );
        })}
      </g>
    </svg>
  );
}
// Overlay the finished edge on its own side of the wall centreline.
export function FinishOutlines({
  design,
  structural,
  level: l,
  mm,
  width,
  height,
  screen,
  selected,
}: Props & { selected: string | undefined }) {
  return (
    <svg
      className="finish-plan"
      width={width}
      height={height}
      aria-hidden="true"
    >
      {design.finishes.map((f) => {
        if (f.levelId !== l.id) return null;
        if ("columnId" in f) {
          const column = structural.find((s) => s.id === f.columnId);
          const round = l.fixtures?.find((x) => x.id === f.columnId);
          const ring = column
            ? structureOutline(column)
            : round && footprint(round);
          return ring ? (
            <polygon
              key={f.columnId}
              data-column={f.columnId}
              points={ring
                .map((p) => screen(p).x + "," + screen(p).y)
                .join(" ")}
              fill="none"
              stroke="#d28b36"
              strokeWidth={3}
            />
          ) : null;
        }
        if (!("wallId" in f)) return null;
        const wall = l.walls.find((w) => w.id === f.wallId);
        const a = l.nodes.find((n) => n.id === wall?.startNodeId),
          b = l.nodes.find((n) => n.id === wall?.endNodeId);
        if (!wall || !a || !b) return null;
        const k =
          ((f.side === "A" ? 1 : -1) * wall.thicknessMm) /
          (2 * mm * dist(a, b));
        const dx = (a.y - b.y) * k,
          dy = (a.x - b.x) * k;
        return (
          <line
            key={f.wallId + f.side}
            data-face={f.side}
            x1={screen(a).x + dx}
            y1={screen(a).y + dy}
            x2={screen(b).x + dx}
            y2={screen(b).y + dy}
            stroke="#d28b36"
            strokeWidth={3}
          />
        );
      })}
      {l.rooms
        .filter((r) => r.id === selected)
        .map((r) => (
          <polygon
            key={r.id}
            points={r.polygon
              .map((p) => screen(p).x + "," + screen(p).y)
              .join(" ")}
            fill="none"
            stroke="#1474fa"
            strokeWidth={3}
          />
        ))}
    </svg>
  );
}
