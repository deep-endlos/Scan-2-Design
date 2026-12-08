import { createHash } from "node:crypto";
import {
  DEFAULT_WALL_THICKNESS_MM,
  dxfNormalizationSchema,
  parseFloorplanDocument,
  type DxfNormalization,
  type NormalizeSourceRequest,
  type NormalizationWarning,
  type Point,
  type StructuralHint,
  type Wall,
  type WallNode,
} from "@scan-design/shared";
import { SourceProcessingError } from "../worker/source/error.js";
import { MM_PER_UNIT, parseDrawing, type Shape } from "./drawing.js";
import {
  attachOpenings,
  bridgeDoorGaps,
  type OpeningDecision,
  type OpeningHint,
} from "./openings.js";
import { axis, distance, scale } from "./vectors.js";
import {
  orderSegment,
  pairWallFaces,
  wallTopology,
  type Segment,
  type WallFaceCandidate,
  type WallRun,
} from "./walls.js";

const MIN_LENGTH = 1e-5;

/** Optional in-process benchmark observations. Worker and API payloads are unchanged. */
export interface NormalizationAudit {
  wallCandidate?: (candidate: WallFaceCandidate) => void;
  wallRuns?: (
    inputs: Segment[],
    paired: WallRun[],
    stitched: WallRun[],
  ) => void;
  openingDecision?: (hint: OpeningHint, decision: OpeningDecision) => void;
}

function stableId(kind: string, seed: string) {
  return `${kind}_${createHash("sha256").update(seed).digest("hex").slice(0, 24)}`;
}

function boxCandidate(
  shape: Shape,
  kind: StructuralHint["kind"],
): StructuralHint["geometry"] | undefined {
  if (shape.circle) {
    const { center, radius } = shape.circle;
    return {
      shape: "rect",
      center,
      widthMm: radius * 2,
      depthMm: radius * 2,
      rotationDeg: 0,
    };
  }
  if (shape.type === "LINE" && kind === "beam") {
    const [a, b] = shape.points;
    return distance(a, b) > MIN_LENGTH
      ? { shape: "segment", a, b, widthMm: 200, depthMm: 300 }
      : undefined;
  }
  if (!shape.closed) return;
  let longest = 0;
  let frame: ReturnType<typeof axis> | undefined;
  for (const [i, a] of shape.points.entries()) {
    const b = shape.points[i + 1] ?? shape.points[0];
    const length = distance(a, b);
    if (length > longest) {
      longest = length;
      frame = axis(a, b);
    }
  }
  if (!frame) return;
  let left = Infinity;
  let right = -Infinity;
  let bottom = Infinity;
  let top = -Infinity;
  for (const point of shape.points) {
    const x = frame.along(point);
    const y = frame.across(point);
    left = Math.min(left, x);
    right = Math.max(right, x);
    bottom = Math.min(bottom, y);
    top = Math.max(top, y);
  }
  if (right - left <= MIN_LENGTH || top - bottom <= MIN_LENGTH) return;
  return {
    shape: "rect",
    center: frame.at((left + right) / 2, (bottom + top) / 2),
    widthMm: right - left,
    depthMm: top - bottom,
    rotationDeg:
      (Math.atan2(frame.direction.y, frame.direction.x) * 180) / Math.PI,
  };
}

