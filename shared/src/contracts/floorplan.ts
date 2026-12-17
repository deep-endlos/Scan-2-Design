import { z } from "zod";

export const FLOORPLAN_SCHEMA_VERSION = 1;
export const idSchema = z.string().min(1);
export const mmSchema = z.number();
export const pointSchema = z.strictObject({ x: mmSchema, y: mmSchema });
export const wallNodeSchema = pointSchema.extend({ id: idSchema });

export const wallSchema = z.strictObject({
  id: idSchema,
  startNodeId: idSchema,
  endNodeId: idSchema,
  thicknessMm: mmSchema.positive(),
  heightMm: mmSchema.positive().optional(),
  loadBearing: z.boolean().nullable(),
  source: z.strictObject({
    kind: z.enum(["dxf", "trace", "scan", "draw"]),
    ref: z.string().optional(),
  }),
});

export const openingSchema = z.strictObject({
  id: idSchema,
  wallId: idSchema,
  kind: z.enum(["door", "window", "arch", "opening"]),
  // A niche is a blind opening. Its height includes the complete vertical stack.
  niche: z
    .strictObject({
      side: z.enum(["A", "B"]),
      depthMm: mmSchema.positive(),
      archHeightMm: mmSchema.nonnegative(),
      count: z.int().min(1).max(20),
      spacingMm: mmSchema.nonnegative(),
    })
    .optional(),
  windowStyle: z.enum(["bay", "french", "linear"]).optional(),
  offsetMm: mmSchema,
  widthMm: mmSchema.positive(),
  heightMm: mmSchema.positive(),
  sillHeightMm: mmSchema.nonnegative(),
  swing: z.enum(["left", "right", "double", "sliding"]).optional(),
});

export function nicheError(o: Opening, wall: Wall): string | undefined {
  const n = o.niche;
  if (!n) return;
  if (o.kind !== "opening" || o.swing || o.windowStyle)
    return "A niche cannot be a door or window.";
  if (!Number.isInteger(n.count) || n.count < 1 || n.count > 20)
    return "Choose 1 to 20 niches.";
  if (n.archHeightMm < 0 || n.spacingMm < 0 || n.depthMm <= 0)
    return "Use a positive depth and non-negative arch height and spacing.";
  if (n.depthMm >= wall.thicknessMm)
    return "Niche depth must be less than the wall thickness.";
  const height = (o.heightMm - (n.count - 1) * n.spacingMm) / n.count;
  if (height <= 0 || (n.count > 1 && n.spacingMm <= 0))
    return "Leave a positive gap between niches.";
  if (n.archHeightMm > Math.min(height, o.widthMm / 2))
    return "Arch height cannot exceed the niche height or half its width.";
}

export const roomTypeSchema = z.enum([
  "living",
  "bedroom",
  "master_bedroom",
  "kitchen",
  "dining",
  "bathroom",
  "toilet",
  "balcony",
  "outdoor",
  "utility",
  "study",
  "pooja",
  "store",
  "passage",
  "staircase",
  "reception",
  "cabin",
  "conference",
  "workstation",
  "pantry",
  "other",
]);
const ringSchema = z.array(pointSchema).min(3);

export const roomSchema = z.strictObject({
  id: idSchema,
  type: roomTypeSchema.nullable(),
  label: z.string(),
  polygon: ringSchema,
  holes: z.array(ringSchema).optional(),
  areaSqMm: z.number().nonnegative(),
  boundaryWallIds: z.array(idSchema),
  /** Where the user dropped the room name; ignored once outside the room. */
  labelPoint: pointSchema.optional(),
});

export const structuralGeometrySchema = z.discriminatedUnion("shape", [
  z.strictObject({
    shape: z.literal("rect"),
    center: pointSchema,
    widthMm: mmSchema.positive(),
    depthMm: mmSchema.positive(),
    rotationDeg: z.number(),
  }),
  z.strictObject({
    shape: z.literal("segment"),
    a: pointSchema,
    b: pointSchema,
    widthMm: mmSchema.positive(),
    depthMm: mmSchema.positive(),
  }),
]);

