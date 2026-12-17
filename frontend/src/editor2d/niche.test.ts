import { describe, it, expect } from "vitest";
import {
  cadEditableDraftSchema,
  projectCadDraft,
  floorplanDocumentSchema,
  type Level,
} from "@scan-design/shared";
import { validateFloorplan } from "@scan-design/shared/geometry";
import { defaultNiche, nicheTarget } from "../studio/niche";
import { dragged, mergeCad, place } from "../studio/model";
import { roomsWithoutAccess } from "../flow/cad-preview";

const level: Level = {
  id: "level_ground",
  index: 0,
  name: "Ground",
  elevationMm: 0,
  ceilingHeightMm: 2700,
  nodes: [
    { id: "a", x: 0, y: 0 },
    { id: "b", x: 4000, y: 0 },
  ],
  walls: [
    {
      id: "w",
      startNodeId: "a",
      endNodeId: "b",
      thicknessMm: 150,
      loadBearing: null,
      source: { kind: "draw" },
    },
  ],
  rooms: [],
  openings: [],
  structural: [],
};
const p = { x: 1000, y: 82 };
describe("niche placement", () => {
  it("snaps to the visible skin of reversed and diagonal walls", () => {
    const reversed = {
      ...level,
      walls: [{ ...level.walls[0]!, startNodeId: "b", endNodeId: "a" }],
    };
    const a = nicheTarget(level, p, 12, defaultNiche)!;
    const b = nicheTarget(reversed, p, 12, defaultNiche)!;
    expect(a.points[0]).toEqual({ x: 800, y: 75 });
    expect(b.points[3]).toEqual(a.points[0]);
    expect(a.opening.niche?.side).toBe("A");
    expect(b.opening.niche?.side).toBe("B");
    const diagonal = {
      ...level,
      nodes: [level.nodes[0]!, { id: "b", x: 4000, y: 4000 }],
    };
    expect(
      nicheTarget(diagonal, { x: 1050, y: 950 }, 12, defaultNiche)?.opening
        .niche?.side,
    ).toBe("B");
    expect(
      nicheTarget(level, { x: 0, y: 400 }, 12, defaultNiche),
    ).toBeUndefined();
  });
  it("rejects through cuts, overlaps and excessive stack height", () => {
    const [placed] = place(level, "niche", [], p, 10, {});
    expect(nicheTarget(placed, p, 10, defaultNiche)?.valid).toBe(false);
    for (const patch of [
      { depthMm: 150 },
      { archHeightMm: 250 },
      { count: 5 },
    ]) {
      expect(
        nicheTarget(level, p, 10, { ...defaultNiche, ...patch })?.valid,
      ).toBe(false);
    }
    const thin = {
      ...placed,
      walls: [{ ...level.walls[0]!, thicknessMm: 50 }],
    };
    expect(
      validateFloorplan(
        { schemaVersion: 1, units: "mm", levels: [thin] },
        { stage: "review" },
      ).issues.some((i) => i.message.includes("depth")),
    ).toBe(true);
  });
  it("blocks a T-junction only where it reaches the recess", () => {
    const tee: Level = {
      ...level,
      nodes: [
        ...level.nodes,
        { id: "c", x: 1000, y: 0 },
        { id: "d", x: 1000, y: 2000 },
      ],
      walls: [
        ...level.walls,
        { ...level.walls[0]!, id: "t", startNodeId: "c", endNodeId: "d" },
      ],
    };
    expect(nicheTarget(tee, p, 10, defaultNiche)?.error).toContain("junction");
    expect(nicheTarget(tee, { ...p, y: -82 }, 10, defaultNiche)?.valid).toBe(
      true,
    );
    expect(
      nicheTarget(level, { x: 1, y: 73 }, 10, defaultNiche)?.opening.offsetMm,
    ).toBe(75);
  });
  it("preserves the ID, face, depth and elevation in both saved formats", () => {
    const [placed, id] = place(level, "niche", [], p, 10, {
      niche: { ...defaultNiche, count: 2 },
    });
    const moved = dragged(placed, id, { x: 2000, y: -70 });
    const item = moved.openings[0]!;
    expect(item).toMatchObject({
      id,
      offsetMm: 1800,
      niche: { side: "B", depthMm: 51 },
      heightMm: 820,
    });
    const doc = { schemaVersion: 1, units: "mm", levels: [moved] };
    expect(
      floorplanDocumentSchema.parse(JSON.parse(JSON.stringify(doc))),
    ).toEqual(doc);
    const draft = cadEditableDraftSchema.parse({
      schemaVersion: 1,
      units: "mm",
      frame: "absolute_wcs_mm",
      level,
    });
    const saved = mergeCad(draft, level, moved);
    expect(
      projectCadDraft(
        cadEditableDraftSchema.parse(JSON.parse(JSON.stringify(saved))),
      ).levels[0]!.openings,
    ).toEqual([item]);
    expect(
      roomsWithoutAccess({
        ...saved.level,
        rooms: [
          {
            id: "room",
            type: null,
            label: "",
            polygon: [],
            holes: [],
            areaSqMm: 1,
            boundaryWallIds: ["w"],
          },
        ],
      }),
    ).toHaveLength(1);
  });
});
