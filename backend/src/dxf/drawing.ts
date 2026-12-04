import { createRequire } from "node:module";
import type { DxfParser as DxfParserType } from "dxf-parser";
import {
  MAX_LAYER_PREVIEW_PRIMITIVES,
  type Bounds2d,
  type DxfInfo,
  type DxfUnits,
  type LayerPreview,
  type LayerPreviewPrimitive,
  type LayerRole,
  type NormalizationWarning,
  type Point,
} from "@scan-design/shared";
import { SourceProcessingError } from "../worker/source/error.js";
import {
  hatchBoundary,
  malformedDxf,
  readAscii,
  type RawEntity,
} from "./ascii.js";
import { add, distance, normal, scale, subtract } from "./vectors.js";

// The package's Node entry exports the constructor via CommonJS. Its declarations
// describe the separate ESM entry used by bundlers.
const DxfParser: typeof DxfParserType = createRequire(import.meta.url)(
  "dxf-parser",
);

interface Vertex extends Point {
  bulge?: number;
}
interface Entity {
  type: string;
  layer?: string;
  handle?: string | number;
  inPaperSpace?: boolean;
  vertices?: Vertex[];
  points?: Point[];
  center?: Point;
  position?: Point;
  radius?: number;
  startAngle?: number;
  angleLength?: number;
  endAngle?: number;
  shape?: boolean;
  name?: string;
  rotation?: number;
  xScale?: number;
  yScale?: number;
  rowCount?: number;
  columnCount?: number;
  rowSpacing?: number;
  columnSpacing?: number;
}
interface Block {
  position?: Point;
  entities?: Entity[];
}
interface ParsedDrawing {
  header?: Record<string, unknown>;
  entities: Entity[];
  blocks?: Record<string, Block>;
  tables?: { layer?: { layers: Record<string, { color?: number }> } };
}

export interface Shape {
  type: string;
  layer: string;
  ref: string;
  points: [Point, Point, ...Point[]];
  closed?: boolean;
  curved?: boolean;
  arcCenter?: Point;
  circle?: { center: Point; radius: number };
  inserts: { ref: string; layer: string }[];
}

export const MM_PER_UNIT: Record<DxfUnits, number> = {
  in: 25.4,
  ft: 304.8,
  mm: 1,
  cm: 10,
  m: 1000,
};
const INSUNITS: Partial<Record<number, DxfUnits>> = {
  1: "in",
  2: "ft",
  4: "mm",
  5: "cm",
  6: "m",
};
const ORIGIN: Point = { x: 0, y: 0 };
const TAU = 2 * Math.PI;
const identity = (point: Point) => ({ x: point.x, y: point.y });
const supported = new Set([
  "LINE",
  "LWPOLYLINE",
  "POLYLINE",
  "ARC",
  "CIRCLE",
  "SOLID",
  "HATCH",
  "INSERT",
]);

function cleanPoint(point: Point): Point {
  if (
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    Math.abs(point.x) > 1e12 ||
    Math.abs(point.y) > 1e12
  )
    malformedDxf();
  return { x: point.x, y: point.y };
}

function curve(center: Point, radius: number, start: number, span: number) {
  if (
    !Number.isFinite(radius) ||
    radius <= 0 ||
    !Number.isFinite(start) ||
    !Number.isFinite(span) ||
    Math.abs(span) > TAU + 1e-8
  )
    malformedDxf();
  const count = Math.max(1, Math.ceil(Math.abs(span) / (Math.PI / 16)));
  return Array.from({ length: count + 1 }, (_, index) => {
    const angle = start + (span * index) / count;
    return {
      x: center.x + radius * Math.cos(angle),
      y: center.y + radius * Math.sin(angle),
    };
  });
}

