import type {
  DxfInfo,
  FloorplanDocument,
  LayerPreview,
  LayerPreviewPrimitive,
  LayerRole,
  NormalizeSourceRequest,
  NormalizationReport,
  Point,
} from "../../src/contracts/index.js";
import {
  DEFAULT_WALL_THICKNESS_MM,
  MAX_LAYER_PREVIEW_PRIMITIVES,
} from "../../src/contracts/index.js";

const WALL_LAYER = "A-WALL";
const doorLayer = (kind: string) => (kind === "window" ? "A-WINDOW" : "A-DOOR");
const structureLayer = (kind: string) =>
  kind === "column" ? "S-COLS" : "S-BEAM";
const layerMetadata: Record<
  string,
  { color: string; suggestedRole: LayerRole }
> = {
  [WALL_LAYER]: { color: "#64748b", suggestedRole: "wall" },
  "A-DOOR": { color: "#059669", suggestedRole: "door" },
  "A-WINDOW": { color: "#2563eb", suggestedRole: "window" },
  "S-COLS": { color: "#d97706", suggestedRole: "column" },
  "S-BEAM": { color: "#d97706", suggestedRole: "beam" },
};

export function inspectMockDxf(
  document: FloorplanDocument,
  sourceId: string,
): {
  dxfInfo: DxfInfo;
  layerPreview: LayerPreview;
} {
  const primitives: LayerPreviewPrimitive[] = [];
  const counts = new Map<string, Record<string, number>>();
  let bbox: DxfInfo["bbox"] = null;

  function add(primitive: LayerPreviewPrimitive, entityType: string) {
    primitives.push(primitive);
    const layer = counts.get(primitive.layer) ?? {};
    layer[entityType] = (layer[entityType] ?? 0) + 1;
    counts.set(primitive.layer, layer);
  }

  for (const level of document.levels) {
    const nodes = new Map<string, Point>(
      level.nodes.map(({ id, x, y }) => [id, { x, y }]),
    );
    const walls = new Map(level.walls.map((wall) => [wall.id, wall]));
    for (const { x, y } of nodes.values()) {
      bbox = bbox
        ? {
            min: { x: Math.min(bbox.min.x, x), y: Math.min(bbox.min.y, y) },
            max: { x: Math.max(bbox.max.x, x), y: Math.max(bbox.max.y, y) },
          }
        : { min: { x, y }, max: { x, y } };
    }
    for (const wall of level.walls) {
      const a = nodes.get(wall.startNodeId);
      const b = nodes.get(wall.endNodeId);
      if (a && b) add({ kind: "segment", layer: WALL_LAYER, a, b }, "LINE");
    }
    for (const opening of level.openings) {
      const wall = walls.get(opening.wallId);
      if (!wall) continue;
      const a = nodes.get(wall.startNodeId);
      const b = nodes.get(wall.endNodeId);
      if (!a || !b) continue;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length === 0) continue;
      const at = (offset: number) => ({
        x: a.x + ((b.x - a.x) * offset) / length,
        y: a.y + ((b.y - a.y) * offset) / length,
      });
      add(
        {
          kind: "segment",
          layer: doorLayer(opening.kind),
          a: at(opening.offsetMm),
          b: at(opening.offsetMm + opening.widthMm),
        },
        "INSERT",
      );
    }
    for (const structure of level.structural) {
      const layer = structureLayer(structure.kind);
      const geometry = structure.geometry;
      if (geometry.shape === "segment") {
        add({ layer, kind: "segment", a: geometry.a, b: geometry.b }, "LINE");
      } else {
        const { x, y } = geometry.center;
        const halfWidth = geometry.widthMm / 2;
        const halfDepth = geometry.depthMm / 2;
        add(
          {
            layer,
            kind: "polyline",
            closed: true,
            points: [
              { x: x - halfWidth, y: y - halfDepth },
              { x: x + halfWidth, y: y - halfDepth },
              { x: x + halfWidth, y: y + halfDepth },
              { x: x - halfWidth, y: y + halfDepth },
            ],
          },
          "LWPOLYLINE",
        );
      }
    }
  }

  const layers: DxfInfo["layers"] = Object.entries(layerMetadata).flatMap(
    ([name, metadata]) => {
      const entityCounts = counts.get(name);
      return entityCounts ? [{ name, entityCounts, ...metadata }] : [];
    },
  );
  return {
    dxfInfo: { units: "mm", unitSource: "insunits", layers, bbox },
    layerPreview: {
      sourceId,
      bbox,
      primitives: primitives.slice(0, MAX_LAYER_PREVIEW_PRIMITIVES),
      truncated: primitives.length > MAX_LAYER_PREVIEW_PRIMITIVES,
    },
  };
}

export function normalizeMockDxf(
  fixture: FloorplanDocument,
  input: NormalizeSourceRequest,
): {
  document: FloorplanDocument;
  normalizationReport: NormalizationReport;
} {
  const document = structuredClone(fixture);
  const counts = { walls: 0, openings: 0, structuralHints: 0 };
  for (const level of document.levels) {
    level.ceilingHeightMm = null;
    if (input.layerMap[WALL_LAYER] !== "wall") {
      level.nodes = [];
      level.walls = [];
      level.openings = [];
      level.rooms = [];
    }
    if (input.options.wallMode === "centerline") {
      for (const wall of level.walls) {
        wall.thicknessMm =
          input.options.defaultThicknessMm ?? DEFAULT_WALL_THICKNESS_MM;
      }
    }
    level.openings = level.openings.filter(
      ({ kind }) => input.layerMap[doorLayer(kind)] === kind,
    );
    level.rooms = level.rooms.map((room) => ({
      ...room,
      type: null,
      label: "",
    }));
    level.structural = level.structural.filter(
      ({ kind }) => input.layerMap[structureLayer(kind)] === kind,
    );
    counts.walls += level.walls.length;
    counts.openings += level.openings.length;
    counts.structuralHints += level.structural.length;
  }
  return {
    document,
    normalizationReport: { counts, warnings: [], droppedEntities: 0 },
  };
}
