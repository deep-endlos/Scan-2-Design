import { structureOutline, type ArcChain } from "@scan-design/shared/geometry";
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
  Underlay,
} from "@scan-design/shared";
import { roomLabelPosition } from "./room-label";
import { cadOpeningFit } from "@scan-design/shared/scene";
import { memo, useMemo } from "react";
import {
  boundsOf,
  dimensionLabel,
  distance,
  flipY,
  pixelToPlan,
  pointAlong,
} from "./coordinates";
import type { PlanSelection } from "./commands";
import type { Node as KonvaNode } from "konva/lib/Node";

export const selectedColor = "#087e85";
const wallColor = "#263b4a";
const points = (ring: readonly Point[]) => ring.flatMap(({ x, y }) => [x, -y]);

type CadLevel = CadEditableDraft["level"];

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

function solidSpans(length: number, gaps: [number, number][]) {
  const spans: [number, number][] = [];
  let start = 0;
  for (const [from, to] of gaps.sort(([a], [b]) => a - b)) {
    if (from > start) spans.push([start, Math.min(length, from)]);
    start = Math.max(start, to);
    if (start >= length) break;
  }
  if (start < length) spans.push([start, length]);
  return spans;
}

interface PlanDrawingProps {
  level: Level;
  cadLevel?: CadLevel | undefined;
  scale: number;
  selection: PlanSelection | null;
  onPick: (selection: PlanSelection) => void;
  onNodePreview: (id: string, point: Point, target: KonvaNode) => void;
  onNodeMove: (id: string, point: Point) => void;
  arcs: readonly ArcChain[];
  /** Inner nodes of curved walls. They move only with the whole curve. */
  hiddenNodes?: ReadonlySet<string> | undefined;
  /** One curvature handle per curved wall, keyed by the curve's first wall. */
  arcHandles?: readonly { key: string; point: Point }[] | undefined;
  onArcPreview?: (key: string, point: Point, target: KonvaNode) => void;
  onArcMove?: (key: string, point: Point) => void;
  canDrag: boolean;
  showNodes: boolean;
  dimensions: boolean;
  labels: boolean;
}