export function normalizeDrawing(
  bytes: Uint8Array,
  sourceId: string,
  request: NormalizeSourceRequest,
  maxEntities: number,
  audit?: NormalizationAudit,
): DxfNormalization {
  const { shapes, dropped, warnings, layerCounts } = parseDrawing(
    bytes,
    maxEntities,
  );
  const role = (layer: string) =>
    Object.hasOwn(request.layerMap, layer)
      ? request.layerMap[layer]
      : undefined;
  if (
    [...layerCounts.keys()].some((layer) => !role(layer)) ||
    !Object.values(request.layerMap).includes("wall")
  )
    throw new SourceProcessingError(
      "INVALID_REQUEST",
      "Map every inspected layer and select a wall layer.",
    );

  let droppedEntities = dropped;
  const segments: Segment[] = [];
  const seenSegments = new Set<string>();
  const structuralHints: StructuralHint[] = [];
  const openingGroups = new Map<string, OpeningHint>();
  const arcHints: OpeningHint[] = [];
  const mm = (point: Point) => scale(point, MM_PER_UNIT[request.units]);
  const warn = (
    code: NormalizationWarning["code"],
    message: string,
    shape: { layer: string; ref: string },
  ) => warnings.push({ code, message, layer: shape.layer, ref: shape.ref });
  for (const raw of shapes) {
    const [first, second, ...rest] = raw.points;
    const shape: Shape = {
      ...raw,
      points: [mm(first), mm(second), ...rest.map(mm)],
      arcCenter: raw.arcCenter && mm(raw.arcCenter),
      circle: raw.circle && {
        center: mm(raw.circle.center),
        radius: raw.circle.radius * MM_PER_UNIT[request.units],
      },
    };
    const block = raw.inserts.find(
      ({ layer }) => role(layer) === "door" || role(layer) === "window",
    );
    const layer = block?.layer ?? shape.layer;
    const kind = role(layer);
    if (kind === "door" || kind === "window") {
      const hint = {
        kind,
        layer,
        ref: block?.ref ?? shape.ref,
        points: shape.points,
        arcCenter: shape.arcCenter,
      };
      if (block) {
        const existing = openingGroups.get(block.ref);
        if (!existing)
          openingGroups.set(block.ref, { ...hint, points: [...shape.points] });
        else {
          for (const point of shape.points) existing.points.push(point);
          existing.arcCenter ??= shape.arcCenter;
        }
      }
      if (kind === "door" && shape.arcCenter) arcHints.push(hint);
      else if (!block)
        warn(
          "OPENING_UNATTACHED",
          "Opening requires an insert or a door swing arc.",
          shape,
        );
      if (shape.curved)
        warn("CURVE_FLATTENED", "Opening curve sampled for attachment.", shape);
      continue;
    }
    if (kind === "column" || kind === "beam") {
      const geometry = boxCandidate(shape, kind);
      if (geometry)
        structuralHints.push({
          kind,
          geometry,
          confidence: 0.8,
          reason: `${shape.type} on layer ${shape.layer}`,
          ref: shape.ref,
        });
      else {
        droppedEntities++;
        warn(
          "INVALID_STRUCTURAL_HINT",
          "Structural entity has no usable footprint.",
          shape,
        );
      }
      continue;
    }
    if (kind !== "wall") continue;
    if (shape.type === "HATCH" || shape.type === "SOLID") {
      droppedEntities++;
      warn(
        "UNSUPPORTED_ENTITY",
        "Wall layers require wall lines or polylines.",
        shape,
      );
      continue;
    }
    if (shape.curved)
      warn("CURVE_FLATTENED", "Wall curve flattened to line segments.", shape);
    let accepted = false;
    for (const [i, a] of shape.points.entries()) {
      const b =
        shape.points[i + 1] ?? (shape.closed ? shape.points[0] : undefined);
      if (!b) break;
      if (distance(a, b) < MIN_LENGTH) {
        warn(
          "DEGENERATE_SEGMENT",
          "Zero-length wall segment was dropped.",
          shape,
        );
        continue;
      }
      const segment = orderSegment({
        a,
        b,
        layer: shape.layer,
        ref: shape.ref,
      });
      const key = JSON.stringify([segment.a, segment.b]);
      if (seenSegments.has(key)) {
        warn("DUPLICATE_WALL", "Duplicate wall segment was dropped.", shape);
        continue;
      }
      seenSegments.add(key);
      segments.push(segment);
      accepted = true;
    }
    if (!accepted) droppedEntities++;
  }

  const doubleLine = request.options.wallMode === "double_line";
  const thicknessMm =
    request.options.defaultThicknessMm ?? DEFAULT_WALL_THICKNESS_MM;
  const centerlines = doubleLine
    ? pairWallFaces(
        segments,
        (segment) =>
          warn(
            "UNPAIRED_WALL_SEGMENT",
            "Wall face was partly or wholly unpaired.",
            segment,
          ),
        audit?.wallCandidate,
      )
    : segments.map((segment) => ({ ...segment, thicknessMm }));
  const bridged = doubleLine
    ? bridgeDoorGaps(centerlines, arcHints)
    : centerlines;
  audit?.wallRuns?.(segments, centerlines, bridged);
  const runs = wallTopology(
    bridged,
    doubleLine,
    (segment) =>
      warn("DUPLICATE_WALL", "Snapped duplicate wall was dropped.", segment),
    (segment) =>
      warn("DEGENERATE_SEGMENT", "Snapping collapsed a wall segment.", segment),
  );
  const nodeByPoint = new Map<string, WallNode>();
  function node(point: Point) {
    const key = JSON.stringify([point.x, point.y]);
    let existing = nodeByPoint.get(key);
    if (!existing) {
      existing = { id: stableId("node", `${sourceId}:${key}`), ...point };
      nodeByPoint.set(key, existing);
    }
    return existing;
  }
  const walls: Wall[] = [];
  const attachmentWalls = runs.map((run) => {
    const a = node(run.a);
    const b = node(run.b);
    const id = stableId("wall", `${a.id}:${b.id}`);
    walls.push({
      id,
      startNodeId: a.id,
      endNodeId: b.id,
      thicknessMm: run.thicknessMm,
      loadBearing: null,
      source: { kind: "dxf", ref: run.ref },
    });
    return { ...run, id };
  });

  const bridgedInserts = new Set<string>();
  for (const hint of arcHints) {
    if (hint.gap && openingGroups.has(hint.ref)) bridgedInserts.add(hint.ref);
  }
  const openingHints = [
    ...arcHints.filter((hint) => hint.gap || !openingGroups.has(hint.ref)),
    ...[...openingGroups.values()].filter(
      (hint) => !bridgedInserts.has(hint.ref),
    ),
  ];
  const openings = attachOpenings(
    attachmentWalls,
    openingHints,
    (hint) =>
      warn(
        "OPENING_UNATTACHED",
        "Opening could not fit on a nearby wall.",
        hint,
      ),
    (seed) => stableId("open", `${sourceId}:${seed}`),
    audit?.openingDecision,
  );
  if (!walls.length)
    throw new SourceProcessingError(
      "DXF_PARSE_FAILED",
      "No walls could be extracted. Check the layer map and wall mode.",
    );

  const floorplan = parseFloorplanDocument({
    schemaVersion: 1,
    units: "mm",
    levels: [
      {
        id: stableId("level", sourceId),
        name: "Ground Floor",
        index: 0,
        elevationMm: 0,
        ceilingHeightMm: null,
        nodes: [...nodeByPoint.values()],
        walls,
        openings,
        rooms: [],
        structural: [],
      },
    ],
  });
  if (!floorplan.success)
    throw new SourceProcessingError(
      floorplan.error.code,
      "The normalized drawing failed the floorplan contract.",
    );
  return dxfNormalizationSchema.parse({
    document: floorplan.data,
    structuralHints,
    normalizationReport: {
      counts: {
        walls: walls.length,
        openings: openings.length,
        structuralHints: structuralHints.length,
      },
      warnings,
      droppedEntities,
    },
  });
}
