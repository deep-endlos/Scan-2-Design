import {
  Circle,
  Group,
  Image,
  Line,
  Rect,
  Shape,
  Text,
} from "./canvasPrimitives";
import type {
  CadEditableDraft,
  Level,
  Point,
  StructuralElement,
  Underlay,
} from "@scan-design/shared";
import { memo } from "react";
import {
  boundsOf,
  dimensionLabel,
  distance,
  flipY,
  pixelToPlan,
  pointAlong,
} from "./coordinates";
import type { PlanSelection } from "./commands";

export const selectedColor = "#087e85";
const wallColor = "#263b4a";
const points = (ring: readonly Point[]) => ring.flatMap(({ x, y }) => [x, -y]);

type CadLevel = CadEditableDraft["level"];

export function structureOutline({
  geometry,
}: StructuralElement | CadLevel["structural"][number]): Point[] {
  if (geometry.shape === "polygon") return geometry.outline;
  if (geometry.shape === "rect") {
    const angle = (geometry.rotationDeg * Math.PI) / 180;
    const halfW = geometry.widthMm / 2;
    const halfD = geometry.depthMm / 2;
    return (
      [
        [-halfW, -halfD],
        [halfW, -halfD],
        [halfW, halfD],
        [-halfW, halfD],
      ] as const
    ).map(([x, y]) => ({
      x: geometry.center.x + x * Math.cos(angle) - y * Math.sin(angle),
      y: geometry.center.y + x * Math.sin(angle) + y * Math.cos(angle),
    }));
  }
  const { a, b, widthMm } = geometry;
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const dx = (-Math.sin(angle) * widthMm) / 2;
  const dy = (Math.cos(angle) * widthMm) / 2;
  return [
    { x: a.x + dx, y: a.y + dy },
    { x: b.x + dx, y: b.y + dy },
    { x: b.x - dx, y: b.y - dy },
    { x: a.x - dx, y: a.y - dy },
  ];
}

export function levelBounds(
  level: Level,
  image?: HTMLImageElement,
  cadLevel?: CadLevel,
) {
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const extents: Point[] = [...level.nodes];
  for (const wall of level.walls) {
    const half = wall.thicknessMm / 2;
    for (const id of [wall.startNodeId, wall.endNodeId]) {
      const node = nodes.get(id);
      if (node)
        extents.push(
          { x: node.x - half, y: node.y - half },
          { x: node.x + half, y: node.y + half },
        );
    }
  }
  for (const room of level.rooms) extents.push(...room.polygon);
  for (const item of cadLevel?.structural ?? level.structural) {
    if (item.status !== "dismissed") extents.push(...structureOutline(item));
  }
  if (image && level.underlay) {
    const w = image.naturalWidth;
    const h = image.naturalHeight;
    for (const pixel of [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: h },
      { x: 0, y: h },
    ]) {
      extents.push(pixelToPlan(pixel, level.underlay));
    }
  }
  return boundsOf(extents);
}

export function RasterImage({
  image,
  underlay,
}: {
  image: HTMLImageElement;
  underlay: Underlay;
}) {
  return (
    <Image
      {...flipY(underlay.origin)}
      image={image}
      width={image.naturalWidth * underlay.scale}
      height={image.naturalHeight * underlay.scale}
      opacity={underlay.opacity}
      rotation={-underlay.rotationDeg}
      listening={false}
    />
  );
}

interface PlanDrawingProps {
  level: Level;
  cadLevel?: CadLevel | undefined;
  scale: number;
  selection: PlanSelection | null;
  onPick: (selection: PlanSelection) => void;
  onNodePreview: (id: string, point: Point) => void;
  onNodeMove: (id: string, point: Point) => void;
  canDrag: boolean;
  showNodes: boolean;
}