function polyline(vertices: Vertex[], closed: boolean) {
  const [first] = vertices;
  const points: Point[] = first ? [first] : [];
  let curved = false;
  for (const [i, a] of vertices.entries()) {
    const b = vertices[i + 1] ?? (closed ? first : undefined);
    if (!b) break;
    if (!a.bulge || !distance(a, b)) {
      points.push(b);
      continue;
    }
    const delta = subtract(b, a);
    const center = add(
      scale(add(a, b), 0.5),
      scale(normal(delta), (1 / a.bulge - a.bulge) / 4),
    );
    const start = Math.atan2(a.y - center.y, a.x - center.x);
    points.push(
      ...curve(
        center,
        distance(a, center),
        start,
        4 * Math.atan(a.bulge),
      ).slice(1, -1),
      b,
    );
    curved = true;
  }
  if (closed && points.length > 1) points.pop();
  return { points, curved };
}

function geometry(
  entity: Entity,
): Pick<Shape, "closed" | "curved" | "arcCenter" | "circle"> & {
  points: Point[];
} {
  switch (entity.type) {
    case "LINE":
      if (entity.vertices?.length !== 2) malformedDxf();
      return { points: entity.vertices };
    case "LWPOLYLINE":
    case "POLYLINE":
    case "HATCH":
      return {
        ...polyline(entity.vertices ?? [], Boolean(entity.shape)),
        closed: entity.shape,
      };
    case "SOLID": {
      const [a, b, c, d] = entity.points ?? [];
      return {
        points: a && b && c ? [a, b, ...(d ? [d] : []), c] : [],
        closed: true,
      };
    }
    case "ARC":
    case "CIRCLE": {
      if (!entity.center || entity.radius === undefined) malformedDxf();
      const { center, radius } = entity;
      const closed = entity.type === "CIRCLE";
      const start = entity.startAngle ?? 0;
      const sweep = entity.angleLength ?? (entity.endAngle ?? start) - start;
      const span = closed ? TAU : sweep < 0 ? sweep + TAU : sweep;
      const points = curve(center, radius, start, span);
      if (closed) points.pop();
      return {
        points,
        closed,
        curved: true,
        arcCenter: closed ? undefined : center,
        circle: closed ? { center, radius } : undefined,
      };
    }
    default:
      return { points: [] };
  }
}

