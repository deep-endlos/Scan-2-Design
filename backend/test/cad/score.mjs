import { z } from "zod";
import {
  dxfUnitsSchema,
  layerMapSchema,
  pointSchema,
  roomTypeSchema,
} from "@scan-design/shared";
import {
  prepareRoomOverlap,
  roomOverlap,
} from "../../../shared/dist/src/geometry/room-overlap.js";
import { value } from "./raw-dxf.mjs";

const label = z.string().min(1);
const distanceMm = z.number().positive();
const ring = z.array(pointSchema).min(3);
const segment = { a: pointSchema, b: pointSchema };
const apertureKind = z.enum(["door", "window"]);
export const fixtureSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .optional(),
    evidence: label,
    normalization: z.strictObject({
      units: dxfUnitsSchema,
      mode: z.enum(["centerline", "double_line"]),
      layerOverrides: layerMapSchema.optional(),
    }),
    tolerances: z.strictObject({
      wallEndpointMm: distanceMm,
      thicknessMm: distanceMm,
      apertureEndpointMm: distanceMm,
      structuralCenterMm: distanceMm,
      structuralDimensionMm: distanceMm,
      roomIou: z.number().positive().lte(1),
    }),
    source: z.strictObject({
      geometryHandles: z.array(label),
      annotations: z.array(z.strictObject({ handle: label, text: label })),
      excludedHandles: z.array(label).optional(),
    }),
    walls: z.array(
      z.strictObject({ id: label, ...segment, thicknessMm: distanceMm }),
    ),
    openings: z.array(
      z.strictObject({ ...segment, kind: apertureKind, wallId: label }),
    ),
    structural: z.array(
      z.strictObject({
        kind: z.enum(["column", "beam"]),
        center: pointSchema,
        widthMm: distanceMm,
        depthMm: distanceMm,
      }),
    ),
    rooms: z.array(
      z.strictObject({
        polygon: ring,
        holes: z.array(ring).optional(),
        label: label.optional(),
        type: roomTypeSchema.optional(),
      }),
    ),
  })
  .refine(({ walls, openings }) => {
    const ids = new Set(walls.map(({ id }) => id));
    return (
      ids.size === walls.length &&
      openings.every(({ wallId }) => ids.has(wallId))
    );
  }, "Expected wall IDs must be unique and each opening must reference a wall.");

const length = ({ a, b }) => Math.hypot(a.x - b.x, a.y - b.y);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const endpointError = (p, q) =>
  Math.min(
    Math.max(distance(p.a, q.a), distance(p.b, q.b)),
    Math.max(distance(p.a, q.b), distance(p.b, q.a)),
  );