export const PlanDrawing = memo(function PlanDrawing({
  level,
  cadLevel,
  scale,
  selection,
  onPick,
  onNodePreview,
  onNodeMove,
  canDrag,
  showNodes,
}: PlanDrawingProps) {
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const byWall = new Map<
    string,
    (Level["openings"][number] | CadLevel["openings"][number])[]
  >();
  for (const opening of cadLevel?.openings ?? level.openings) {
    const group = byWall.get(opening.wallId) ?? [];
    group.push(opening);
    byWall.set(opening.wallId, group);
  }
  const selected = (type: PlanSelection["type"], id: string) =>
    selection?.type === type && selection.id === id;

  return (
    <>
      {level.rooms.map((room) => {
        const bounds = boundsOf(room.polygon);
        if (!bounds) return null;
        const center = {
          x: (bounds.min.x + bounds.max.x) / 2,
          y: -(bounds.min.y + bounds.max.y) / 2,
        };
        const label =
          room.label || room.type?.replaceAll("_", " ") || "Unassigned room";
        const width = Math.max(0, bounds.max.x - bounds.min.x);
        return (
          <Group
            key={room.id}
            onClick={() => onPick({ type: "room", id: room.id })}
            onTap={() => onPick({ type: "room", id: room.id })}
          >
            <Shape
              fill={selected("room", room.id) ? "#9ad8d3aa" : "#d5ece47d"}
              fillRule="evenodd"
              sceneFunc={(context, shape) => {
                context.beginPath();
                for (const ring of [room.polygon, ...(room.holes ?? [])]) {
                  ring.forEach(({ x, y }, index) =>
                    index === 0 ? context.moveTo(x, -y) : context.lineTo(x, -y),
                  );
                  context.closePath();
                }
                context.fillStrokeShape(shape);
              }}
            />
            <Text
              x={center.x - width / 2}
              y={center.y - 8 / scale}
              width={width}
              align="center"
              wrap="none"
              ellipsis
              text={label}
              fontSize={13 / scale}
              fontStyle="bold"
              fill="#325451"
              listening={false}
            />
          </Group>
        );
      })}
      {level.walls.map((wall, index) => {
        const a = nodes.get(wall.startNodeId);
        const b = nodes.get(wall.endNodeId);
        if (!a || !b) return null;
        const length = distance(a, b);
        const active = selected("wall", wall.id);
        if (!length)
          return (
            <Circle
              key={wall.id}
              {...flipY(a)}
              radius={Math.max(5 / scale, wall.thicknessMm / 2)}
              fill="#b95530"
              onClick={() => onPick({ type: "wall", id: wall.id })}
              onTap={() => onPick({ type: "wall", id: wall.id })}
            />
          );
        const openings = byWall.get(wall.id) ?? [];
        openings.sort((first, second) => first.offsetMm - second.offsetMm);
        let start = 0;
        const segments: [number, number][] = [];
        for (const opening of openings) {
          const offset = Math.min(length, opening.offsetMm);
          if (offset > start) segments.push([start, offset]);
          start = Math.max(
            start,
            Math.min(length, opening.offsetMm + opening.widthMm),
          );
        }
        if (start < length) segments.push([start, length]);
        const center = flipY(pointAlong(a, b, length / 2));
        const angle = Math.atan2(a.y - b.y, b.x - a.x);
        const labelOffset = wall.thicknessMm / 2 + 13 / scale;
        const labelWidth = 90 / scale;
        const dimLabel = dimensionLabel(length);
        const pickWall = () => onPick({ type: "wall", id: wall.id });

        return (
          <Group key={wall.id} name={`wall-${index + 1}`}>
            {segments.map(([from, to]) => (
              <Line
                key={from}
                points={points([pointAlong(a, b, from), pointAlong(a, b, to)])}
                stroke={active ? selectedColor : wallColor}
                strokeWidth={wall.thicknessMm}
                hitStrokeWidth={Math.max(wall.thicknessMm, 12 / scale)}
                onClick={pickWall}
                onTap={pickWall}
              />
            ))}
            {(active || length * scale >= 86) && (
              <Text
                x={center.x + Math.sin(angle) * labelOffset - labelWidth / 2}
                y={center.y - Math.cos(angle) * labelOffset - 6 / scale}
                width={labelWidth}
                text={dimLabel}
                fontSize={11 / scale}
                align="center"
                fill="#455968"
                listening={false}
              />
            )}
          </Group>
        );
      })}
      {(cadLevel?.structural ?? level.structural)
        .filter(
          (item) =>
            item.status !== "dismissed" || selected("structural", item.id),
        )
        .map((item) => {
          const active = selected("structural", item.id);
          const pick = () => onPick({ type: "structural", id: item.id });
          return (
            <Shape
              key={item.id}
              name={`structural-${item.id}`}
              fillRule="evenodd"
              sceneFunc={(context, shape) => {
                const rings = [
                  structureOutline(item),
                  ...(item.geometry.shape === "polygon"
                    ? item.geometry.holes
                    : []),
                ];
                context.beginPath();
                for (const ring of rings) {
                  ring.forEach(({ x, y }, i) =>
                    i === 0 ? context.moveTo(x, -y) : context.lineTo(x, -y),
                  );
                  context.closePath();
                }
                context.fillStrokeShape(shape);
              }}
              fill={item.status === "suggested" ? "#ffd88d" : "#91a5b5"}
              stroke={active ? selectedColor : "#8b5a22"}
              strokeWidth={(active ? 3 : 1) / scale}
              dash={item.status === "suggested" ? [4 / scale, 3 / scale] : []}
              onClick={pick}
              onTap={pick}
            />
          );
        })}
      {/* Aperture marks sit above structural footprints so overlapping beams remain
          visible while the door retains the topmost, independent hit target. */}
      {level.walls.flatMap((wall) => {
        const a = nodes.get(wall.startNodeId);
        const b = nodes.get(wall.endNodeId);
        if (!a || !b) return [];
        const length = distance(a, b);
        if (!length) return [];
        const angle = Math.atan2(a.y - b.y, b.x - a.x);
        return (byWall.get(wall.id) ?? []).map((opening) => {
          // Keep invalid imported openings visible at their stored positions for correction.
          const from = pointAlong(a, b, opening.offsetMm);
          const to = pointAlong(a, b, opening.offsetMm + opening.widthMm);
          const pick = () => onPick({ type: "opening", id: opening.id });
          const stroke = selected("opening", opening.id)
            ? selectedColor
            : "#527a95";
          const tick = (point: Point) => {
            const half = wall.thicknessMm / 2;
            const dx = -Math.sin(angle) * half;
            const dy = -Math.cos(angle) * half;
            return points([
              { x: point.x + dx, y: point.y + dy },
              { x: point.x - dx, y: point.y - dy },
            ]);
          };
          return (
            <Group
              key={opening.id}
              name={`opening-${opening.id}`}
              onClick={pick}
              onTap={pick}
            >
              <Line
                points={points([from, to])}
                stroke={stroke}
                strokeWidth={2 / scale}
                hitStrokeWidth={Math.max(wall.thicknessMm, 14 / scale)}
                dash={opening.kind === "window" ? [] : [5 / scale, 3 / scale]}
              />
              <Line
                points={tick(from)}
                stroke={stroke}
                strokeWidth={2 / scale}
              />
              <Line points={tick(to)} stroke={stroke} strokeWidth={2 / scale} />
            </Group>
          );
        });
      })}
      {showNodes &&
        level.nodes.map((node) => {
          const pick = () => onPick({ type: "node", id: node.id });
          return (
            <Circle
              key={node.id}
              {...flipY(node)}
              radius={(selected("node", node.id) ? 5.5 : 3.5) / scale}
              fill={selected("node", node.id) ? selectedColor : "#fff"}
              stroke={wallColor}
              strokeWidth={1.4 / scale}
              hitStrokeWidth={8 / scale}
              draggable={canDrag}
              onClick={pick}
              onTap={pick}
              onDragStart={pick}
              onDragMove={(event) =>
                onNodePreview(node.id, flipY(event.target.position()))
              }
              onDragEnd={(event) => {
                const point = flipY(event.target.position());
                event.target.position(flipY(node));
                onNodeMove(node.id, point);
              }}
            />
          );
        })}
    </>
  );
});