function transformInsert(
  entity: Entity,
  block: Block,
  row: number,
  column: number,
) {
  const angle = ((entity.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const base = block.position ?? ORIGIN;
  const position = entity.position ?? ORIGIN;
  return (point: Point) => {
    const x =
      (point.x - base.x) * (entity.xScale ?? 1) +
      column * (entity.columnSpacing ?? 0);
    const y =
      (point.y - base.y) * (entity.yScale ?? 1) +
      row * (entity.rowSpacing ?? 0);
    return {
      x: position.x + x * cos - y * sin,
      y: position.y + x * sin + y * cos,
    };
  };
}

const groupValue = (record: RawEntity, code: number) =>
  record.groups.find((group) => group.code === code)?.value;

export function parseDrawing(bytes: Uint8Array, maxEntities: number) {
  const {
    ascii,
    entities: records,
    blockHatches,
  } = readAscii(bytes, maxEntities);
  let parsed: ParsedDrawing;
  try {
    const drawing = new DxfParser().parseSync(ascii);
    if (!drawing) malformedDxf();
    parsed = drawing as unknown as ParsedDrawing;
  } catch {
    malformedDxf();
  }

  const warnings: NormalizationWarning[] = [];
  let dropped = 0;
  let expanded = 0;
  let expandedPoints = 0;
  const shapes: Shape[] = [];
  const layerCounts = new Map<string, Map<string, number>>();
  const count = (layer: string, type: string, increment = 1) => {
    const counts = layerCounts.get(layer) ?? new Map<string, number>();
    counts.set(type, (counts.get(type) ?? 0) + increment);
    layerCounts.set(layer, counts);
  };
  for (const layer of Object.keys(parsed.tables?.layer?.layers ?? {}))
    layerCounts.set(layer, new Map());
  for (const record of records) {
    if (groupValue(record, 67) === "1") continue;
    count(groupValue(record, 8) || "0", record.type);
    if (!supported.has(record.type)) dropped++;
  }

  function hatches(records: RawEntity[]) {
    return records
      .filter(({ type }) => type === "HATCH")
      .flatMap((record) => {
        const handle = groupValue(record, 5) ?? "hatch";
        const layer = groupValue(record, 8) || "0";
        const paths = hatchBoundary(record.groups);
        if (!paths.length) {
          dropped++;
          warnings.push({
            code: "INVALID_STRUCTURAL_HINT",
            message: "Hatch has no supported boundary.",
            layer,
            ref: handle,
          });
        }
        return paths.map((vertices, index): Entity => ({
          type: "HATCH",
          layer,
          handle: `${handle}.${index + 1}`,
          vertices,
          shape: true,
        }));
      });
  }

  function visit(
    entity: Entity,
    transform: (point: Point) => Point,
    parentLayer: string,
    inserts: Shape["inserts"],
    stack: string[],
    path: string,
  ) {
    if (++expanded > maxEntities)
      throw new SourceProcessingError(
        "DXF_ENTITY_LIMIT_EXCEEDED",
        "Expanded block geometry exceeds the entity limit.",
      );
    if (entity.inPaperSpace) return;
    const layer =
      entity.layer && entity.layer !== "0" ? entity.layer : parentLayer;
    if (inserts.length && !layerCounts.has(layer)) count(layer, entity.type, 0);
    if (entity.type === "INSERT") {
      const name = entity.name ?? "";
      const blocks = parsed.blocks ?? {};
      const block = Object.hasOwn(blocks, name) ? blocks[name] : undefined;
      if (
        !block ||
        !entity.position ||
        stack.includes(name) ||
        stack.length >= 32
      ) {
        dropped++;
        warnings.push({
          code: "BLOCK_UNRESOLVED",
          message: "Block is missing, recursive, or nested too deeply.",
          layer,
          ref: path,
        });
        return;
      }
      const children = [
        ...(block.entities ?? []).filter(({ type }) => type !== "HATCH"),
        ...hatches(blockHatches.get(name) ?? []),
      ];
      const rows = entity.rowCount || 1;
      const columns = entity.columnCount || 1;
      if (
        !Number.isSafeInteger(rows) ||
        !Number.isSafeInteger(columns) ||
        rows < 1 ||
        columns < 1 ||
        rows * columns * Math.max(1, children.length) > maxEntities
      )
        throw new SourceProcessingError(
          "DXF_ENTITY_LIMIT_EXCEEDED",
          "Block array exceeds the DXF entity limit.",
        );
      for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
          const instance =
            rows * columns === 1 ? path : `${path}[${row},${column}]`;
          const local = transformInsert(entity, block, row, column);
          children.forEach((child, index) =>
            visit(
              child,
              (point) => transform(local(point)),
              layer,
              [...inserts, { ref: instance, layer }],
              [...stack, name],
              `${instance}/${child.handle ?? index + 1}`,
            ),
          );
        }
      }
      return;
    }
    if (!supported.has(entity.type)) return;
    const raw = geometry(entity);
    expandedPoints += raw.points.length;
    if (expandedPoints > 2_000_000)
      throw new SourceProcessingError(
        "DXF_ENTITY_LIMIT_EXCEEDED",
        "Flattened drawing exceeds the DXF geometry limit.",
      );
    const [first, second, ...rest] = raw.points.map((point) =>
      cleanPoint(transform(point)),
    );
    if (!first || !second) {
      dropped++;
      warnings.push({
        code: "DEGENERATE_SEGMENT",
        message: "Entity provides no usable geometry.",
        layer,
        ref: path,
      });
      return;
    }
    const points: Shape["points"] = [first, second, ...rest];
    let circle: Shape["circle"];
    if (raw.circle) {
      const center = cleanPoint(transform(raw.circle.center));
      const radius = distance(points[0], center);
      if (
        radius > 0 &&
        points.every(
          (point) =>
            Math.abs(distance(point, center) - radius) <= radius * 1e-8,
        )
      )
        circle = { center, radius };
    }
    shapes.push({
      ...raw,
      points,
      layer,
      type: entity.type,
      ref: path,
      circle,
      inserts,
      arcCenter: raw.arcCenter && cleanPoint(transform(raw.arcCenter)),
    });
  }

  const model = [
    ...parsed.entities.filter(({ type }) => type !== "HATCH"),
    ...hatches(records.filter((record) => groupValue(record, 67) !== "1")),
  ];
  model.forEach((entity, index) =>
    visit(entity, identity, "0", [], [], String(entity.handle ?? index + 1)),
  );
  return { shapes, warnings, dropped, parsed, layerCounts };
}