export const structuralElementSchema = z.strictObject({
  id: idSchema,
  kind: z.enum(["column", "beam"]),
  geometry: structuralGeometrySchema,
  elevation: z
    .strictObject({ bottomMm: mmSchema, topMm: mmSchema })
    .refine(({ bottomMm, topMm }) => topMm > bottomMm, {
      path: ["topMm"],
      message: "Structural top must be above its bottom.",
    }),
  status: z.enum(["suggested", "confirmed", "dismissed"]),
  detectedBy: z.enum(["heuristic", "user", "scan"]),
  confidence: z.number().min(0).max(1),
  reason: z.string().optional(),
});

export const underlaySchema = z.strictObject({
  assetKey: z.string().min(1),
  scale: z.number().positive(),
  origin: pointSchema,
  rotationDeg: z.number(),
  opacity: z.number().min(0).max(1),
});

export const fixtureSchema = z.strictObject({
  id: idSchema,
  kind: z.enum([
    "straight",
    "u-stair",
    "l-stair",
    "steps",
    "ramp",
    "void",
    "round",
  ]),
  center: pointSchema,
  widthMm: mmSchema.positive().max(50000),
  depthMm: mmSchema.positive().max(50000),
  rotationDeg: mmSchema,
  heightMm: mmSchema.positive().max(50000),
});
export type PlanFixture = z.infer<typeof fixtureSchema>;
/** Open-air ground (lawn, paving) drawn as a free polygon with no enclosing walls. */
export const outdoorAreaSchema = z.strictObject({
  id: idSchema,
  label: z.string().max(120),
  surface: z.enum(["lawn", "paving"]),
  polygon: z.array(pointSchema).min(3).max(256),
});
export type OutdoorArea = z.infer<typeof outdoorAreaSchema>;
export const levelSchema = z.strictObject({
  fixtures: z.array(fixtureSchema).max(256).optional(),
  outdoorAreas: z.array(outdoorAreaSchema).max(64).optional(),
  id: idSchema,
  name: z.string().min(1),
  index: z.int(),
  elevationMm: mmSchema,
  ceilingHeightMm: mmSchema.positive().nullable(),
  nodes: z.array(wallNodeSchema),
  walls: z.array(wallSchema),
  openings: z.array(openingSchema),
  rooms: z.array(roomSchema),
  structural: z.array(structuralElementSchema),
  underlay: underlaySchema.optional(),
});

export const floorplanDocumentSchema = z.strictObject({
  schemaVersion: z.literal(FLOORPLAN_SCHEMA_VERSION),
  units: z.literal("mm"),
  levels: z.array(levelSchema).min(1),
});

export type Mm = z.infer<typeof mmSchema>;
export type Point = z.infer<typeof pointSchema>;
export type WallNode = z.infer<typeof wallNodeSchema>;
export type Wall = z.infer<typeof wallSchema>;
export type Opening = z.infer<typeof openingSchema>;
export type RoomType = z.infer<typeof roomTypeSchema>;
export type Room = z.infer<typeof roomSchema>;
export type StructuralGeometry = z.infer<typeof structuralGeometrySchema>;
export type StructuralElement = z.infer<typeof structuralElementSchema>;
export type Underlay = z.infer<typeof underlaySchema>;
export type Level = z.infer<typeof levelSchema>;
export type FloorplanDocument = z.infer<typeof floorplanDocumentSchema>;

export type FloorplanIntegrityIssue = {
  code:
    | "DUPLICATE_ID"
    | "MISSING_NODE"
    | "MISSING_WALL"
    | "INVALID_UNITS"
    | "INVALID_NICHE";
  path: (string | number)[];
  message: string;
};

