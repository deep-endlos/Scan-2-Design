import { z } from "zod";
import { idSchema, type FloorplanDocument } from "./floorplan.js";

export const sceneMaterialRoleSchema = z.enum([
  "wall",
  "skirting",
  "floor",
  "ceiling",
  "column",
  "beam",
  "door",
  "window",
  "glass",
  "opening",
  "lawn",
  "paving",
]);
export const scenePointSchema = z.strictObject({
  x: z.number(),
  y: z.number(),
  z: z.number(),
});
export const wallSideSchema = z.enum(["A", "B", "top", "end"]);
const pickId = { id: idSchema, levelId: idSchema };
export const scenePickSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...pickId, kind: z.literal("wall"), side: wallSideSchema }),
  z.strictObject({
    ...pickId,
    kind: z.enum([
      "floor",
      "ceiling",
      "column",
      "beam",
      "opening",
      "fixture",
      "outdoor",
    ]),
  }),
]);

const meshFields = {
  meshId: z.string().min(1),
  name: z.string().min(1),
  metadata: scenePickSchema,
  material: sceneMaterialRoleSchema,
};
const surfaceSchema = z
  .strictObject({
    ...meshFields,
    geometry: z.literal("surface"),
    outer: z.array(scenePointSchema).min(3),
    holes: z.array(z.array(scenePointSchema).min(3)).optional(),
    // Index into outer followed by each hole, in order.
    triangles: z.array(z.int().nonnegative()).min(3),
  })
  .refine(
    ({ outer, holes, triangles }) => {
      const vertexCount = (holes ?? []).reduce(
        (count, ring) => count + ring.length,
        outer.length,
      );
      return (
        triangles.length % 3 === 0 &&
        triangles.every((index) => index < vertexCount)
      );
    },
    {
      path: ["triangles"],
      message: "Triangles must index the surface rings in groups of three.",
    },
  );
const boxSchema = z.strictObject({
  ...meshFields,
  geometry: z.literal("box"),
  center: scenePointSchema,
  size: z.strictObject({
    x: z.number().positive(),
    y: z.number().positive(),
    z: z.number().positive(),
  }),
  yawDeg: z.number(),
});
export const sceneMeshSchema = z.union([surfaceSchema, boxSchema]);
export const sceneLevelSchema = z.strictObject({
  id: idSchema,
  index: z.int(),
  elevationMm: z.number(),
});
export const sceneModelSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    units: z.literal("mm"),
    levels: z.array(sceneLevelSchema),
    meshes: z.array(sceneMeshSchema),
    bounds: z
      .strictObject({ min: scenePointSchema, max: scenePointSchema })
      .refine(
        ({ min, max }) => min.x <= max.x && min.y <= max.y && min.z <= max.z,
        "Bounds must be ordered.",
      )
      .nullable(),
  })
  .refine(
    ({ meshes }) =>
      new Set(meshes.map(({ meshId }) => meshId)).size === meshes.length,
    { path: ["meshes"], message: "Mesh IDs must be unique." },
  )
  .superRefine(({ levels, meshes }, ctx) => {
    const levelIds = new Set(levels.map(({ id }) => id));
    if (levelIds.size !== levels.length) {
      ctx.addIssue({
        code: "custom",
        path: ["levels"],
        message: "Level IDs must be unique.",
      });
    }
    meshes.forEach(({ metadata }, index) => {
      if (!levelIds.has(metadata.levelId)) {
        ctx.addIssue({
          code: "custom",
          path: ["meshes", index, "metadata", "levelId"],
          message: "Mesh level must exist.",
        });
      }
    });
  });

export interface BuildSceneOptions {
  levelIds?: readonly string[];
  includeCeilings?: boolean;
}

export interface SectionMode {
  hideCeilings: boolean;
  maxLevelIndex?: number;
}

export type ScenePoint = z.infer<typeof scenePointSchema>;
export type SceneMaterialRole = z.infer<typeof sceneMaterialRoleSchema>;
export type WallSide = z.infer<typeof wallSideSchema>;
export type ScenePick = z.infer<typeof scenePickSchema>;
export type SceneSelection =
  | Exclude<ScenePick, { kind: "wall" }>
  | (Omit<Extract<ScenePick, { kind: "wall" }>, "side"> & { side?: WallSide })
  | { kind: "room"; id: string; levelId: string };
export type SceneSurface = z.infer<typeof surfaceSchema>;
export type SceneBox = z.infer<typeof boxSchema>;
export type SceneMesh = z.infer<typeof sceneMeshSchema>;
export type SceneLevel = z.infer<typeof sceneLevelSchema>;
export type SceneModel = z.infer<typeof sceneModelSchema>;
export type BuildSceneModel = (
  document: FloorplanDocument,
  options?: BuildSceneOptions,
) => SceneModel;