export function Grid({
  left,
  top,
  width,
  height,
  scale,
}: {
  left: number;
  top: number;
  width: number;
  height: number;
  scale: number;
}) {
  const nominal = 52 / scale;
  const power = 10 ** Math.floor(Math.log10(nominal));
  const step =
    ([1, 2, 5, 10].find((factor) => factor * power >= nominal) ?? 10) *
    power *
    scale;
  const x0 = ((left % step) + step) % step;
  const y0 = ((top % step) + step) % step;
  return (
    <Shape
      listening={false}
      stroke="#dce5e9"
      strokeWidth={1}
      sceneFunc={(context, shape) => {
        context.beginPath();
        for (let x = x0; x <= width; x += step) {
          context.moveTo(x, 0);
          context.lineTo(x, height);
        }
        for (let y = y0; y <= height; y += step) {
          context.moveTo(0, y);
          context.lineTo(width, y);
        }
        context.strokeShape(shape);
      }}
    />
  );
}

export function IssueMarker({ point, scale }: { point: Point; scale: number }) {
  const { x, y } = flipY(point);
  return (
    <Group x={x} y={y} listening={false}>
      <Circle
        radius={10 / scale}
        fill="#fff8"
        stroke="#b95530"
        strokeWidth={2 / scale}
      />
      <Rect
        x={-1 / scale}
        y={-5 / scale}
        width={2 / scale}
        height={7 / scale}
        fill="#b95530"
      />
      <Circle y={5 / scale} radius={1.2 / scale} fill="#b95530" />
    </Group>
  );
}
