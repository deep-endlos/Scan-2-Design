import { createHash } from "node:crypto";
import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { ApiError } from "../api/errors.js";
// A copy of the repository's normative schema; a test keeps the two identical.
import schema from "./roomplan-ingest.schema.json" with { type: "json" };

export type Vec3 = [number, number, number];
export interface ScanEntity {
  appleId: string;
  category: string;
  dimensions: Vec3;
  /** Column-major: transform[i] is column i. */
  transform: number[][];
  confidence: "low" | "medium" | "high" | "unknown";
  parentAppleId: string | null;
  story: number | null;
}
export interface ScanSurface extends ScanEntity {
  polygonCorners: Vec3[] | null;
  curve: {
    centerXZ: [number, number];
    radius: number;
    startAngleRad: number;
    endAngleRad: number;
  } | null;
}
export interface ScanRoom {
  appleId: string;
  story: number | null;
  observedEntityIds: string[];
  mergedEntityIds: string[];
  entityMappings?: { observedAppleId: string; mergedAppleIds: string[] }[];
}
export interface RoomPlanIngest {
  schemaVersion: 1;
  scanId: string;
  projectId: string;
  original: { assetId: string; byteLength: number; sha256: string };
  structure: {
    appleId: string;
    rooms: ScanRoom[];
    sections: { category: string; center: Vec3; story: number | null }[];
    walls: ScanSurface[];
    doors: ScanSurface[];
    windows: ScanSurface[];
    openings: ScanSurface[];
    floors: ScanSurface[];
    objects: ScanEntity[];
  };
}

const MAX_SURFACES = 2000;
const MAX_DEPTH = 24;

const ajv = new Ajv2020({ strict: false, strictNumbers: true });
// ajv-formats is CommonJS; NodeNext types expose its function as `default`.
const addFormats = ((addFormatsModule as unknown as { default?: unknown })
  .default ?? addFormatsModule) as (instance: Ajv2020) => void;
addFormats(ajv);
const matchesSchema = ajv.compile<RoomPlanIngest>(schema);

/** Object keys are ordered; array order is meaningful and preserved. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, child]) => child !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, child]) => JSON.stringify(key) + ":" + canonicalJson(child))
      .join(",")}}`;
  return JSON.stringify(value);
}

export const sha256 = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

function invalid(message: string, issues?: string[]): never {
  throw new ApiError(
    422,
    "INVALID_FLOORPLAN_SCHEMA",
    message,
    issues ? { issues } : undefined,
  );
}

function withinDepth(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== "object") return true;
  if (depth >= MAX_DEPTH) return false;
  return Object.values(value).every((child) => withinDepth(child, depth + 1));
}

export function parseIngest(input: unknown): RoomPlanIngest {
  const version = (input as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (version !== undefined && version !== 1)
    throw new ApiError(
      422,
      "UNSUPPORTED_SCAN_VERSION",
      "Update the scanner or the server: this scan format is not supported.",
    );
  if (!withinDepth(input)) invalid("The scan data is nested too deeply.");
  if (!matchesSchema(input))
    invalid(
      "The scan data does not match the ingest contract.",
      (matchesSchema.errors ?? [])
        .slice(0, 20)
        .map((error: ErrorObject) => `${error.instancePath} ${error.message}`),
    );

  const { structure } = input;
  const entities = [
    ...structure.walls,
    ...structure.doors,
    ...structure.windows,
    ...structure.openings,
    ...structure.floors,
  ];
  if (entities.length > MAX_SURFACES)
    invalid("The scan contains too many surfaces.");

  const ids = new Set<string>();
  for (const { appleId } of [
    structure,
    ...structure.rooms,
    ...entities,
    ...structure.objects,
  ]) {
    if (ids.has(appleId)) invalid(`Duplicate scan identifier ${appleId}.`);
    ids.add(appleId);
  }
  const merged = new Set(
    [...entities, ...structure.objects].map(({ appleId }) => appleId),
  );
  for (const room of structure.rooms) {
    const observed = new Set(room.observedEntityIds);
    const members = new Set(room.mergedEntityIds);
    if (room.mergedEntityIds.some((id) => !merged.has(id)))
      invalid("A room refers to an entity missing from the structure.");
    for (const mapping of room.entityMappings ?? [])
      if (
        !observed.has(mapping.observedAppleId) ||
        mapping.mergedAppleIds.some((id) => !members.has(id))
      )
        invalid("A room entity mapping is inconsistent with its membership.");
  }
  return input;
}
