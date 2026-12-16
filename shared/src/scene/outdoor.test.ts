import { describe, expect, it } from "vitest";
import { floorplanDocumentSchema } from "../contracts/floorplan.js";
import { buildSceneModel } from "./index.js";

describe("outdoor areas in 3D", () => {
  it("renders a lawn as ground with no walls or ceiling", () => {
    const doc = floorplanDocumentSchema.parse({
      schemaVersion: 1,
      units: "mm",
      levels: [
        {
          id: "level_1",
          name: "Ground",
          index: 0,
          elevationMm: 0,
          ceilingHeightMm: 2700,
          nodes: [],
          walls: [],
          openings: [],
          rooms: [],
          structural: [],
          outdoorAreas: [
            {
              id: "outdoor_1",
              label: "Lawn",
              surface: "lawn",
              polygon: [
                { x: 0, y: 0 },
                { x: 4000, y: 0 },
                { x: 4000, y: 3000 },
                { x: 0, y: 3000 },
              ],
            },
          ],
        },
      ],
    });
    const meshes = buildSceneModel(doc).meshes;
    expect(meshes).toHaveLength(1);
    expect(meshes[0]).toMatchObject({
      name: "outdoor:outdoor_1",
      material: "lawn",
      metadata: { kind: "outdoor", id: "outdoor_1" },
    });
    const surface = meshes[0]!;
    if (surface.geometry !== "surface") throw Error("expected a surface");
    expect(surface.outer.every((p) => p.y === -5)).toBe(true);
  });
});