function bounds(shapes: Shape[]): Bounds2d | null {
  if (!shapes.length) return null;
  const min = { x: Infinity, y: Infinity };
  const max = { x: -Infinity, y: -Infinity };
  for (const { points } of shapes) {
    for (const { x, y } of points) {
      min.x = Math.min(x, min.x);
      min.y = Math.min(y, min.y);
      max.x = Math.max(x, max.x);
      max.y = Math.max(y, max.y);
    }
  }
  return { min, max };
}

function suggestRole(name: string): LayerRole {
  const words = name.toUpperCase().split(/[^A-Z0-9]+/);
  const rules: [RegExp, LayerRole][] = [
    [/^(DIM|TEXT|ANNO|FURN|GRID)/, "ignore"],
    [/^(DOOR|DRS?$)/, "door"],
    [/^(WIN|GLAZ)/, "window"],
    [/^(COL|PILLAR)/, "column"],
    [/^BEAM/, "beam"],
    [/^(WALL|PARTITION)/, "wall"],
  ];
  return (
    rules.find(([rule]) => words.some((word) => rule.test(word)))?.[1] ??
    "ignore"
  );
}

export function inspectDrawing(
  bytes: Uint8Array,
  sourceId: string,
  maxEntities: number,
): { dxfInfo: DxfInfo; layerPreview: LayerPreview } {
  const { shapes, parsed, layerCounts } = parseDrawing(bytes, maxEntities);
  const bbox = bounds(shapes);
  const extent = bbox
    ? Math.max(bbox.max.x - bbox.min.x, bbox.max.y - bbox.min.y)
    : 0;
  const declared = INSUNITS[Number(parsed.header?.["$INSUNITS"])];
  const converted = declared ? extent * MM_PER_UNIT[declared] : 0;
  const plausible =
    declared && (!extent || (converted >= 2_000 && converted <= 200_000));
  const guessed: DxfUnits =
    extent < 60 && extent > 0
      ? "m"
      : extent < 1_000 && extent > 0
        ? "cm"
        : "mm";
  const layers = [...layerCounts].map(([name, counts]) => {
    const color = parsed.tables?.layer?.layers[name]?.color;
    return {
      name,
      color:
        typeof color === "number" && color >= 0 && color <= 0xffffff
          ? `#${color.toString(16).padStart(6, "0")}`
          : null,
      entityCounts: Object.fromEntries(counts),
      suggestedRole: suggestRole(name),
    };
  });
  const primitives: LayerPreviewPrimitive[] = [];
  let truncated = false;
  for (const { layer, points, closed, circle } of shapes) {
    if (primitives.length >= MAX_LAYER_PREVIEW_PRIMITIVES) {
      truncated = true;
      break;
    }
    if (circle) primitives.push({ kind: "circle", layer, ...circle });
    else if (points.length === 2 && !closed)
      primitives.push({ kind: "segment", layer, a: points[0], b: points[1] });
    else {
      const path =
        closed && points.length > 128 ? [...points, points[0]] : points;
      for (let i = 0; i < path.length - 1; i += 127) {
        if (primitives.length >= MAX_LAYER_PREVIEW_PRIMITIVES) {
          truncated = true;
          break;
        }
        primitives.push({
          kind: "polyline",
          layer,
          points: path.slice(i, i + 128),
          closed: Boolean(closed && path === points),
        });
      }
    }
  }
  return {
    dxfInfo: {
      bbox,
      layers,
      units: plausible ? declared : guessed,
      unitSource: plausible ? "insunits" : "guess",
    },
    layerPreview: { sourceId, bbox, primitives, truncated },
  };
}