export const PlanDrawing = memo(function PlanDrawing({
  level,
  cadLevel,
  scale,
  selection,
  onPick,
  onNodePreview,
  onNodeMove,
  arcs,
  hiddenNodes,
  arcHandles,
  onArcPreview,
  onArcMove,
  canDrag,
  showNodes,
  dimensions,
  labels,
}: PlanDrawingProps) {
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const clashes = useMemo(() => {
    const ids = new Set<string>();
    if (cadLevel)
      for (const opening of cadLevel.openings) {
        const fit = cadOpeningFit(cadLevel, opening);
        if (!fit) continue;
        if (fit.outside || fit.conflicts.length) ids.add(opening.id);
        for (const conflict of fit.conflicts) ids.add(conflict.id);
      }
    return ids;
  }, [cadLevel]);
  const byWall = new Map<
    string,
    (Level["openings"][number] | CadLevel["openings"][number])[]
  >();
  for (const opening of cadLevel?.openings ?? level.openings) {
    const group = byWall.get(opening.wallId) ?? [];
    group.push(opening);
    byWall.set(opening.wallId, group);
  }
  const walls = new Map(level.walls.map((wall) => [wall.id, wall]));
  const arcByWall = new Map<string, ArcChain>();
  for (const arc of arcs) for (const id of arc.wallIds) arcByWall.set(id, arc);
  const selectedArc =
    selection?.type === "wall" ? arcByWall.get(selection.id) : undefined;
  const selected = (type: PlanSelection["type"], id: string) =>
    selection?.type === type && selection.id === id;

  const positions = level.rooms.map((room) => {
    const bounds = boundsOf(room.polygon);
    if (!labels || !bounds || (bounds.max.y - bounds.min.y) * scale < 34)
      return;
    const point = roomLabelPosition(room, bounds.min.y, bounds.max.y);
    return point && point.width * scale >= 42 ? point : undefined;
  });
  // Reserve screen space for room names before placing dimensions.
  const taken = positions.flatMap((point) =>
    point
      ? [
          {
            x: point.x,
            y: -point.y,
            w: Math.min(110, point.width * scale),
            h: 32,
          },
        ]
      : [],
  );
  const extent =
    dimensions && cadLevel && level.walls.length
      ? levelBounds(level, undefined, cadLevel)
      : null;
  return (
    <>
      {extent &&
        (["x", "y"] as const).map((axis) => {
          const span = extent.max[axis] - extent.min[axis];
          if (span * scale < 100) return null;
          const vertical = axis === "y";
          return (
            <Group
              key={axis}
              listening={false}
              x={extent.min.x - (vertical ? 30 : 0) / scale}
              y={-extent.max.y - (vertical ? 0 : 30) / scale}
              rotation={vertical ? 90 : 0}
            >
              <Line
                points={[0, 0, span, 0]}
                stroke="#536cb7"
                strokeWidth={1 / scale}
              />
              {[0, span].map((x) => (
                <Line
                  key={x}
                  points={[x, -5 / scale, x, 5 / scale]}
                  stroke="#536cb7"
                  strokeWidth={1 / scale}
                />
              ))}
              <Text
                x={span / 2 - 45 / scale}
                y={-6 / scale}
                width={90 / scale}
                align="center"
                text={Math.round(span) + " mm"}
                fill="#384e93"
                stroke="white"
                strokeWidth={3 / scale}
                fillAfterStrokeEnabled
                fontStyle="bold"
                fontSize={12 / scale}
              />
            </Group>
          );
        })}
      {level.rooms.map((room, index) => {
        const center = positions[index];
        const label =
          room.label ||
          room.type?.replaceAll("_", " ") ||
          "Room " + (index + 1);
        const width = center ? center.width : 0;
        return (
          <Group
            key={room.id}
            onClick={() => onPick({ type: "room", id: room.id })}
            onTap={() => onPick({ type: "room", id: room.id })}
          >
            <Shape
              fill={
                selected("room", room.id)
                  ? "#a2d7ffbb"
                  : !cadLevel
                    ? "#fffdf7b8"
                    : room.type === "balcony" || room.type === "outdoor"
                      ? "#dee8d6b8"
                      : room.type === "bathroom" ||
                          room.type === "toilet" ||
                          room.type === "utility"
                        ? "#ecf6fbc4"
                        : room.type === "bedroom"
                          ? "#f4e6d5bf"
                          : "#fffdf8bd"
              }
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
            {center && (
              <Text
                x={center.x - width / 2}
                y={-center.y - 14 / scale}
                width={width}
                align="center"
                wrap="none"
                ellipsis
                text={
                  label + "\n" + (room.areaSqMm / 1e6).toFixed(2) + " m\u00b2"
                }
                lineHeight={1.25}
                fontSize={12 / scale}
                fontStyle="bold"
                fill="#192637"
                stroke="white"
                strokeWidth={2 / scale}
                fillAfterStrokeEnabled
                listening={false}
              />
            )}
          </Group>
        );
      })}
      {level.walls.map((wall, index) => {
        const a = nodes.get(wall.startNodeId);
        const b = nodes.get(wall.endNodeId);
        if (!a || !b) return null;
        const length = distance(a, b);
        const arc = arcByWall.get(wall.id);
        const active = arc ? selectedArc === arc : selected("wall", wall.id);
        if (arc) {
          if (arc.wallIds[0] !== wall.id) return null;
          // Canvas y points down. The midpoint determines which sweep to
          // draw, including major arcs that cross the angle discontinuity.
          const center = flipY(arc.center);
          const angle = (p: Point) =>
            Math.atan2(arc.center.y - p.y, p.x - arc.center.x);
          const start = angle(nodes.get(arc.nodeIds[0]!)!);
          const middle = angle(arc.mid);
          const half = Math.atan2(
            Math.sin(middle - start),
            Math.cos(middle - start),
          );
          const length = 2 * Math.abs(half) * arc.radius;
          // Project each opening's chord stations onto the curve, keeping
          // its original host and direction for independent opening edits.
          const gaps: [number, number][] = [];
          const sign = Math.sign(half);
          const tau = 2 * Math.PI;
          const station = (point: Point) =>
            ((sign * (angle(point) - start) + tau) % tau) * arc.radius;
          for (const id of arc.wallIds) {
            const host = walls.get(id)!;
            const from = nodes.get(host.startNodeId)!;
            const to = nodes.get(host.endNodeId)!;
            const chord = distance(from, to);
            const at = (offset: number) =>
              station(
                offset <= 0
                  ? from
                  : offset >= chord
                    ? to
                    : pointAlong(from, to, offset),
              );
            for (const opening of byWall.get(id) ?? []) {
              const near = at(opening.offsetMm);
              const far = at(opening.offsetMm + opening.widthMm);
              gaps.push([Math.min(near, far), Math.max(near, far)]);
            }
          }
          const spans = solidSpans(length, gaps);
          const pick = () => onPick({ type: "wall", id: wall.id });
          const labelRadius = arc.radius + wall.thicknessMm / 2 + 14 / scale;
          return (
            <Group key={wall.id} name="arc-wall" onClick={pick} onTap={pick}>
              {[true, false].map((outline) => (
                <Shape
                  key={String(outline)}
                  listening={!outline}
                  stroke={
                    active ? selectedColor : outline ? "#283344" : "#adb5be"
                  }
                  strokeWidth={wall.thicknessMm + (outline ? 2 / scale : 0)}
                  hitStrokeWidth={Math.max(wall.thicknessMm, 12 / scale)}
                  sceneFunc={(context, shape) => {
                    context.beginPath();
                    for (const [from, to] of spans) {
                      const a = start + (sign * from) / arc.radius;
                      const b = start + (sign * to) / arc.radius;
                      context.moveTo(
                        center.x + arc.radius * Math.cos(a),
                        center.y + arc.radius * Math.sin(a),
                      );
                      context.arc(
                        center.x,
                        center.y,
                        arc.radius,
                        a,
                        b,
                        half < 0,
                      );
                    }
                    context.strokeShape(shape);
                  }}
                />
              ))}
              {dimensions && (active || length * scale >= 86) && (
                <Text
                  x={center.x + labelRadius * Math.cos(middle)}
                  y={center.y + labelRadius * Math.sin(middle)}
                  offsetX={50 / scale}
                  offsetY={6 / scale}
                  width={100 / scale}
                  text={
                    cadLevel
                      ? Math.round(length) + " mm"
                      : dimensionLabel(length)
                  }
                  fontSize={11 / scale}
                  fontStyle="bold"
                  align="center"
                  fill="#455968"
                  stroke="white"
                  strokeWidth={2 / scale}
                  fillAfterStrokeEnabled
                  listening={false}
                />
              )}
            </Group>
          );
        }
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
        const segments = solidSpans(
          length,
          openings.map(({ offsetMm, widthMm }) => [
            offsetMm,
            offsetMm + widthMm,
          ]),
        );
        const center = flipY(pointAlong(a, b, length / 2));
        const angle = Math.atan2(a.y - b.y, b.x - a.x);
        const labelOffset = wall.thicknessMm / 2 + 13 / scale;
        const labelWidth = 90 / scale;
        const dimLabel = cadLevel
          ? Math.round(length) + " mm"
          : dimensionLabel(length);
        const vertical = Math.abs(Math.sin(angle)) > 0.7;
        const box = {
          x: center.x + Math.sin(angle) * labelOffset,
          y: center.y - Math.cos(angle) * labelOffset,
          w: vertical ? 16 : 65,
          h: vertical ? 65 : 16,
        };
        const showDimension =
          dimensions &&
          (active ||
            (length * scale >= 86 &&
              taken.length < 512 &&
              !taken.some(
                (other) =>
                  Math.abs(box.x - other.x) * scale < (box.w + other.w) / 2 &&
                  Math.abs(box.y - other.y) * scale < (box.h + other.h) / 2,
              )));
        if (showDimension) taken.push(box);
        const pickWall = () => onPick({ type: "wall", id: wall.id });

        return (
          <Group key={wall.id} name={`wall-${index + 1}`}>
            {segments.map(([from, to]) => (
              <Group key={from}>
                <Line
                  points={points([
                    pointAlong(a, b, from),
                    pointAlong(a, b, to),
                  ])}
                  stroke={active ? selectedColor : "#283344"}
                  strokeWidth={wall.thicknessMm + 2 / scale}
                  listening={false}
                />
                <Line
                  points={points([
                    pointAlong(a, b, from),
                    pointAlong(a, b, to),
                  ])}
                  stroke={active ? selectedColor : "#adb5be"}
                  strokeWidth={wall.thicknessMm}
                  hitStrokeWidth={Math.max(wall.thicknessMm, 12 / scale)}
                  onClick={pickWall}
                  onTap={pickWall}
                />
              </Group>
            ))}
            {showDimension && (
              <Text
                x={box.x}
                y={box.y}
                offsetX={labelWidth / 2}
                offsetY={6 / scale}
                rotation={
                  (angle * 180) / Math.PI +
                  (Math.abs(angle) > Math.PI / 2 ? 180 : 0)
                }
                fontStyle="bold"
                stroke="white"
                strokeWidth={2 / scale}
                fillAfterStrokeEnabled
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
              fill={
                clashes.has(item.id)
                  ? "#ff9898"
                  : item.status === "suggested"
                    ? "#ffd88d"
                    : "#91a5b5"
              }
              stroke={
                clashes.has(item.id)
                  ? "#c11928"
                  : active
                    ? selectedColor
                    : "#8b5a22"
              }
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
          const stroke = clashes.has(opening.id)
            ? "#c11928"
            : selected("opening", opening.id)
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
              <Group
                {...flipY(from)}
                rotation={(angle * 180) / Math.PI}
                listening={false}
              >
                {opening.kind === "window" && (
                  <Rect
                    y={-wall.thicknessMm * 0.36}
                    width={opening.widthMm}
                    height={wall.thicknessMm * 0.72}
                    fill="#e0f2ff"
                    stroke={stroke}
                    strokeWidth={1 / scale}
                  />
                )}
                {opening.kind === "door" &&
                  opening.swing &&
                  ["left", "right"].includes(opening.swing) && (
                    <Group
                      x={opening.swing === "right" ? opening.widthMm : 0}
                      scaleX={opening.swing === "right" ? -1 : 1}
                    >
                      <Line
                        points={[0, 0, 0, -opening.widthMm]}
                        stroke={stroke}
                        strokeWidth={2 / scale}
                      />
                      <Line
                        points={Array.from({ length: 25 }, (_, i) => [
                          Math.cos((i * Math.PI) / 48) * opening.widthMm,
                          -Math.sin((i * Math.PI) / 48) * opening.widthMm,
                        ]).flat()}
                        stroke={stroke}
                        strokeWidth={1 / scale}
                      />
                    </Group>
                  )}
                {opening.kind === "door" &&
                  dimensions &&
                  opening.widthMm * scale > 32 && (
                    <Text
                      y={-6 / scale}
                      width={opening.widthMm}
                      text="D"
                      align="center"
                      fontSize={11 / scale}
                      fill={stroke}
                      stroke="white"
                      strokeWidth={3 / scale}
                      fillAfterStrokeEnabled
                    />
                  )}
              </Group>
              <Line
                points={points([from, to])}
                stroke={stroke}
                strokeWidth={(clashes.has(opening.id) ? 4 : 2) / scale}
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
          if (hiddenNodes?.has(node.id) && !selected("node", node.id))
            return null;
          const pick = () => onPick({ type: "node", id: node.id });
          return (
            <Circle
              key={node.id}
              {...flipY(node)}
              radius={
                (selected("node", node.id)
                  ? 5.5
                  : cadLevel && scale < 0.12
                    ? 2
                    : 3.5) / scale
              }
              fill={selected("node", node.id) ? selectedColor : "#fff"}
              stroke={wallColor}
              strokeWidth={1.4 / scale}
              hitStrokeWidth={8 / scale}
              draggable={canDrag}
              onClick={pick}
              onTap={pick}
              onDragStart={pick}
              onDragMove={(event) =>
                onNodePreview(
                  node.id,
                  flipY(event.target.position()),
                  event.target,
                )
              }
              onDragEnd={(event) => {
                const point = flipY(event.target.position());
                event.target.position(flipY(node));
                onNodeMove(node.id, point);
              }}
            />
          );
        })}
      {showNodes &&
        canDrag &&
        arcHandles?.map(({ key, point }) => {
          const size = 7 / scale;
          return (
            <Rect
              key={"arc:" + key}
              {...flipY(point)}
              width={size}
              height={size}
              offsetX={size / 2}
              offsetY={size / 2}
              rotation={45}
              fill="#fff6e8"
              stroke="#b95530"
              strokeWidth={1.4 / scale}
              hitStrokeWidth={10 / scale}
              draggable
              name="arc-handle"
              onClick={() => onPick({ type: "wall", id: key })}
              onTap={() => onPick({ type: "wall", id: key })}
              onMouseEnter={(event) => {
                const stage = event.target.getStage();
                if (stage) stage.container().style.cursor = "move";
              }}
              onMouseLeave={(event) => {
                const stage = event.target.getStage();
                if (stage) stage.container().style.cursor = "";
              }}
              onDragMove={(event) =>
                onArcPreview?.(
                  key,
                  flipY(event.target.position()),
                  event.target,
                )
              }
              onDragEnd={(event) => {
                const next = flipY(event.target.position());
                event.target.position(flipY(point));
                onArcMove?.(key, next);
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
      stroke="#ffffffac"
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