const midpoint = ({ a, b }) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const root = (ref) => ref.split(/[./\[]/u)[0];
const average = (numbers) =>
  numbers.length
    ? numbers.reduce((sum, n) => sum + n, 0) / numbers.length
    : null;
const max = (numbers) => (numbers.length ? Math.max(...numbers) : null);

/** Maximum cardinality, with deterministic nearest-first candidate order. */
function match(actual, expected, error, tolerance) {
  const edges = actual.map((got) =>
    expected
      .map((want, index) => ({ index, error: error(got, want) }))
      .filter((edge) => edge.error <= tolerance)
      .sort((a, b) => a.error - b.error || a.index - b.index),
  );
  const assigned = new Map();
  function augment(index, visited) {
    for (const { index: target, error } of edges[index]) {
      if (visited.has(target)) continue;
      visited.add(target);
      const previous = assigned.get(target);
      if (!previous || augment(previous.index, visited)) {
        assigned.set(target, { index, error });
        return true;
      }
    }
    return false;
  }
  actual.forEach((_, index) => augment(index, new Set()));
  return [...assigned].map(([target, { index, error }]) => ({
    got: actual[index],
    want: expected[target],
    error,
  }));
}

function metrics(pairs, actual, expected) {
  return {
    matched: pairs.length,
    actual: actual.length,
    expected: expected.length,
    precision: actual.length ? pairs.length / actual.length : null,
    recall: expected.length ? pairs.length / expected.length : null,
  };
}

function junctions(walls) {
  const byPoint = new Map();
  for (const { a, b } of walls) {
    for (const { x, y } of [a, b]) {
      const key = JSON.stringify([x, y]);
      const junction = byPoint.get(key) ?? { x, y, degree: 0 };
      junction.degree++;
      byPoint.set(key, junction);
    }
  }
  return [...byPoint.values()].filter(({ degree }) => degree !== 2);
}

function openingIntervals(level, walls) {
  const byWall = new Map(walls.map((wall) => [wall.id, wall]));
  return level.openings
    .filter(({ kind }) => kind === "door" || kind === "window")
    .map((opening) => {
      const wall = byWall.get(opening.wallId);
      const at = (station) => ({
        x: wall.a.x + ((wall.b.x - wall.a.x) * station) / length(wall),
        y: wall.a.y + ((wall.b.y - wall.a.y) * station) / length(wall),
      });
      return {
        ...opening,
        a: at(opening.offsetMm),
        b: at(opening.offsetMm + opening.widthMm),
      };
    });
}

function sameWallStation(actual, expected, tolerance) {
  const span = length(expected);
  const dx = (expected.b.x - expected.a.x) / span;
  const dy = (expected.b.y - expected.a.y) / span;
  return [actual.a, actual.b].every(({ x, y }) => {
    const across = (x - expected.a.x) * dy - (y - expected.a.y) * dx;
    return Math.abs(across) <= tolerance;
  });
}

function structuralFootprint({ kind, geometry }) {
  return geometry.shape === "rect"
    ? { kind, ...geometry }
    : {
        kind,
        center: midpoint(geometry),
        widthMm: length(geometry),
        depthMm: geometry.widthMm,
      };
}

function dimensionError(a, b) {
  return Math.min(
    Math.max(Math.abs(a.widthMm - b.widthMm), Math.abs(a.depthMm - b.depthMm)),
    Math.max(Math.abs(a.widthMm - b.depthMm), Math.abs(a.depthMm - b.widthMm)),
  );
}

export function scoreFixture(
  expected,
  { observation, parsed, previewShapes, raw },
) {
  const baselineShapes = new Set(parsed.shapes.map(({ ref }) => root(ref)));
  const preview = new Set(previewShapes.map(({ ref }) => root(ref)));
  const sourceGeometry = expected.source.geometryHandles;
  const rawByHandle = new Map(
    raw.entities.map((record) => [value(record, 5), record]),
  );
  const source = {
    checkedGeometry: sourceGeometry.length,
    representedGeometry: sourceGeometry.filter((handle) =>
      baselineShapes.has(handle),
    ).length,
    visibleGeometry: sourceGeometry.filter((handle) => preview.has(handle))
      .length,
    expectedAnnotations: expected.source.annotations.length,
    sourceTextVerified: expected.source.annotations.filter(
      ({ handle, text }) => value(rawByHandle.get(handle), 1) === text,
    ).length,
    // Phase 3A preview cannot carry text or dimensions. This is an adapter-specific observation.
    renderedAnnotations: 0,
  };
  if (!observation) return { source, architecture: null };

  const t = expected.tolerances;
  const { level, walls } = observation;
  const wallPairs = match(
    walls,
    expected.walls,
    endpointError,
    t.wallEndpointMm,
  );
  const wallsById = new Map(walls.map((wall) => [wall.id, wall]));
  const expectedWallsById = new Map(
    expected.walls.map((wall) => [wall.id, wall]),
  );
  const thickness = wallPairs.map(({ got, want }) =>
    Math.abs(got.thicknessMm - want.thicknessMm),
  );
  const actualJunctions = junctions(walls);
  const expectedJunctions = junctions(expected.walls);
  const junctionPairs = match(
    actualJunctions,
    expectedJunctions,
    (a, b) => (a.degree === b.degree ? distance(a, b) : Infinity),
    t.wallEndpointMm,
  );
  const openings = openingIntervals(level, walls);
  const apertures = Object.fromEntries(
    apertureKind.options.map((kind) => {
      const actual = openings.filter((opening) => opening.kind === kind);
      const wanted = expected.openings.filter(
        (opening) => opening.kind === kind,
      );
      const pairs = match(actual, wanted, endpointError, t.apertureEndpointMm);
      const attached = pairs.filter(({ got, want }) =>
        sameWallStation(
          wallsById.get(got.wallId),
          expectedWallsById.get(want.wallId),
          t.wallEndpointMm,
        ),
      );
      return [
        kind,
        {
          ...metrics(pairs, actual, wanted),
          matchedWithReferenceWall: attached.length,
          attachmentAccuracy: pairs.length
            ? attached.length / pairs.length
            : null,
          widthMeanErrorMm: average(
            pairs.map(({ got, want }) => Math.abs(length(got) - length(want))),
          ),
        },
      ];
    }),
  );
  const structures = level.structural.map(structuralFootprint);
  const structurePairs = match(
    structures,
    expected.structural,
    (a, b) =>
      a.kind === b.kind && dimensionError(a, b) <= t.structuralDimensionMm
        ? distance(a.center, b.center)
        : Infinity,
    t.structuralCenterMm,
  );
  const structureMatches = new Set(structurePairs.map(({ got }) => got));
  const duplicates = structures.filter(
    (actual) =>
      !structureMatches.has(actual) &&
      structurePairs.some(
        ({ want }) =>
          actual.kind === want.kind &&
          dimensionError(actual, want) <= t.structuralDimensionMm &&
          distance(actual.center, want.center) <= t.structuralCenterMm,
      ),
  );
  const actualRooms = level.rooms.map((room) => ({
    room,
    geometry: prepareRoomOverlap(room),
  }));
  const expectedRooms = expected.rooms.map((room) => ({
    room,
    geometry: prepareRoomOverlap(room),
  }));
  const roomPairs = match(
    actualRooms,
    expectedRooms,
    (a, b) => {
      const intersection = roomOverlap(a.geometry, b.geometry);
      return (
        1 - intersection / (a.geometry.area + b.geometry.area - intersection)
      );
    },
    1 - t.roomIou,
  );
  const excluded = new Set(expected.source.excludedHandles);
  return {
    source,
    architecture: {
      walls: {
        ...metrics(wallPairs, walls, expected.walls),
        endpointMeanErrorMm: average(wallPairs.map(({ error }) => error)),
        thicknessMeanErrorMm: average(thickness),
        thicknessMaxErrorMm: max(thickness),
        outsideThicknessTolerance: thickness.filter((n) => n > t.thicknessMm)
          .length,
        withExcludedSource: walls.filter(({ source }) =>
          source.ref?.split("+").some((ref) => excluded.has(root(ref))),
        ).length,
      },
      junctions: {
        ...metrics(junctionPairs, actualJunctions, expectedJunctions),
        meanErrorMm: average(junctionPairs.map(({ error }) => error)),
      },
      apertures,
      structures: {
        ...metrics(structurePairs, structures, expected.structural),
        duplicateCount: duplicates.length,
      },
      rooms: {
        ...metrics(roomPairs, actualRooms, expectedRooms),
        meanIou: average(roomPairs.map(({ error }) => 1 - error)),
        expectedLabels: expected.rooms.filter(
          ({ label }) => label !== undefined,
        ).length,
        exactLabels: roomPairs.filter(
          ({ got, want }) =>
            want.room.label !== undefined &&
            got.room.label === want.room.label &&
            (want.room.type === undefined || got.room.type === want.room.type),
        ).length,
      },
    },
  };
}
