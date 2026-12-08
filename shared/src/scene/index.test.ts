import { describe, expect, it } from "vitest";
import { floorplanFixtures } from "../../fixtures/index.js";
import type {
  FloorplanDocument,
  Level,
  Point,
  SceneBox,
  SceneModel,
  ScenePoint,
  SceneSurface,
  Wall,
} from "../contracts/index.js";
import { sceneModelSchema } from "../contracts/scene.js";
import { alignWallEndpoints, buildWallFootprints } from "../geometry/index.js";
import { buildSceneModel } from "./index.js";

function wall(
  id: string,
  startNodeId: string,
  endNodeId: string,
  thicknessMm = 200,
): Wall {
  return {
    id,
    startNodeId,
    endNodeId,
    thicknessMm,
    loadBearing: null,
    source: { kind: "draw" },
  };
}

function plan(edit: Partial<Level>): FloorplanDocument {
  return {
    schemaVersion: 1,
    units: "mm",
    levels: [
      {
        id: "level_test",
        name: "Test level",
        index: 0,
        elevationMm: 0,
        ceilingHeightMm: 2700,
        nodes: [],
        walls: [],
        rooms: [],
        openings: [],
        structural: [],
        ...edit,
      },
    ],
  };
}

function triangles(surface: SceneSurface): ScenePoint[][] {
  const points = surface.outer.concat(...(surface.holes ?? []));
  return Array.from({ length: surface.triangles.length / 3 }, (_, index) =>
    surface.triangles
      .slice(index * 3, index * 3 + 3)
      .map((vertex) => points[vertex]!),
  );
}

function projectionHits(
  model: SceneModel,
  point: Point,
  axis: "y" | "z",
  filter: (mesh: SceneSurface) => boolean,
) {
  // Use query points away from triangle seams so duplicate hits mean duplicate faces.
  return model.meshes
    .filter((mesh) => mesh.geometry === "surface" && filter(mesh))
    .flatMap((mesh) => {
      if (mesh.geometry !== "surface") return [];
      return triangles(mesh).flatMap(([a, b, c]) => {
        const v = axis === "y" ? "z" : "y";
        const cross = (p: ScenePoint, q: ScenePoint) =>
          (q.x - p.x) * (point.y - p[v]) - (q[v] - p[v]) * (point.x - p.x);
        const signs = [cross(a!, b!), cross(b!, c!), cross(c!, a!)];
        const faceArea =
          (b!.x - a!.x) * (c![v] - a![v]) - (b![v] - a![v]) * (c!.x - a!.x);
        return Math.abs(faceArea) > 1e-6 &&
          (signs.every((s) => s >= 0) || signs.every((s) => s <= 0))
          ? [mesh.metadata]
          : [];
      });
    });
}

