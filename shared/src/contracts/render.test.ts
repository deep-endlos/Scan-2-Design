import { expect, it } from "vitest";
import { renderSettingsSchema } from "./render.js";

const settings = {
  schemaVersion: 1,
  versionId: "version_1",
  revision: 0,
  camera: { position: [4, 1.5, 3], target: [1, 1, 1], verticalFov: 0.9 },
  output: { width: 1024, height: 576 },
  quality: "standard",
  preset: "daylight",
  exposure: 0,
};
it("accepts a bounded perspective still", () => {
  expect(renderSettingsSchema.parse(settings)).toEqual(settings);
});
it.each([
  { schemaVersion: 2 },
  { revision: -1 },
  { exposure: 9 },
  { preset: "unknown" },
  { output: { width: 16000, height: 9000 } },
  { camera: { ...settings.camera, verticalFov: 60 } },
  { camera: { ...settings.camera, target: [4, 1, 3] } },
  { file: "external.glb" },
])("rejects invalid settings %j", (patch) => {
  expect(
    renderSettingsSchema.safeParse({ ...settings, ...patch }).success,
  ).toBe(false);
});
