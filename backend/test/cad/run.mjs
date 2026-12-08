import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { deepStrictEqual } from "node:assert";
import {
  detectRooms,
  suggestStructural,
  validateFloorplan,
} from "@scan-design/shared/geometry";
import { buildSceneModel } from "@scan-design/shared/scene";
import {
  DEFAULT_MAX_DXF_ENTITIES,
  normalizeSourceRequestSchema,
} from "@scan-design/shared";
import { inspectDrawing, parseDrawing } from "../../dist/dxf/drawing.js";
import { normalizeDrawing } from "../../dist/dxf/normalize.js";
import { runSourceTask } from "../../dist/worker/source/isolation.js";
import { DEFAULT_SOURCE_WORKER_LIMITS } from "../../dist/worker/source/processor.js";
import { histogram, scanDxf, value } from "./raw-dxf.mjs";

const { positionals, values: options } = parseArgs({
  allowPositionals: true,
  options: {
    mode: { type: "string" },
    units: { type: "string" },
    detailed: { type: "boolean" },
    isolated: { type: "boolean" },
    expected: { type: "string" },
  },
});
if (positionals.length !== 1) {
  throw new Error(
    "Usage: node backend/test/cad/run.mjs [--mode centerline|double_line] [--units mm] [--detailed] [--isolated] [--expected file.json] drawing.dxf",
  );
}
const expectedSource = options.expected
  ? (await readFile(options.expected, "utf8")).replace(/^\uFEFF/u, "")
  : undefined;
const expected = expectedSource
  ? (await import("./score.mjs")).fixtureSchema.parse(
      JSON.parse(expectedSource),
    )
  : undefined;
const bytes = await readFile(positionals[0]);
const sha256 = createHash("sha256").update(bytes).digest("hex");
if (expected?.sha256 && expected.sha256 !== sha256)
  throw new Error("The expected fixture SHA-256 does not match the drawing.");

const sourceId = "cad-benchmark";
const limit = DEFAULT_MAX_DXF_ENTITIES;
const timings = {};
function measure(stage, fn) {
  const before = process.memoryUsage();
  const started = performance.now();
  try {
    return fn();
  } finally {
    const after = process.memoryUsage();
    timings[stage] = {
      ms: performance.now() - started,
      rssBytes: after.rss,
      heapDeltaBytes: after.heapUsed - before.heapUsed,
    };
  }
}
const raw = measure("rawInventory", () => scanDxf(bytes));
const parsed = measure("parse", () => parseDrawing(bytes, limit));
const { dxfInfo, layerPreview } = measure("inspect", () =>
  inspectDrawing(bytes, sourceId, limit),
);
const request = normalizeSourceRequestSchema.parse({
  units: options.units ?? expected?.normalization.units ?? dxfInfo.units,
  layerMap: Object.fromEntries(
    dxfInfo.layers.map(({ name, suggestedRole }) => [
      name,
      expected?.normalization.layerOverrides?.[name] ?? suggestedRole,
    ]),
  ),
  options: {
    wallMode: options.mode ?? expected?.normalization.mode ?? "double_line",
  },
});

const candidateRefs = {};
const wallCandidates = [];
const openingDecisions = [];
let runs;
let architecture;
let observation;
let normalizationSnapshot;
function bounds(points) {
  if (!points.length) return null;
  const min = { x: Infinity, y: Infinity };
  const max = { x: -Infinity, y: -Infinity };
  for (const { x, y } of points) {
    min.x = Math.min(x, min.x);
    min.y = Math.min(y, min.y);
    max.x = Math.max(x, max.x);
    max.y = Math.max(y, max.y);
  }
  return { min, max };
}