describe("buildSceneModel", () => {
  it.each(Object.entries(floorplanFixtures))(
    "builds the %s fixture deterministically and preserves its input",
    (_, document) => {
      const before = structuredClone(document);
      const model = buildSceneModel(document);
      expect(sceneModelSchema.parse(model)).toEqual(model);
      expect(model).toEqual(buildSceneModel(document));
      expect(document).toEqual(before);
    },
  );

  it("maps an asymmetric plan into +x/+z without reflection", () => {
    const polygon = [
      { x: 120, y: 250 },
      { x: 3700, y: 250 },
      { x: 3700, y: 800 },
      { x: 1800, y: 800 },
      { x: 1800, y: 2900 },
      { x: 120, y: 2900 },
    ];
    const model = buildSceneModel(
      plan({
        elevationMm: 4200,
        rooms: [
          {
            id: "room_l",
            polygon,
            type: null,
            label: "L",
            areaSqMm: 5497000,
            boundaryWallIds: [],
            holes: [
              [
                { x: 310, y: 510 },
                { x: 460, y: 510 },
                { x: 370, y: 690 },
              ],
            ],
          },
        ],
      }),
    );
    const floor = model.meshes.find((mesh) => mesh.name === "floor:room_l");
    expect(floor).toMatchObject({
      outer: polygon.map(({ x, y }) => ({ x, y: 4200, z: y })),
    });
    const isFloor = (mesh: SceneSurface) => mesh.name === "floor:room_l";
    expect(
      projectionHits(model, { x: 550, y: 2550 }, "y", isFloor),
    ).toHaveLength(1);
    expect(
      projectionHits(model, { x: 3200, y: 2550 }, "y", isFloor),
    ).toHaveLength(0);
    expect(
      projectionHits(model, { x: 370, y: 565 }, "y", isFloor),
    ).toHaveLength(0);
    expect(model.bounds).toEqual({
      min: { x: 120, y: 4200, z: 250 },
      max: { x: 3700, y: 6900, z: 2900 },
    });
  });

  it("triangulates an interior window hole and a floor-level door notch with pickable reveals", () => {
    const model = buildSceneModel(
      plan({
        nodes: [
          { id: "a", x: 0, y: 0 },
          { id: "b", x: 6200, y: 0 },
        ],
        walls: [wall("long", "a", "b")],
        openings: [
          {
            id: "door",
            kind: "door",
            wallId: "long",
            offsetMm: 700,
            widthMm: 900,
            heightMm: 2100,
            sillHeightMm: 0,
          },
          {
            id: "window",
            kind: "window",
            wallId: "long",
            offsetMm: 2700,
            widthMm: 1200,
            heightMm: 900,
            sillHeightMm: 1000,
          },
        ],
      }),
    );
    const sides = model.meshes.filter(
      (mesh) => mesh.name === "wall:long:A" || mesh.name === "wall:long:B",
    );
    expect(sides).toHaveLength(2);
    for (const side of sides)
      expect(side).toMatchObject({
        geometry: "surface",
        holes: [expect.any(Array)],
      });
    const isSide = (mesh: SceneSurface) => sides.includes(mesh);
    for (const point of [
      { x: 901, y: 235 },
      { x: 3300, y: 1270 },
    ]) {
      expect(projectionHits(model, point, "z", isSide)).toHaveLength(0);
    }
    expect(
      projectionHits(model, { x: 2320, y: 1130 }, "z", isSide),
    ).toHaveLength(2);
    for (const id of ["door", "window"]) {
      expect(
        model.meshes.filter(
          ({ name, geometry, material }) =>
            name === `opening:${id}` &&
            geometry === "surface" &&
            material !== "glass",
        ),
      ).toHaveLength(id === "door" ? 3 : 4);
      expect(
        model.meshes.find(({ name }) => name === `opening:${id}`),
      ).toMatchObject({ material: id, metadata: { kind: "opening", id } });
    }
    const leaf = model.meshes.find(
      ({ meshId }) => meshId === 'aperture:["door","leaf-start"]',
    );
    expect(leaf).toMatchObject({
      geometry: "box",
      material: "door",
      metadata: { kind: "opening", id: "door" },
    });
    if (leaf?.geometry === "box") expect(leaf.yawDeg).toBeCloseTo(-75);
    const glass = model.meshes.find(({ material }) => material === "glass");
    expect(glass).toMatchObject({
      geometry: "surface",
      material: "glass",
      metadata: { kind: "opening", id: "window" },
      outer: [
        { x: 2732, y: 1032, z: 0 },
        { x: 3868, y: 1032, z: 0 },
        { x: 3868, y: 1868, z: 0 },
        { x: 2732, y: 1868, z: 0 },
      ],
    });
    expect(sceneModelSchema.safeParse(model).success).toBe(true);
  });

  it("keeps a floor-level door cut beneath an independently elevated continuous beam", () => {
    const document = plan({
      nodes: [
        { id: "a", x: 0, y: 0 },
        { id: "b", x: 5000, y: 0 },
      ],
      walls: [wall("shared", "a", "b")],
      openings: [
        {
          id: "door_bedroom_living",
          kind: "door",
          wallId: "shared",
          offsetMm: 1100,
          widthMm: 900,
          heightMm: 2100,
          sillHeightMm: 0,
        },
      ],
    });
    document.levels[0]!.structural.push({
      id: "beam_over_shared_wall",
      kind: "beam",
      geometry: {
        shape: "segment",
        a: { x: 75, y: 0 },
        b: { x: 4925, y: 0 },
        widthMm: 250,
        depthMm: 300,
      },
      elevation: { bottomMm: 2400, topMm: 2700 },
      status: "confirmed",
      detectedBy: "user",
      confidence: 1,
    });

    const model = buildSceneModel(document);
    const sideFaces = model.meshes.filter(
      (mesh) => mesh.name === "wall:shared:A" || mesh.name === "wall:shared:B",
    );
    expect(sideFaces).toHaveLength(2);
    expect(
      projectionHits(model, { x: 1500, y: 1000 }, "z", (mesh) =>
        sideFaces.includes(mesh as SceneSurface),
      ),
    ).toHaveLength(0);
    expect(
      projectionHits(model, { x: 1500, y: 2200 }, "z", (mesh) =>
        sideFaces.includes(mesh as SceneSurface),
      ),
    ).toHaveLength(2);
    const beam = model.meshes.find(
      ({ name }) => name === "beam:beam_over_shared_wall",
    );
    expect(beam).toMatchObject({
      geometry: "box",
      center: { y: 2550 },
      size: { y: 300 },
      metadata: { kind: "beam", id: "beam_over_shared_wall" },
    });
    if (beam?.geometry === "box") {
      expect(beam.center.y - beam.size.y / 2).toBeGreaterThan(2100);
    }
    expect(
      model.meshes.find(({ name }) => name === "opening:door_bedroom_living"),
    ).toMatchObject({
      metadata: { kind: "opening", id: "door_bedroom_living" },
    });
  });

  it.each([
    ["left", ["leaf-start"], [75]],
    ["right", ["leaf-end"], [105]],
    ["double", ["leaf-start", "leaf-end"], [75, 105]],
    ["sliding", ["leaf-end"], [0]],
  ] as const)(
    "renders a %s door open with the room on the negative side",
    (swing, parts, angles) => {
      const model = buildSceneModel(
        plan({
          nodes: [
            { id: "a", x: 0, y: 0 },
            { id: "b", x: 3500, y: 0 },
          ],
          walls: [wall("wall", "a", "b")],
          rooms: [
            {
              id: "room",
              type: "other",
              label: "",
              areaSqMm: 7_000_000,
              boundaryWallIds: ["wall"],
              polygon: [
                { x: 0, y: -2100 },
                { x: 3500, y: -2100 },
                { x: 3500, y: -100 },
                { x: 0, y: -100 },
              ],
            },
          ],
          openings: [
            {
              id: "door",
              kind: "door",
              wallId: "wall",
              swing,
              offsetMm: 600,
              widthMm: 900,
              sillHeightMm: 0,
              heightMm: 2100,
            },
          ],
        }),
      );
      const leaves = model.meshes.filter(
        (mesh): mesh is SceneBox =>
          mesh.geometry === "box" && mesh.metadata.id === "door",
      );
      expect(leaves.map(({ meshId }) => meshId)).toEqual(
        parts.map((part) => `aperture:${JSON.stringify(["door", part])}`),
      );
      leaves.forEach(({ yawDeg, center, size }, i) => {
        expect(yawDeg).toBeCloseTo(angles[i]!);
        expect(center.y).toBe(1050);
        if (swing === "sliding") {
          expect(center.z).toBe(0);
          expect(size.x).toBeLessThan(450);
        } else {
          expect(center.z).toBeLessThan(-100);
        }
      });
    },
  );

  it.each(["L", "T", "X"])(
    "has a continuous single exterior at the %s joint",
    (junction) => {
      const east = wall("east", "origin", "e");
      const north = wall("north", "origin", "n", 300);
      const west = wall("west", "origin", "w");
      const south = wall("south", "origin", "s", 300);
      const walls =
        junction === "L"
          ? [east, north]
          : junction === "T"
            ? [east, north, west]
            : [east, north, west, south];
      const model = buildSceneModel(
        plan({
          walls,
          nodes: [
            { id: "origin", x: 0, y: 0 },
            { id: "e", x: 2000, y: 0 },
            { id: "w", x: -2000, y: 0 },
            { id: "n", x: 0, y: 2000 },
            { id: "s", x: 0, y: -2000 },
          ],
        }),
      );
      const isTop = ({ metadata }: SceneSurface) =>
        metadata.kind === "wall" && metadata.side === "top";
      for (const point of [
        { x: 19, y: 63 },
        { x: 70, y: 401 },
        { x: 431, y: 47 },
        { x: -31, y: -38 },
      ]) {
        expect(
          projectionHits(model, point, "y", isTop),
          `${point.x}, ${point.y}`,
        ).toHaveLength(1);
      }
      expect(
        projectionHits(model, { x: 421, y: 399 }, "y", isTop),
      ).toHaveLength(0);
      expect(
        projectionHits(model, { x: 19, y: 1614 }, "z", () => true),
      ).toHaveLength(2);
    },
  );

  it.each(["L", "T", "X"])(
    "aligns a near %s joint and retains the wall and opening stations",
    (junction) => {
      const walls = [
        wall("horizontal", junction === "L" ? "origin" : "west", "east"),
        wall("north", "northGap", "northEnd"),
      ];
      if (junction === "X") walls.push(wall("south", "southGap", "southEnd"));
      const document = plan({
        walls,
        nodes: [
          { id: "origin", x: 0, y: 0 },
          { id: "west", x: -2000, y: 0 },
          { id: "east", x: 2000, y: 0 },
          { id: "northGap", x: 0, y: 8 },
          { id: "northEnd", x: 0, y: 2500 },
          { id: "southGap", x: 0, y: -8 },
          { id: "southEnd", x: 0, y: -2500 },
        ],
        openings: [
          {
            id: "opening_north",
            kind: "window",
            wallId: "north",
            offsetMm: 650,
            widthMm: 750,
            heightMm: 900,
            sillHeightMm: 900,
          },
        ],
      });
      const level = document.levels[0]!;
      const aligned = alignWallEndpoints(level);
      expect(aligned.nodes.find(({ id }) => id === "northGap")?.y).toBe(0);
      if (junction === "X")
        expect(aligned.nodes.find(({ id }) => id === "southGap")?.y).toBe(0);
      expect(aligned.walls).toEqual(level.walls);
      expect(aligned.openings).toEqual(level.openings);
      expect(
        buildWallFootprints(level).find(({ wallId }) => wallId === "north")
          ?.outer,
      ).toContainEqual({ x: -100, y: 0 });

      const scene = buildSceneModel(document);
      expect(scene).toEqual(
        buildSceneModel({ ...document, levels: [aligned] }),
      );
      const reveal = scene.meshes.find(
        (mesh): mesh is SceneSurface =>
          mesh.geometry === "surface" &&
          mesh.metadata.kind === "opening" &&
          mesh.metadata.id === "opening_north" &&
          mesh.outer.every(({ z }) => z === 650),
      );
      expect(reveal?.metadata).toMatchObject({
        id: "opening_north",
        kind: "opening",
      });
    },
  );

  it("keeps a clean exterior for diagonal joins and different wall heights", () => {
    const doc = plan({
      nodes: [
        { id: "a", x: 13, y: 17 },
        { id: "b", x: 3409, y: 1921 },
        { id: "c", x: 3118, y: 4627 },
      ],
      walls: [
        wall("a", "a", "b"),
        { ...wall("b", "b", "c", 310), heightMm: 2140 },
      ],
      openings: [
        {
          id: "o",
          kind: "window",
          wallId: "a",
          offsetMm: 451,
          widthMm: 995,
          heightMm: 825,
          sillHeightMm: 900,
        },
      ],
    });
    const model = buildSceneModel(doc);
    expect(sceneModelSchema.safeParse(model).success).toBe(true);
    expect(
      model.meshes.filter(({ name }) => name === "wall:a:A"),
    ).toMatchObject([{ holes: [expect.any(Array)] }]);
    expect(model.meshes.some(({ name }) => name === "wall:b:A")).toBe(true);
  });

  it("filters levels and ceilings and emits rotated structural boxes at level-relative elevations", () => {
    const document = structuredClone(floorplanFixtures["with-columns"]);
    document.levels[0]!.elevationMm = 4200;
    document.levels[0]!.structural.push({
      ...document.levels[0]!.structural[0]!,
      id: "hidden",
      status: "dismissed",
    });
    const model = buildSceneModel(document, { includeCeilings: false });
    expect(
      model.meshes.find(({ name }) => name === "column:column_center"),
    ).toMatchObject({
      geometry: "box",
      center: { y: 5550 },
      size: { y: 2700 },
    });
    expect(
      model.meshes.find(({ name }) => name === "beam:beam_entry"),
    ).toMatchObject({ geometry: "box", size: { x: 4525, y: 300, z: 250 } });
    expect(
      model.meshes.some(
        ({ material, name }) =>
          material === "ceiling" || name.endsWith(":hidden"),
      ),
    ).toBe(false);
    expect(buildSceneModel(document, { levelIds: ["missing"] })).toEqual({
      schemaVersion: 1,
      units: "mm",
      meshes: [],
      levels: [],
      bounds: null,
    });
  });
});
