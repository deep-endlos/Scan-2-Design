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
import { buildSceneModel, finishFor, wallContinuations } from "./index.js";
import { archCurve } from "./walls.js";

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

describe("arch openings", () => {
  const opening = {
    id: "open_arch",
    wallId: "wall_a",
    kind: "arch" as const,
    offsetMm: 500,
    widthMm: 1000,
    heightMm: 2100,
    sillHeightMm: 0,
  };
  it("follows a smooth semicircle from both springing points over the crown", () => {
    const curve = archCurve({
      opening,
      start: 500,
      end: 1500,
      bottom: 0,
      top: 2100,
    })!;
    expect(curve.length).toBeGreaterThanOrEqual(48);
    expect(curve[0]).toEqual([500, 1600]);
    expect(curve.at(-1)).toEqual([1500, 1600]);
    const crown = curve[Math.floor(curve.length / 2)]!;
    expect(crown[0]).toBeCloseTo(1000);
    expect(crown[1]).toBeCloseTo(2100);
    for (const [along, height] of curve)
      expect(Math.hypot(along - 1000, height - 1600)).toBeCloseTo(500);
  });
  it("uses a segmental arc when the opening is lower than half its width", () => {
    const curve = archCurve({
      opening,
      start: 0,
      end: 2000,
      bottom: 0,
      top: 600,
    })!;
    expect(curve[0]).toEqual([0, 0]);
    expect(Math.max(...curve.map(([, height]) => height))).toBeCloseTo(600);
  });
  it("leaves doors and windows rectangular", () => {
    expect(
      archCurve({
        opening: { ...opening, kind: "door" },
        start: 0,
        end: 900,
        bottom: 0,
        top: 2100,
      }),
    ).toBeUndefined();
  });
  it("builds a valid scene with a smooth curved underside", () => {
    const doc = structuredClone(floorplanFixtures["simple-1bhk"]);
    const target = doc.levels[0]!.openings[0]!;
    target.kind = "arch";
    const model = buildSceneModel(doc);
    expect(sceneModelSchema.safeParse(model).success).toBe(true);
    const reveal = model.meshes.filter(
      (mesh): mesh is SceneSurface =>
        mesh.name === "opening:" + target.id && mesh.geometry === "surface",
    );
    // The underside is one strip: many distinct heights, shared vertices.
    const strip = reveal.find(
      (mesh) => new Set(mesh.outer.map(({ y }) => y.toFixed(3))).size > 20,
    );
    expect(strip).toBeDefined();
    expect(strip!.triangles.length / 3).toBe(strip!.outer.length - 2);
    // Every triangle of the strip faces down into the opening.
    const top = Math.max(...strip!.outer.map(({ y }) => y));
    const t = strip!.triangles;
    for (let i = 0; i < t.length; i += 3) {
      const [a, b, c] = [t[i]!, t[i + 1]!, t[i + 2]!].map(
        (k) => strip!.outer[k]!,
      );
      const u = { x: b!.x - a!.x, y: b!.y - a!.y, z: b!.z - a!.z };
      const v = { x: c!.x - a!.x, y: c!.y - a!.y, z: c!.z - a!.z };
      const ny = u.z * v.x - u.x * v.z;
      if (Math.max(a!.y, b!.y, c!.y) > top - 1) expect(ny).toBeLessThan(0);
    }
    // Both faces get two corner fills above the curve.
    const faces = model.meshes.filter(
      (mesh) =>
        mesh.name === "wall:" + target.wallId + ":A" ||
        mesh.name === "wall:" + target.wallId + ":B",
    );
    expect(faces.length).toBeGreaterThanOrEqual(6);
  });
});