try {
  const result = measure("normalize", () =>
    normalizeDrawing(bytes, sourceId, request, limit, {
      wallCandidate(candidate) {
        if (options.detailed) wallCandidates.push(candidate);
        const { first, second } = candidate;
        const key = [first.layer, second.layer].sort().join(" + ");
        candidateRefs[key] = (candidateRefs[key] ?? 0) + 1;
      },
      wallRuns(inputs, paired, stitched) {
        runs = { inputs, paired, stitched };
      },
      openingDecision(hint, decision) {
        openingDecisions.push({ hint, ...decision });
      },
    }),
  );
  if (options.isolated) normalizationSnapshot = structuredClone(result);
  const level = result.document.levels[0];
  level.rooms = measure("rooms", () => detectRooms(level));
  level.structural = measure("structure", () =>
    suggestStructural(level, result.structuralHints),
  );
  const unresolved = validateFloorplan(result.document, { stage: "review" });
  // Benchmark the ceiling confirmation step in memory. Leave rooms and suggestions untouched.
  level.ceilingHeightMm = 2700;
  const validation = measure("validation", () =>
    ["review", "final"].map((stage) => {
      const report = validateFloorplan(result.document, { stage });
      return {
        stage,
        passed: report.passed,
        severity: histogram(report.issues, ({ severity }) => severity),
        codes: histogram(report.issues, ({ code }) => code),
        ...(options.detailed && { issues: report.issues }),
      };
    }),
  );
  const scene = measure("scene", () => buildSceneModel(result.document));
  const nodes = new Map(level.nodes.map((node) => [node.id, node]));
  const walls = level.walls.map((wall) => ({
    ...wall,
    a: nodes.get(wall.startNodeId),
    b: nodes.get(wall.endNodeId),
  }));
  const degree = new Map(level.nodes.map(({ id }) => [id, 0]));
  for (const wall of level.walls) {
    for (const id of [wall.startNodeId, wall.endNodeId])
      degree.set(id, degree.get(id) + 1);
  }
  const hintPoints = result.structuralHints.flatMap(({ geometry }) =>
    geometry.shape === "rect" ? [geometry.center] : [geometry.a, geometry.b],
  );
  const structuralGroups = histogram(
    result.structuralHints,
    ({ kind, geometry }) => {
      const number = (n) => Math.round(n * 100) / 100;
      return JSON.stringify(
        geometry.shape === "rect"
          ? [
              kind,
              number(geometry.center.x),
              number(geometry.center.y),
              ...[geometry.widthMm, geometry.depthMm]
                .map(number)
                .sort((a, b) => a - b),
            ]
          : [kind, geometry],
      );
    },
  );
  observation = { walls, level };
  architecture = {
    boundsMm: bounds(level.nodes),
    wallNodes: level.nodes.length,
    nodeDegrees: histogram([...degree.values()]),
    wallInputs: runs.inputs.length,
    pairedRuns:
      request.options.wallMode === "double_line" ? runs.paired.length : null,
    stitchedRuns: runs.stitched.length,
    walls: walls.length,
    wallThicknessMm: histogram(walls, ({ thicknessMm }) =>
      thicknessMm.toFixed(2),
    ),
    wallCandidatesByLayers: candidateRefs,
    openings: histogram(level.openings, ({ kind }) => kind),
    openingDecisions: histogram(
      openingDecisions,
      ({ hint, status }) => `${hint.kind}:${status}`,
    ),
    structuralHints: histogram(result.structuralHints, ({ kind }) => kind),
    structuralHintStationsMm: bounds(hintPoints),
    repeatedStructuralFootprints: Object.values(structuralGroups).reduce(
      (n, count) => n + count - 1,
      0,
    ),
    structuralSuggestions: histogram(level.structural, ({ kind }) => kind),
    rooms: level.rooms.length,
    roomAreasSqMm: level.rooms
      .map(({ areaSqMm }) => Math.round(areaSqMm))
      .sort((a, b) => a - b),
    typedRooms: level.rooms.filter(({ type }) => type !== null).length,
    warningCounts: histogram(
      result.normalizationReport.warnings,
      ({ code }) => code,
    ),
    droppedReported: result.normalizationReport.droppedEntities,
    validationBeforeCeiling: histogram(unresolved.issues, ({ code }) => code),
    validation,
    scene: {
      meshCounts: histogram(scene.meshes, ({ metadata }) => metadata.kind),
      boundsMm: scene.bounds,
    },
    ...(options.detailed && {
      level,
      wallsByRef: walls,
      wallRuns: runs,
      wallCandidates,
      openingTrace: openingDecisions,
      hints: result.structuralHints,
      warnings: result.normalizationReport.warnings,
    }),
  };
} catch (error) {
  if (typeof error?.code !== "string") throw error;
  architecture = { error: { code: error.code, message: error.message } };
}
let isolated;
if (options.isolated) {
  const { timeoutMs, heapMb, maxPdfPages } = DEFAULT_SOURCE_WORKER_LIMITS;
  const base = { sourceKind: "dxf", bytes, maxDxfEntities: limit, maxPdfPages };
  const ids = {
    sourceId,
    projectId: "benchmark-project",
    jobId: "benchmark-job",
    baseVersion: null,
  };
  const limits = { timeoutMs, heapMb };
  const inspectionStart = performance.now();
  const workerInspection = await runSourceTask(
    { ...base, payload: { ...ids, kind: "dxf-inspect" } },
    limits,
  );
  const inspectionMs = performance.now() - inspectionStart;
  deepStrictEqual(workerInspection, {
    kind: "dxf-inspect",
    dxfInfo,
    layerPreview,
  });
  const normalizationStart = performance.now();
  let workerNormalization;
  try {
    workerNormalization = await runSourceTask(
      {
        ...base,
        payload: { ...ids, kind: "dxf-normalize", normalize: request },
      },
      limits,
    );
  } catch (error) {
    deepStrictEqual(
      { code: error.code, message: error.message },
      architecture.error,
    );
  }
  if (workerNormalization)
    deepStrictEqual(workerNormalization, {
      kind: "dxf-normalize",
      normalized: normalizationSnapshot,
    });
  isolated = {
    matched: true,
    inspectionMs,
    normalizationMs: performance.now() - normalizationStart,
    limits,
  };
}