function checkFloorplanIntegrity(
  document: FloorplanDocument,
): FloorplanIntegrityIssue[] {
  const issues: FloorplanIntegrityIssue[] = [];
  const ids = new Set<string>();

  function recordId(id: string, path: (string | number)[]) {
    if (ids.has(id)) {
      issues.push({
        code: "DUPLICATE_ID",
        path,
        message: `Duplicate ID '${id}'.`,
      });
    }
    ids.add(id);
  }

  if (document.units !== "mm") {
    issues.push({
      code: "INVALID_UNITS",
      path: ["units"],
      message: "Units must be mm.",
    });
  }

  document.levels.forEach((level, levelIndex) => {
    const path = ["levels", levelIndex];
    const nodeIds = new Set(level.nodes.map(({ id }) => id));
    const wallIds = new Set(level.walls.map(({ id }) => id));
    recordId(level.id, [...path, "id"]);
    level.fixtures?.forEach(({ id }, index) =>
      recordId(id, [...path, "fixtures", index, "id"]),
    );
    level.outdoorAreas?.forEach(({ id }, index) =>
      recordId(id, [...path, "outdoorAreas", index, "id"]),
    );

    for (const group of [
      "nodes",
      "walls",
      "openings",
      "rooms",
      "structural",
    ] as const) {
      level[group].forEach(({ id }, index) =>
        recordId(id, [...path, group, index, "id"]),
      );
    }

    level.walls.forEach((wall, index) => {
      for (const field of ["startNodeId", "endNodeId"] as const) {
        if (!nodeIds.has(wall[field])) {
          issues.push({
            code: "MISSING_NODE",
            path: [...path, "walls", index, field],
            message: `Node '${wall[field]}' does not exist on this level.`,
          });
        }
      }
    });

    function checkWall(wallId: string, referencePath: (string | number)[]) {
      if (!wallIds.has(wallId)) {
        issues.push({
          code: "MISSING_WALL",
          path: [...path, ...referencePath],
          message: `Wall '${wallId}' does not exist on this level.`,
        });
      }
    }

    const hosts = new Map(level.walls.map((w) => [w.id, w]));
    level.openings.forEach((opening, index) => {
      checkWall(opening.wallId, ["openings", index, "wallId"]);
      const host = hosts.get(opening.wallId);
      const message = host && nicheError(opening, host);
      if (message)
        issues.push({
          code: "INVALID_NICHE",
          path: [...path, "openings", index, "niche"],
          message,
        });
    });
    level.rooms.forEach(({ boundaryWallIds }, roomIndex) => {
      boundaryWallIds.forEach((id, index) =>
        checkWall(id, ["rooms", roomIndex, "boundaryWallIds", index]),
      );
    });
  });

  return issues;
}

export class FloorplanIntegrityError extends Error {
  constructor(readonly issues: readonly FloorplanIntegrityIssue[]) {
    super(issues.map(({ message }) => message).join(" "));
    this.name = "FloorplanIntegrityError";
  }
}

export function assertFloorplanIntegrity(document: FloorplanDocument): void {
  const issues = checkFloorplanIntegrity(document);
  if (issues.length) throw new FloorplanIntegrityError(issues);
}

export type FloorplanParseResult =
  | { success: true; data: FloorplanDocument }
  | {
      success: false;
      error:
        | { code: "INVALID_FLOORPLAN_SCHEMA"; issues: z.ZodError["issues"] }
        | {
            code: "INVALID_FLOORPLAN_INTEGRITY";
            issues: FloorplanIntegrityIssue[];
          };
    };

export function parseFloorplanDocument(input: unknown): FloorplanParseResult {
  const parsed = floorplanDocumentSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: { code: "INVALID_FLOORPLAN_SCHEMA", issues: parsed.error.issues },
    };
  }
  const issues = checkFloorplanIntegrity(parsed.data);
  return issues.length
    ? { success: false, error: { code: "INVALID_FLOORPLAN_INTEGRITY", issues } }
    : { success: true, data: parsed.data };
}