describe("buildSceneModel", () => {
  it("keeps an outdoor floor open above", () => {
    const doc = structuredClone(floorplanFixtures["with-columns"]);
    const room = doc.levels[0]!.rooms[0]!;
    room.type = "outdoor";
    const names = buildSceneModel(doc).meshes.map((mesh) => mesh.name);
    expect(names).toContain("floor:" + room.id);
    expect(names).not.toContain("ceiling:" + room.id);
  });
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

  it("keeps painted skirting inside the room and clear of the entrance", () => {
    const doc = structuredClone(floorplanFixtures["simple-1bhk"]);
    doc.levels[0]!.elevationMm = 3100;
    const boards = buildSceneModel(doc).meshes.filter(
      (m): m is SceneBox =>
        m.geometry === "box" &&
        m.metadata.id === "wall_1" &&
        m.material === "skirting",
    );
    expect(boards).toHaveLength(2);
    for (const board of boards) {
      expect(board.metadata).toMatchObject({ kind: "wall", side: "A" });
      expect(board.center).toMatchObject({ y: 3140, z: 81 });
      expect(board.size).toMatchObject({ y: 80, z: 12 });
    }
    expect(
      boards.map(({ center, size }) => [
        center.x - size.x / 2,
        center.x + size.x / 2,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [75, 350],
        [1300, 4525],
      ]),
    );
  });

  it.each(["arch", "opening", "door"] as const)(
    "bridges a floor-level %s without changing rooms or filling raised cuts",
    (kind) => {
      const doc = structuredClone(floorplanFixtures["simple-1bhk"]);
      const level = doc.levels[0]!;
      level.elevationMm = 3100;
      const cut = level.openings.find((item) => item.kind === "door")!;
      cut.kind = kind;
      const before = structuredClone(doc);
      const threshold = () =>
        buildSceneModel(doc).meshes.find(
          (mesh) => mesh.meshId === `aperture:["${cut.id}","threshold"]`,
        );
      const mesh = threshold();
      expect(doc).toEqual(before);
      expect(mesh?.metadata.kind).toBe("floor");
      if (mesh?.geometry !== "surface") throw Error("Missing threshold");
      expect(mesh.outer.every((p) => p.y === 3100)).toBe(true);
      for (const [a, b, c] of triangles(mesh)) {
        const up =
          (b!.z - a!.z) * (c!.x - a!.x) - (b!.x - a!.x) * (c!.z - a!.z);
        expect(up).toBeGreaterThan(0);
      }
      cut.sillHeightMm = 100;
      expect(threshold()).toBeUndefined();
    },
  );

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
            material === id,
        ),
      ).toHaveLength(id === "door" ? 3 : 4);
      expect(
        model.meshes.find(({ name }) => name === `opening:${id}`),
      ).toMatchObject({ material: id, metadata: { kind: "opening", id } });
    }
    const thresholds = model.meshes.filter((mesh) => mesh.material === "floor");
    expect(thresholds).toHaveLength(1);
    expect(thresholds[0]).toMatchObject({
      meshId: 'aperture:["door","threshold"]',
      outer: [
        { x: 700, y: 0, z: -100 },
        { x: 1600, y: 0, z: -100 },
        { x: 1600, y: 0, z: 100 },
        { x: 700, y: 0, z: 100 },
      ],
    });
    const leaf = model.meshes.find(
      ({ meshId }) => meshId === 'aperture:["door","leaf-start"]',
    );
    expect(leaf).toMatchObject({
      geometry: "box",
      material: "door",
      metadata: { kind: "opening", id: "door" },
    });
    if (leaf?.geometry === "box") {
      // Closed: flush in the wall plane, spanning the clear opening.
      expect(leaf.yawDeg).toBeCloseTo(0);
      expect(leaf.size.x).toBeGreaterThan(900 - 2 * 48 - 10);
      expect(leaf.size.x).toBeLessThan(900 - 2 * 48);
    }
    const glass = model.meshes.find(({ material }) => material === "glass");
    expect(glass).toMatchObject({
      geometry: "surface",
      material: "glass",
      metadata: { kind: "opening", id: "window" },
      outer: [
        { x: 2756, y: 1056, z: 0 },
        { x: 3844, y: 1056, z: 0 },
        { x: 3844, y: 1844, z: 0 },
        { x: 2756, y: 1844, z: 0 },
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

  it("fits a window with a mullion, casing, sill board and a half-lowered blind panel", () => {
    const model = buildSceneModel(
      plan({
        nodes: [
          { id: "a", x: 0, y: 0 },
          { id: "b", x: 4000, y: 0 },
        ],
        walls: [wall("wall", "a", "b")],
        openings: [
          {
            id: "win",
            kind: "window",
            wallId: "wall",
            offsetMm: 1000,
            widthMm: 1500,
            heightMm: 1300,
            sillHeightMm: 900,
          },
        ],
      }),
    );
    const boxes = model.meshes.filter(
      (mesh): mesh is SceneBox =>
        mesh.geometry === "box" && mesh.metadata.id === "win",
    );
    const ids = boxes.map(({ meshId }) => JSON.parse(meshId.slice(9))[1] as string);
    for (const part of ["mullion", "casing-start", "casing-end", "casing-head", "casing-sill", "blind-rail", "blind-bar"])
      expect(ids).toContain(part);
    const blind = boxes.find(({ meshId }) => meshId.endsWith('"blind"]'))!;
    expect(blind).toBeDefined();
    // The blind hangs from the head and stops about halfway down the glass.
    const bottom = blind.center.y - blind.size.y / 2;
    expect(bottom).toBeGreaterThan(900 + 1300 / 2 - 100);
    expect(bottom).toBeLessThan(900 + 1300 - 56 - 100);
    expect(blind.size.x).toBeLessThan(1500 - 2 * 56);
    expect(sceneModelSchema.safeParse(model).success).toBe(true);
  });

  it.each([
    ["left", ["leaf-start"]],
    ["right", ["leaf-end"]],
    ["double", ["leaf-start", "leaf-end"]],
    ["sliding", ["leaf-end"]],
  ] as const)(
    "renders a %s door closed between its jambs with a handle on the free edge",
    (swing, parts) => {
      const model = buildSceneModel(
        plan({
          nodes: [
            { id: "a", x: 0, y: 0 },
            { id: "b", x: 3500, y: 0 },
          ],
          walls: [wall("wall", "a", "b")],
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
      const doorBoxes = model.meshes.filter(
        (mesh): mesh is SceneBox =>
          mesh.geometry === "box" && mesh.metadata.id === "door",
      );
      const part = (name: string) =>
        doorBoxes.filter(({ meshId }) => meshId.includes(name));
      expect(part("frame").map(({ meshId }) => meshId)).toEqual(
        ["frame-start", "frame-end", "frame-head"].map(
          (name) => `aperture:${JSON.stringify(["door", name])}`,
        ),
      );
      const leaves = part("leaf");
      expect(leaves.map(({ meshId }) => meshId)).toEqual(
        parts.map((name) => `aperture:${JSON.stringify(["door", name])}`),
      );
      // Every leaf is flat in the wall plane, sits inside the jambs and does
      // not overlap its neighbour.
      for (const { yawDeg, center, size } of leaves) {
        expect(yawDeg).toBeCloseTo(0);
        expect(center.y).toBe(1050);
        expect(center.z).toBeCloseTo(0);
        expect(center.x - size.x / 2).toBeGreaterThan(600 + 48 - 0.001);
        expect(center.x + size.x / 2).toBeLessThan(1500 - 48 + 0.001);
      }
      if (leaves.length === 2) {
        const [first, second] = leaves as [SceneBox, SceneBox];
        expect(first.center.x + first.size.x / 2).toBeLessThanOrEqual(
          second.center.x - second.size.x / 2,
        );
      }
      // Hinged leaves carry a handle near the edge away from the hinge.
      const handles = part("handle");
      expect(handles).toHaveLength(swing === "sliding" ? 0 : leaves.length);
      handles.forEach((handle, i) => {
        const leaf = leaves[i]!;
        const hingeOnStart = leaf.meshId.includes("leaf-start");
        const edge = leaf.center.x + (hingeOnStart ? 1 : -1) * (leaf.size.x / 2);
        expect(Math.abs(handle.center.x - edge)).toBeLessThan(130);
        expect(Math.sign(handle.center.x - leaf.center.x)).toBe(hingeOnStart ? 1 : -1);
        expect(handle.center.z).toBeCloseTo(0);
        expect(handle.center.y).toBeGreaterThan(900);
        expect(handle.size.z).toBeGreaterThan(leaf.size.z);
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
    // This column stands on a wall, so its sides are separate surfaces.
    const column = model.meshes.flatMap((m) =>
      m.name === "column:column_center" && m.geometry === "surface"
        ? m.outer.map((p) => p.y)
        : [],
    );
    expect([Math.min(...column), Math.max(...column)]).toEqual([4200, 6900]);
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

describe("continuous arc walls", () => {
  function curve(direction: number) {
    const nodes = Array.from({ length: 7 }, (_, i) => ({
      id: "node_" + i,
      x: 2000 * Math.cos((i * Math.PI) / 6),
      y: direction * 2000 * Math.sin((i * Math.PI) / 6),
    }));
    const walls = nodes
      .slice(1)
      .map((node, i) => wall("wall_" + i, nodes[i]!.id, node.id));
    return plan({ nodes, walls, elevationMm: 400 });
  }

  it.each([1, -1])(
    "shares vertices across the full sweep in direction %i",
    (direction) => {
      const model = buildSceneModel(curve(direction));
      sceneModelSchema.parse(model);
      expect(model.meshes).toHaveLength(6);
      for (const side of ["A", "B"]) {
        const face = model.meshes.find(
          (mesh) => mesh.name === "wall:wall_0:" + side,
        ) as SceneSurface;
        const radius = 2000 + (side === "A" ? -direction : direction) * 100;
        expect(face.outer.length).toBeGreaterThan(180);
        expect(face.triangles.length).toBe(3 * (face.outer.length - 2));
        for (const { x, y, z } of face.outer) {
          expect(Math.hypot(x, z)).toBeCloseTo(radius, 4);
          expect([400, 3100]).toContain(y);
        }
        for (const [a, b, c] of triangles(face)) {
          const nx =
            (b!.y - a!.y) * (c!.z - a!.z) - (b!.z - a!.z) * (c!.y - a!.y);
          const nz =
            (b!.x - a!.x) * (c!.y - a!.y) - (b!.y - a!.y) * (c!.x - a!.x);
          expect(Math.sign(nx * a!.x + nz * a!.z)).toBe(
            Math.sign(radius - 2000),
          );
        }
      }
    },
  );

  it("joins a straight wall without leaving a vertical cap at the tangent", () => {
    const doc = curve(1);
    const level = doc.levels[0]!;
    level.nodes.push({ id: "tail", x: 2000, y: -3000 });
    level.walls.push(wall("wall_tail", "node_0", "tail"));
    const model = buildSceneModel(doc);
    expect(model.meshes.some((mesh) => mesh.metadata.id === "wall_tail")).toBe(
      true,
    );
    const jointFaces = model.meshes.filter(
      (mesh) =>
        mesh.geometry === "surface" &&
        mesh.outer.every((p) => p.x > 0 && Math.abs(p.z) < 0.001),
    );
    expect(jointFaces).toHaveLength(0);
  });

  it("preserves a door hosted on an intermediate chord", () => {
    const doc = curve(1);
    doc.levels[0]!.openings.push({
      id: "open_arc",
      wallId: "wall_2",
      kind: "door",
      offsetMm: 100,
      widthMm: 800,
      heightMm: 2100,
      sillHeightMm: 0,
    });
    const model = buildSceneModel(doc);
    expect(model.meshes.some((mesh) => mesh.metadata.id === "open_arc")).toBe(
      true,
    );
    expect(model.meshes.some((mesh) => mesh.metadata.id === "wall_2")).toBe(
      true,
    );
  });
});

describe("one-sided wall niches", () => {
  it.each(["A", "B"] as const)(
    "cuts only side %s and retains the back, arch corners and dividing shelf",
    (side) => {
      const model = buildSceneModel(
        plan({
          nodes: [
            { id: "a", x: 1000, y: 500 },
            { id: "b", x: 5000, y: 500 },
          ],
          walls: [wall("w", "a", "b")],
          openings: [
            {
              id: "n",
              kind: "opening",
              wallId: "w",
              offsetMm: 500,
              widthMm: 400,
              heightMm: 820,
              sillHeightMm: 1000,
              niche: {
                side,
                depthMm: 51,
                count: 2,
                spacingMm: 20,
                archHeightMm: 150,
              },
            },
          ],
        }),
      );
      sceneModelSchema.parse(model);
      const face = (x: number, y: number) =>
        projectionHits(
          model,
          { x, y },
          "z",
          (m) => m.metadata.kind === "wall" && m.metadata.side === side,
        );
      expect(face(1675, 1123)).toHaveLength(0);
      expect(face(1675, 1612)).toHaveLength(0);
      expect(face(1675, 1411)).toHaveLength(1);
      expect(face(1510, 1380)).toHaveLength(1);
      const other = projectionHits(
        model,
        { x: 1675, y: 1123 },
        "z",
        (m) => m.metadata.kind === "wall" && m.metadata.side !== side,
      );
      expect(other).toHaveLength(1);
      const back = projectionHits(
        model,
        { x: 1675, y: 1123 },
        "z",
        (m) => m.metadata.id === "n",
      );
      expect(back).toHaveLength(1);
      expect(
        model.meshes.some(
          (m) =>
            m.metadata.id === "n" &&
            m.geometry === "surface" &&
            m.outer.every((p) => p.z === 500 + (side === "A" ? 49 : -49)),
        ),
      ).toBe(true);
    },
  );
});

describe("finishes at wall junctions", () => {
  const build = (nodes: Level["nodes"], walls: Wall[]) =>
    buildSceneModel(
      plan({
        id: "level_a",
        nodes,
        walls,
        openings: [],
        rooms: [],
        structural: [],
      }),
    );
  const upright = (model: SceneModel) =>
    model.meshes.filter(
      (m): m is SceneSurface =>
        m.geometry === "surface" &&
        m.metadata.kind === "wall" &&
        new Set(m.outer.map((p) => p.y)).size > 1,
    );
  const sides = (model: SceneModel) =>
    upright(model).map((m) => m.metadata.kind === "wall" && m.metadata.side);
  const square = (split: boolean) =>
    build(
      [
        { id: "a", x: 0, y: 0 },
        { id: "b", x: 4000, y: 0 },
        { id: "c", x: 4000, y: 3000 },
        { id: "d", x: 0, y: 3000 },
        { id: "a2", x: 0, y: 0 },
      ],
      [
        wall("w1", "a", "b"),
        wall("w2", "b", "c", 120),
        wall("w3", "c", "d"),
        wall("w4", "d", split ? "a2" : "a"),
      ],
    );

  it.each([false, true])(
    "squares every corner, with separate nodes: %s",
    (split) => {
      const model = square(split);
      expect(sides(model).filter((s) => s !== "A" && s !== "B")).toEqual([]);
      expect(upright(model)).toHaveLength(8);
      expect(model.bounds).toMatchObject({
        min: { x: -100, z: -100 },
        max: { x: 4060, z: 3100 },
      });
    },
  );
  it("gives the step between two thicknesses to the face it lies on", () => {
    const model = build(
      [
        { id: "a", x: 0, y: 0 },
        { id: "b", x: 2000, y: 0 },
        { id: "c", x: 4000, y: 0 },
      ],
      [wall("w1", "a", "b", 300), wall("w2", "b", "c", 100)],
    );
    const steps = upright(model).filter((m) =>
      m.outer.every((p) => Math.abs(p.x - 2000) < 1e-3),
    );
    expect(steps.map((m) => m.name).sort()).toEqual(["wall:w1:A", "wall:w1:B"]);
    // Faces keep the plain mesh ID; steps are extra parts.
    expect(steps.every((m) => m.meshId.startsWith("part:"))).toBe(true);
  });
  it("leaves out wall surfaces flush against a column", () => {
    const model = buildSceneModel(
      plan({
        nodes: [
          { id: "a", x: 0, y: 0 },
          { id: "b", x: 2000, y: 0 },
        ],
        walls: [wall("w", "a", "b")],
        structural: [
          {
            id: "c",
            kind: "column",
            geometry: {
              shape: "rect",
              center: { x: 2300, y: 0 },
              widthMm: 600,
              depthMm: 400,
              rotationDeg: 0,
            },
            elevation: { bottomMm: 0, topMm: 2700 },
            status: "confirmed",
            detectedBy: "user",
            confidence: 1,
          },
        ],
      }),
    );
    // Only the free tip is left; both long faces stay.
    expect(sides(model).sort()).toEqual(["A", "B", "end"]);
    expect(upright(model).some((m) => m.outer.every((p) => p.x === 2000))).toBe(
      false,
    );
  });
  it("lets a short stub continue the wall it runs into", () => {
    const model = build(
      [
        { id: "a", x: 0, y: 0 },
        { id: "b", x: 3000, y: 0 },
        { id: "c", x: 3150, y: 0 },
        { id: "d", x: 3150, y: -2000 },
      ],
      [
        wall("long", "a", "b", 100),
        wall("stub", "b", "c", 100),
        wall("side", "c", "d", 100),
      ],
    );
    const next = wallContinuations(model);
    const face = upright(model).find((m) => m.name === "wall:stub:A")!;
    const on = (wallId: string, assetId: string) => ({
      levelId: "level_a",
      wallId,
      side: "A" as const,
      assetId,
      revision: 1,
    });
    // Same plane first, although the side wall touches it as well.
    const others = [on("side", "blue"), on("long", "red")];
    expect(finishFor(face, others, next)?.assetId).toBe("red");
    expect(finishFor(face, [...others, on("stub", "own")], next)?.assetId).toBe(
      "own",
    );
    // Besides the stub, only the bare wall tips continue another face.
    const sided = upright(model).filter(
      (m) =>
        next.has(m.meshId) &&
        m.metadata.kind === "wall" &&
        m.metadata.side !== "end",
    );
    expect(new Set(sided.map((m) => m.metadata.id))).toEqual(new Set(["stub"]));
  });
  const paint = (wallId: string, side: "A" | "B", assetId: string) => ({
    levelId: "level_test",
    wallId,
    side,
    assetId,
    revision: 1,
  });
  // Two rooms share wall "mid". Room "left" sees mid:A, room "right" mid:B.
  const twoRooms = (
    columns: { id: string; x: number; y: number; size?: number }[],
    rotationDeg = 0,
  ) =>
    buildSceneModel(
      plan({
        nodes: [
          { id: "a", x: 0, y: 0 },
          { id: "b", x: 4000, y: 0 },
          { id: "c", x: 8000, y: 0 },
          { id: "d", x: 8000, y: 3000 },
          { id: "e", x: 4000, y: 3000 },
          { id: "f", x: 0, y: 3000 },
        ],
        walls: [
          wall("s1", "a", "b"),
          wall("s2", "b", "c"),
          wall("east", "c", "d"),
          wall("n2", "d", "e"),
          wall("n1", "e", "f"),
          wall("west", "f", "a"),
          wall("mid", "b", "e"),
        ],
        rooms: [
          ["left", 100, 3900],
          ["right", 4100, 7900],
        ].map(([id, x0, x1]) => ({
          id: String(id),
          type: null,
          label: String(id),
          polygon: [
            { x: Number(x0), y: 100 },
            { x: Number(x1), y: 100 },
            { x: Number(x1), y: 2900 },
            { x: Number(x0), y: 2900 },
          ],
          areaSqMm: 1,
          boundaryWallIds: [],
        })),
        structural: columns.map(({ id, x, y, size = 300 }) => ({
          id,
          kind: "column" as const,
          geometry: {
            shape: "rect" as const,
            center: { x, y },
            widthMm: size,
            depthMm: size,
            rotationDeg,
          },
          elevation: { bottomMm: 0, topMm: 2700 },
          status: "confirmed" as const,
          detectedBy: "user" as const,
          confidence: 1,
        })),
      }),
    );
  const pink = [
    paint("s1", "A", "pink"),
    paint("mid", "A", "pink"),
    paint("n1", "A", "pink"),
    paint("west", "A", "pink"),
  ];
  /** Colours of the upright column parts whose outside lies in a room. */
  const columnColours = (
    model: SceneModel,
    finishes: Parameters<typeof finishFor>[1],
    room: "left" | "right",
  ) => {
    const [from, to] = room === "left" ? [100, 3900] : [4100, 7900];
    const next = wallContinuations(model);
    return model.meshes.flatMap((m) => {
      if (m.material !== "column" || m.geometry !== "surface") return [];
      if (new Set(m.outer.map((p) => p.y)).size < 2) return [];
      const mean = (key: "x" | "z") =>
        m.outer.reduce((sum, p) => sum + p[key], 0) / m.outer.length;
      const x = mean("x"),
        z = mean("z");
      return x > from! && x < to! && z > 100 && z < 2900
        ? [finishFor(m, finishes, next)?.assetId]
        : [];
    });
  };

  it.each([0, 1.5])(
    "paints a column in a corner like the walls around it, at %s degrees",
    (rotation) => {
      const model = twoRooms([{ id: "c", x: 0, y: 0 }], rotation);
      expect(sceneModelSchema.safeParse(model).success).toBe(true);
      expect(columnColours(model, pink, "left")).toEqual(["pink", "pink"]);
      expect(columnColours(model, [], "left")).toEqual([undefined, undefined]);
      // Its own finish still wins.
      const own = {
        levelId: "level_test",
        columnId: "c",
        assetId: "red",
        revision: 1,
      };
      expect(columnColours(model, [...pink, own], "left")).toEqual([
        "red",
        "red",
      ]);
    },
  );
  it("shows each room its own colour on a shared column", () => {
    const blue = [
      paint("s2", "A", "blue"),
      paint("mid", "B", "blue"),
      paint("n2", "A", "blue"),
    ];
    for (const y of [0, 1500]) {
      const model = twoRooms([{ id: "c", x: 4000, y }]);
      const left = columnColours(model, [...pink, ...blue], "left");
      const right = columnColours(model, [...pink, ...blue], "right");
      expect(left.length).toBeGreaterThan(1);
      expect(new Set(left)).toEqual(new Set(["pink"]));
      expect(right.length).toBeGreaterThan(1);
      expect(new Set(right)).toEqual(new Set(["blue"]));
      // An unpainted room stays unpainted.
      expect(new Set(columnColours(model, pink, "right"))).toEqual(
        new Set([undefined]),
      );
    }
  });
  it("changes colour once where two colours meet in a corner", () => {
    const model = twoRooms([{ id: "c", x: 0, y: 0 }]);
    const colours = columnColours(
      model,
      [paint("s1", "A", "pink"), paint("west", "A", "blue")],
      "left",
    );
    expect(colours.toSorted()).toEqual(["blue", "pink"]);
  });
  it("reaches a column drawn slightly off the wall, but not a free one", () => {
    const near = twoRooms([{ id: "c", x: 1500, y: 255 }]);
    expect(new Set(columnColours(near, pink, "left"))).toEqual(
      new Set(["pink"]),
    );
    const free = twoRooms([{ id: "c", x: 1500, y: 1500 }]);
    const column = free.meshes.find((m) => m.name === "column:c")!;
    expect(column.geometry).toBe("box");
    expect(finishFor(column, pink, wallContinuations(free))).toBeUndefined();
  });
  it("runs the skirting around a column in a corner", () => {
    const model = twoRooms([{ id: "c", x: 0, y: 0 }]);
    const runs = model.meshes.filter(
      (m): m is SceneBox => m.geometry === "box" && m.metadata.id === "c",
    );
    // 50 mm shows on each side. One run also covers the outer corner.
    expect(runs.map((m) => m.size.x).toSorted()).toEqual([50, 62]);
  });
  it.each([
    [100, 280, true],
    [100, 900, false],
    [250, 600, true],
    [250, 1500, false],
  ])(
    "judges a piece by the walls it joins: %s mm walls, %s mm piece",
    (thickness, length, continues) => {
      const model = build(
        [
          { id: "a", x: 0, y: 0 },
          { id: "b", x: 0, y: 3000 },
          { id: "c", x: length, y: 3000 },
          { id: "d", x: length, y: 0 },
        ],
        [
          wall("one", "a", "b", thickness),
          wall("piece", "b", "c", thickness),
          wall("two", "c", "d", thickness),
        ],
      );
      // Both long walls are painted. A real wall between them stays as it is.
      const face = upright(model).find((m) => m.name === "wall:piece:B")!;
      const finishes = ["one", "two"].map((id) => ({
        ...paint(id, "B", "pink"),
        levelId: "level_a",
      }));
      expect(finishFor(face, finishes, wallContinuations(model))?.assetId).toBe(
        continues ? "pink" : undefined,
      );
    },
  );
  it("continues a finish around a bare wall tip and onto columns", () => {
    const model = build(
      [
        { id: "a", x: 0, y: 0 },
        { id: "b", x: 2000, y: 0 },
      ],
      [wall("w", "a", "b")],
    );
    const tip = upright(model).find(
      (m) => m.metadata.kind === "wall" && m.metadata.side === "end",
    )!;
    const on = (side: "A" | "B", assetId: string) => ({
      levelId: "level_a",
      wallId: "w",
      side,
      assetId,
      revision: 1,
    });
    expect(finishFor(tip, [])).toBeUndefined();
    expect(finishFor(tip, [on("B", "blue")])?.assetId).toBe("blue");
    expect(finishFor(tip, [on("B", "blue"), on("A", "red")])?.assetId).toBe(
      "red",
    );
    const column: SceneBox = {
      geometry: "box",
      meshId: "c",
      name: "c",
      metadata: { kind: "column", id: "c", levelId: "level_a" },
      material: "column",
      center: { x: 0, y: 0, z: 0 },
      size: { x: 1, y: 1, z: 1 },
      yawDeg: 0,
    };
    const finish = {
      levelId: "level_a",
      columnId: "c",
      assetId: "red",
      revision: 1,
    };
    expect(finishFor(column, [on("A", "blue"), finish])).toBe(finish);
  });
});
