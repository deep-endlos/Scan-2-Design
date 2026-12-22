import { z } from "zod";
import { idSchema } from "./floorplan.js";

const coordinate = z.number().min(-1e6).max(1e6);
const vector = z.tuple([coordinate, coordinate, coordinate]);
// Babylon left-handed world metres, Y up. FOV is vertical in radians.
export const renderSettingsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  versionId: idSchema,
  revision: z.int().nonnegative(),
  camera: z
    .strictObject({
      position: vector,
      target: vector,
      verticalFov: z.number().min(0.1).max(2.8),
    })
    .refine(
      ({ position: p, target: t }) =>
        Math.hypot(p[0] - t[0], p[2] - t[2]) > 1e-5,
      "Choose a perspective view away from the vertical axis",
    ),
  output: z.union([
    z.strictObject({ width: z.literal(512), height: z.literal(288) }),
    z.strictObject({ width: z.literal(1024), height: z.literal(576) }),
  ]),
  preset: z.enum(["clay", "daylight"]),
  exposure: z.number().min(-5).max(5),
  quality: z.enum(["draft", "standard"]),
});
export type RenderSettings = z.infer<typeof renderSettingsSchema>;
export interface RenderRecord {
  id: string;
  settings: RenderSettings;
  status: "queued" | "running" | "done" | "failed";
  createdAt: string;
  seconds?: number;
  peakMiB?: number;
}
