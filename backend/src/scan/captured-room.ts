// Apple's own Codable export of RoomPlan's CapturedRoom / CapturedStructure,
// converted to the adapter input. Units, axes and matrices are unchanged; only
// the Swift encoding differs: flat column-major transforms, enums written as
// `{"case": {...}}`, uppercase UUIDs and omitted or empty optionals.
import { z } from "zod";
import { ApiError } from "../api/errors.js";
import type { ScanEntity, ScanSurface, Vec3 } from "./dto.js";
import { ScanGeometryError, type RoomPlanInput } from "./roomplan.js";

const MAX_ENTITIES = 2000;

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const swiftEnum = z
  .union([z.string(), z.record(z.string(), z.unknown())])
  .transform((value) =>
    typeof value === "string" ? value : (Object.keys(value)[0] ?? "unknown"),
  );
const uuid = z.uuid().transform((value) => value.toLowerCase());
const story = z.int().nullish();

const entity = z.object({
  identifier: uuid,
  category: swiftEnum,
  confidence: swiftEnum.optional(),
  dimensions: vec3,
  transform: z.array(z.number()).length(16),
  parentIdentifier: uuid.nullish(),
  story,
  polygonCorners: z.array(vec3).max(MAX_ENTITIES).nullish(),
  // Swift omits nil optionals, so a straight surface has no `curve` key.
  curve: z.unknown().optional(),
});
const entities = z.array(entity).max(MAX_ENTITIES).default([]);

const capture = z.object({
  identifier: uuid.optional(),
  walls: z.array(entity).min(1).max(MAX_ENTITIES),
  doors: entities,
  windows: entities,
  openings: entities,
  floors: entities,
  objects: entities,
  sections: z
    .array(z.object({ label: swiftEnum, center: vec3, story }))
    .max(MAX_ENTITIES)
    .default([]),
  // Present only on a merged CapturedStructure.
  rooms: z
    .array(z.object({ identifier: uuid.optional(), story }))
    .max(MAX_ENTITIES)
    .default([]),
});

const CONFIDENCE = new Set(["low", "medium", "high"]);

function toEntity(source: z.output<typeof entity>): ScanEntity {
  const m = source.transform;
  return {
    appleId: source.identifier,
    category: source.category,
    dimensions: source.dimensions,
    transform: [0, 4, 8, 12].map((start) => m.slice(start, start + 4)),
    confidence: (CONFIDENCE.has(source.confidence ?? "")
      ? source.confidence
      : "unknown") as ScanEntity["confidence"],
    parentAppleId: source.parentIdentifier ?? null,
    story: source.story ?? null,
  };
}

const toSurface = (source: z.output<typeof entity>): ScanSurface => ({
  ...toEntity(source),
  polygonCorners: source.polygonCorners?.length
    ? (source.polygonCorners as Vec3[])
    : null,
  curve: null,
});

export function parseCapturedRoom(
  input: unknown,
  scanId: string,
): RoomPlanInput {
  const parsed = capture.safeParse(input);
  if (!parsed.success)
    throw new ApiError(
      422,
      "INVALID_FLOORPLAN_SCHEMA",
      "This file is not a RoomPlan room or structure export.",
      {
        issues: parsed.error.issues
          .slice(0, 20)
          .map((issue) => `/${issue.path.join("/")} ${issue.message}`),
      },
    );
  const data = parsed.data;
  const surfaces = [
    ...data.walls,
    ...data.doors,
    ...data.windows,
    ...data.openings,
    ...data.floors,
  ];
  const all = [...surfaces, ...data.objects];
  if (
    surfaces.length > MAX_ENTITIES ||
    new Set(all.map((item) => item.identifier)).size !== all.length
  )
    throw new ApiError(
      422,
      "INVALID_FLOORPLAN_SCHEMA",
      "The scan has too many surfaces or repeated identifiers.",
    );
  // The curve encoding of this export is not yet known from a real capture.
  const curved = data.walls.find((wall) => wall.curve != null);
  if (curved)
    throw new ScanGeometryError([
      {
        message: "Curved walls cannot be imported from a scan file yet.",
        appleId: curved.identifier,
      },
    ]);
  return {
    scanId,
    structure: {
      appleId: data.identifier ?? "",
      rooms: data.rooms.map((room) => ({
        appleId: room.identifier ?? "",
        story: room.story ?? null,
        observedEntityIds: [],
        mergedEntityIds: [],
      })),
      sections: data.sections.map((section) => ({
        category: section.label,
        center: section.center,
        story: section.story ?? null,
      })),
      walls: data.walls.map(toSurface),
      doors: data.doors.map(toSurface),
      windows: data.windows.map(toSurface),
      openings: data.openings.map(toSurface),
      floors: data.floors.map(toSurface),
      objects: data.objects.map(toEntity),
    },
  };
}