const topLevel = new Map(
  raw.entities.flatMap((record) => {
    const handle = value(record, 5);
    return handle ? [[handle, record]] : [];
  }),
);
const parsedHandles = new Set(
  parsed.parsed.entities.map(({ handle }) => String(handle)),
);
const shapeRoots = new Set(
  parsed.shapes.map(({ ref }) => ref.split(/[./\[]/)[0]),
);
const previewShapes = [];
let previewIndex = 0;
for (const shape of parsed.shapes) {
  if (previewIndex >= layerPreview.primitives.length) break;
  previewShapes.push(shape);
  const points =
    shape.points.length + Number(shape.closed && shape.points.length > 128);
  previewIndex += Math.max(1, Math.ceil((points - 1) / 127));
}
const source = {
  bytes: bytes.length,
  sha256,
  header: Object.fromEntries(
    [
      "$ACADVER",
      "$INSUNITS",
      "$MEASUREMENT",
      "$LUNITS",
      "$DIMLUNIT",
      "$DIMSCALE",
      "$EXTMIN",
      "$EXTMAX",
    ].map((key) => [key, raw.header[key] ?? null]),
  ),
  layerCount: raw.layerCount,
  blockCount: raw.blockDefinitions.length,
  rawEntities: histogram(raw.entities, ({ type }) => type),
  rawBySpace: histogram(
    raw.entities,
    (entity) => `${raw.space(entity)}:${entity.type}`,
  ),
  rawBlockEntities: histogram(
    raw.blocks.filter(({ block }) => block),
    ({ type }) => type,
  ),
  parserEntities: histogram(parsed.parsed.entities, ({ type }) => type),
  parserBlockEntities: histogram(
    Object.values(parsed.parsed.blocks ?? {}).flatMap(
      ({ entities }) => entities ?? [],
    ),
    ({ type }) => type,
  ),
  rawTopLevelHandlesMissingInParser: histogram(
    [...topLevel].filter(([handle]) => !parsedHandles.has(handle)),
    ([, { type }]) => type,
  ),
  modelTopLevelHandlesWithoutShapes: histogram(
    [...topLevel].filter(
      ([handle, record]) =>
        raw.space(record) !== "paper" && !shapeRoots.has(handle),
    ),
    ([, { type }]) => type,
  ),
  expandedShapes: histogram(parsed.shapes, ({ type }) => type),
  expandedShapesByInsertDepth: histogram(
    parsed.shapes,
    ({ inserts }) => inserts.length,
  ),
  parserWarnings: histogram(parsed.warnings, ({ code }) => code),
  parserDroppedReported: parsed.dropped,
  boundsInDrawingUnits: dxfInfo.bbox,
  units: dxfInfo.units,
  unitSource: dxfInfo.unitSource,
  previewCount: layerPreview.primitives.length,
  previewTruncated: layerPreview.truncated,
  previewPrimitiveKinds: histogram(layerPreview.primitives, ({ kind }) => kind),
  shapesStartedInPreview: histogram(previewShapes, ({ type }) => type),
  shapesMissingFromPreview: histogram(
    parsed.shapes.slice(previewShapes.length),
    ({ type }) => type,
  ),
  layersBySuggestedRole: histogram(
    dxfInfo.layers,
    ({ suggestedRole }) => suggestedRole,
  ),
  ...(options.detailed && {
    layers: dxfInfo.layers,
    layoutBlocks: raw.layoutBlocks,
    shapes: parsed.shapes,
    layerPreview,
  }),
};
let score;
if (expected) {
  const { scoreFixture } = await import("./score.mjs");
  score = scoreFixture(expected, { observation, parsed, previewShapes, raw });
}
const referenceSha256 = expectedSource
  ? createHash("sha256").update(JSON.stringify(expected)).digest("hex")
  : undefined;
process.stdout.write(
  JSON.stringify(
    {
      schemaVersion: 1,
      source,
      referenceSha256,
      request: {
        units: request.units,
        ...request.options,
      },
      architecture,
      score,
      timings,
      isolated,
    },
    null,
    2,
  ) + "\n",
);
