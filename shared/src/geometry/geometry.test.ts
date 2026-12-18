import { describe, expect, it } from "vitest";
import { floorplanFixtures } from "../../fixtures/index.js";
import type {
  FloorplanDocument,
  Level,
  Point,
  Wall,
} from "../contracts/floorplan.js";
import { assertFloorplanIntegrity } from "../contracts/floorplan.js";
import type {
  BuildWallFootprints,
  DetectRooms,
  SuggestStructural,
  ValidateFloorplan,
} from "../contracts/geometry.js";
import type { StructuralHint } from "../contracts/jobs.js";
import { validationReportSchema } from "../contracts/validation.js";
import {
  buildWallFootprints,
  detectRooms,
  mergeCollinearWalls,
  snapWallEndpoints,
  splitWallJunctions,
  suggestStructural,
  validateFloorplan,
} from "./index.js";
import { signedArea } from "./math.js";

const contracts: [
  BuildWallFootprints,
  DetectRooms,
  SuggestStructural,
  ValidateFloorplan,
] = [buildWallFootprints, detectRooms, suggestStructural, validateFloorplan];
const [footprints, roomsFor, structureFor, validate] = contracts;

function levelFromPairs(
  pairs: readonly [Point, Point][],
  thicknessMm = 150,
): Level {
  const nodes = new Map<string, Level["nodes"][number]>();
  const idFor = ({ x, y }: Point) => {
    const id = "node_" + x + "_" + y;
    nodes.set(id, { id, x, y });
    return id;
  };
  const walls = pairs.map(([a, b], index): Wall => ({
    id: "wall_" + index,
    startNodeId: idFor(a),
    endNodeId: idFor(b),
    thicknessMm,
    loadBearing: null,
    source: { kind: "draw" },
  }));
  return {
    id: "level_ground",
    name: "Ground Floor",
    index: 0,
    elevationMm: 0,
    ceilingHeightMm: 2700,
    nodes: [...nodes.values()],
    walls,
    openings: [],
    rooms: [],
    structural: [],
  };
}
const point = (x: number, y: number): Point => ({ x, y });
it("encloses rooms at wall faces without moving stored nodes or bridging clear gaps", () => {
  const make = (gap: number) => levelFromPairs([
    [point(0, 0), point(2925, 0)],
    [point(0, 0), point(0, 3200)],
    [point(0, 3200), point(4800, 3200)],
    [point(3000, -450), point(3000, 18)],
    [point(3000, 18), point(3000, 3125 - gap)],
  ]);
  const level = make(0);
  const before = structuredClone(level);
  expect(detectRooms(level)).toHaveLength(1);
  expect(level).toEqual(before);
  expect(detectRooms(make(40))).toHaveLength(0);
});
function rectangle(
  x: number,
  y: number,
  width: number,
  height: number,
): [Point, Point][] {
  const corners = [
    point(x, y),
    point(x + width, y),
    point(x + width, y + height),
    point(x, y + height),
  ];
  return corners.map((a, i) => [a, corners[(i + 1) % corners.length]!]);
}
const document = (level: Level): FloorplanDocument => ({
  schemaVersion: 1,
  units: "mm",
  levels: [level],
});
const fixture = (name: keyof typeof floorplanFixtures) =>
  structuredClone(floorplanFixtures[name]);
const codes = (plan: FloorplanDocument, stage: "review" | "final" = "review") =>
  validate(plan, { stage }).issues.map(({ code }) => code);

describe("Column junctions",()=>{
 it("connects perpendicular ends inside a full-height column without changing hosts",()=>{
 const pairs=rectangle(0,0,5000,4000);
 pairs[0]![1]=point(4885,0);
 pairs[1]![0]=point(5000,190);
 const level=levelFromPairs(pairs);
 const column:Level["structural"][number]={id:"column_test",kind:"column",detectedBy:"user",status:"confirmed",confidence:1,geometry:{shape:"rect",center:point(5000,0),widthMm:230,depthMm:380,rotationDeg:0},elevation:{bottomMm:0,topMm:2700}};
 level.structural=[column];
 const original=structuredClone(level);
 expect(roomsFor(level)).toHaveLength(1);
 expect(codes(document(level))).not.toContain("OPEN_ROOM_LOOP");
 expect(level).toEqual(original);
 column.elevation.topMm=900;
 expect(roomsFor(level)).toHaveLength(0);
 column.elevation.topMm=2700;
 column.status="dismissed";
 expect(codes(document(level))).toContain("OPEN_ROOM_LOOP");
 });
 it("joins collinear walls that stop on opposite faces of a column",()=>{
 const pairs=rectangle(0,0,6000,4000);
 const left=pairs.pop()!;
 pairs.push([left[0],point(0,2200)],[point(0,1800),left[1]]);
 const level=levelFromPairs(pairs);
 level.structural=[{id:"column_inline",kind:"column",detectedBy:"user",status:"confirmed",confidence:1,geometry:{shape:"rect",center:point(0,2000),widthMm:230,depthMm:400,rotationDeg:0},elevation:{bottomMm:0,topMm:2700}}];
 const original=structuredClone(level);
 expect(roomsFor(level)).toHaveLength(1);
 const found=codes(document(level));
 expect(found).not.toContain("OPEN_ROOM_LOOP");
 expect(found).not.toContain("DANGLING_WALL");
 expect(level).toEqual(original);
 level.structural[0]!.status="suggested";
 expect(codes(document(level))).toContain("OPEN_ROOM_LOOP");
 });
 it("handles three ends on a CAD polygon and refuses a real gap",()=>{
 const level=levelFromPairs([...rectangle(0,0,6000,4000).slice(1),[point(0,0),point(2885,0)],[point(3115,0),point(6000,0)],[point(3000,190),point(3000,4000)]]);
 const column={id:"column_polygon",kind:"column",detectedBy:"heuristic",status:"confirmed",geometry:{shape:"polygon",outline:rectangle(2885,-190,230,380).map(([p])=>p),holes:[]},vertical:{status:"user_confirmed",datum:"level_floor",confirmationId:"confirm_test",bottomMm:0,topMm:2700,sourceRefs:[]}} as const;
 const options={cadStructures:[{...column, geometry:{...column.geometry,holes:[]},vertical:{...column.vertical,sourceRefs:[]}}]};
 expect(roomsFor(level,options)).toHaveLength(2);
 level.nodes.find(n=>n.y===190)!.y=300;
 expect(roomsFor(level,options)).toHaveLength(1);
 });
});

describe("wall graph", () => {
  const segment = (wallId: string, a: Point, b: Point, thicknessMm = 150) => ({
    a,
    b,
    thicknessMm,
    wallIds: [wallId],
  });
  it("snaps bounded movement, splits near T ends and X crossings, and retains provenance", () => {
    const a = segment("a", point(0, 0), point(2000, 0));
    const b = segment("b", point(1000, 4), point(1000, 1000));
    const c = segment("c", point(1500, -500), point(1500, 500));
    const pieces = splitWallJunctions([a, b, c]);
    expect(
      pieces
        .filter(({ wallIds }) => wallIds.includes("a"))
        .map(({ a, b }) => [a, b]),
    ).toEqual([
      [point(0, 0), point(1000, 0)],
      [point(1000, 0), point(1500, 0)],
      [point(1500, 0), point(2000, 0)],
    ]);
    expect(pieces).toContainEqual(
      segment("b", point(1000, 0), point(1000, 1000)),
    );
    expect(pieces.filter(({ wallIds }) => wallIds.includes("c"))).toHaveLength(
      2,
    );
    expect(mergeCollinearWalls(pieces)).toEqual(pieces);
    expect(splitWallJunctions([a, b], { snapToleranceMm: 1 })).toHaveLength(2);
    const d = segment("d", point(2005, 0), point(3000, 0));
    expect(snapWallEndpoints([a, d])[1]?.a).toEqual(point(2000, 0));
    expect(mergeCollinearWalls(snapWallEndpoints([a, d]))).toEqual([
      {
        a: point(0, 0),
        b: point(3000, 0),
        thicknessMm: 150,
        wallIds: ["a", "d"],
      },
    ]);
  });
  it("keeps different thickness runs and emits one CCW footprint per nondegenerate wall", () => {
    const a = segment("a", point(0, 0), point(1000, 0), 200);
    const b = segment("b", point(1000, 0), point(2000, 0));
    expect(mergeCollinearWalls([a, b])).toEqual([a, b]);
    const level = levelFromPairs(
      [
        [point(1000, 0), point(0, 0)],
        [point(0, 0), point(0, 0)],
      ],
      200,
    );
    expect(footprints(level)).toEqual([
      {
        wallId: "wall_0",
        outer: [
          point(0, -100),
          point(1000, -100),
          point(1000, 100),
          point(0, 100),
        ],
      },
    ]);
  });
});

describe("room detection", () => {
  it.each(["simple-1bhk", "l-shaped-2bhk", "with-columns"] as const)(
    "matches every authored room in %s",
    (name) => {
      const level = fixture(name).levels[0]!;
      const detected = roomsFor(level);
      expect(detected).toHaveLength(level.rooms.length);
      for (const expected of level.rooms) {
        const room = detected.find(({ id }) => id === expected.id)!;
        expect(room).toMatchObject({
          type: expected.type,
          label: expected.label,
          areaSqMm: expected.areaSqMm,
          boundaryWallIds: [...expected.boundaryWallIds].sort(),
        });
        expect(new Set(room.polygon)).toEqual(new Set(expected.polygon));
        expect(signedArea(room.polygon)).toBeGreaterThan(0);
      }
    },
  );
  it("offsets unequal wall thicknesses and adds clockwise holes for disconnected interior walls", () => {
    const level = levelFromPairs(
      [...rectangle(0, 0, 4000, 4000), ...rectangle(1500, 1500, 1000, 1000)],
      200,
    );
    level.walls[0]!.thicknessMm = 400;
    const [inner, outer] = roomsFor(level).sort(
      (a, b) => a.areaSqMm - b.areaSqMm,
    );
    expect(inner?.areaSqMm).toBe(800 * 800);
    expect(outer?.areaSqMm).toBe(3800 * 3700 - 1200 * 1200);
    expect(outer?.holes).toHaveLength(1);
    expect(signedArea(outer?.holes?.[0] ?? [])).toBe(-1200 * 1200);
    expect(outer?.boundaryWallIds).toHaveLength(8);
  });
  it("accounts for an attached dead-end wall and preserves the surrounding room", () => {
    const level = levelFromPairs(
      [...rectangle(0, 0, 4000, 4000), [point(2000, 0), point(2000, 1200)]],
      200,
    );
    const [room] = roomsFor(level);
    expect(room?.areaSqMm).toBe(3800 * 3800 - 200 * 1100);
    expect(codes(document(level))).toEqual(["DANGLING_WALL", "ROOM_TOO_SMALL"]);
  });
  it("uses polygon overlap through wall replacement and a one-to-one match through room splits", () => {
    const level = levelFromPairs(rectangle(0, 0, 4000, 4000));
    const [original] = roomsFor(level);
    level.rooms = [{ ...original!, type: "living", label: "Living" }];
    const edited = levelFromPairs([
      ...rectangle(0, 0, 4200, 4000),
      [point(1700, 0), point(1700, 4000)],
    ]);
    edited.walls.forEach((wall) => {
      wall.id += "_replacement";
    });
    edited.rooms = level.rooms;
    const detected = roomsFor(edited);
    expect(detected).toHaveLength(2);
    expect(detected.filter(({ type }) => type !== null)).toEqual([
      expect.objectContaining({
        id: original?.id,
        type: "living",
        label: "Living",
        areaSqMm: 2350 * 3850,
      }),
    ]);
  });
  it("does not reuse the ID of a previously typed room when its replacement has no overlap", () => {
    const original = levelFromPairs(rectangle(0, 0, 4000, 4000));
    const moved = levelFromPairs(rectangle(5000, 0, 4000, 4000));
    moved.rooms = [
      { ...roomsFor(original)[0]!, type: "living", label: "Original" },
    ];
    expect(roomsFor(moved)[0]).toMatchObject({ type: null, label: "" });
    expect(roomsFor(moved)[0]?.id).not.toBe(moved.rooms[0]?.id);
  });
});

describe("validation", () => {
  it("applies exact fixture stages and points to the center of a gap", () => {
    for (const name of [
      "simple-1bhk",
      "l-shaped-2bhk",
      "with-columns",
    ] as const) {
      expect(codes(fixture(name))).toEqual([]);
      expect(codes(fixture(name), "final")).toEqual(
        name === "with-columns" ? ["STRUCTURAL_UNRESOLVED"] : [],
      );
    }
    const broken = validate(fixture("broken-gaps"), { stage: "final" });
    expect(broken.passed).toBe(false);
    expect(broken.issues.map(({ code }) => code)).toEqual([
      "DANGLING_WALL",
      "DANGLING_WALL",
      "OPEN_ROOM_LOOP",
    ]);
    expect(broken.issues.at(-1)?.point).toEqual(point(2000, 0));
    expect(validationReportSchema.parse(broken)).toEqual(broken);
  });
  it("recalculates rooms and gates types and unresolved suggestions at final only", () => {
    const plan = fixture("with-columns");
    plan.levels[0]!.rooms = [];
    expect(codes(plan)).toEqual([]);
    expect(codes(plan, "final")).toEqual([
      "ROOM_UNTYPED",
      "ROOM_UNTYPED",
      "ROOM_UNTYPED",
      "ROOM_UNTYPED",
      "STRUCTURAL_UNRESOLVED",
    ]);
    const level = plan.levels[0]!;
    level.rooms = roomsFor(level).map((room) => ({ ...room, type: "other" }));
    level.structural[0]!.status = "dismissed";
    expect(validate(plan, { stage: "final" }).passed).toBe(true);
  });
  it("reports degenerate geometry, significant wall overlap, suspicious sizes, and missing ceiling", () => {
    const level = levelFromPairs([
      ...rectangle(0, 0, 1800, 800),
      [point(800, 0), point(1500, 0)],
      [point(0, 0), point(0, 0)],
    ]);
    level.ceilingHeightMm = null;
    level.walls[1]!.thicknessMm = 45;
    level.walls[2]!.thicknessMm = 650;
    expect(codes(document(level))).toEqual(
      expect.arrayContaining([
        "NO_CEILING_HEIGHT",
        "ZERO_LENGTH_WALL",
        "OVERLAPPING_WALLS",
        "WALL_TOO_THIN",
        "WALL_TOO_THICK",
        "ROOM_TOO_SMALL",
        "SCALE_SUSPICIOUS",
      ]),
    );
    expect(
      validateFloorplan(document(level), {
        stage: "review",
        tolerances: { minPlanSpanMm: 100 },
      }).issues.some(({ code }) => code === "SCALE_SUSPICIOUS"),
    ).toBe(false);
  });
  it("checks horizontal and vertical opening limits and rejects overlap", () => {
    const level = levelFromPairs(rectangle(0, 0, 6000, 3500));
    level.walls[0]!.heightMm = 2200;
    const opening = {
      wallId: "wall_0",
      kind: "window" as const,
      heightMm: 1400,
      sillHeightMm: 900,
    };
    level.openings = [
      { ...opening, id: "open_wide", offsetMm: 0, widthMm: 4500 },
      {
        ...opening,
        id: "open_inside",
        offsetMm: 700,
        widthMm: 250,
        sillHeightMm: 800,
      },
      {
        ...opening,
        id: "open_over",
        offsetMm: 5900,
        widthMm: 250,
        sillHeightMm: 800,
      },
    ];
    expect(codes(document(level))).toEqual([
      "OPENING_OUT_OF_WALL",
      "OPENINGS_OVERLAP",
      "OPENING_ABOVE_WALL",
      "OPENING_TOO_LARGE",
    ]);
  });
  it("rejects closed centerlines whose thickness leaves no interior", () => {
    expect(
      codes(document(levelFromPairs(rectangle(0, 0, 100, 100), 150))),
    ).toContain("OPEN_ROOM_LOOP");
  });
  it("locates a missing T junction even when the perimeter already encloses a space", () => {
    const level = levelFromPairs([
      ...rectangle(0, 0, 4000, 4000),
      [point(2000, 0), point(2000, 3600)],
    ]);
    const report = validate(document(level), { stage: "review" });
    expect(
      report.issues.find(({ code }) => code === "OPEN_ROOM_LOOP")?.point,
    ).toEqual(point(2000, 3800));
  });
  it("rejects a long missing side and accepts a free angled wall and a spur", () => {
    const enclosure = rectangle(0, 0, 4000, 4000);
    const freeAndSpur: [Point, Point][] = [
      [point(6000, 0), point(7500, 0)],
      [point(7500, 0), point(7500, 1500)],
      [point(0, 1600), point(-900, 1600)],
    ];
    const finalize = (pairs: [Point, Point][]) => {
      const level = levelFromPairs(pairs);
      level.rooms = roomsFor(level).map((room) => ({
        ...room,
        type: "living",
      }));
      return validate(document(level), { stage: "final" });
    };
    const valid = finalize([...enclosure, ...freeAndSpur]);
    expect(valid.passed).toBe(true);
    expect(
      valid.issues.filter(({ code }) => code === "DANGLING_WALL"),
    ).toHaveLength(3);
    const wing = rectangle(9000, 0, 13000, 3000).slice(0, 3);
    expect(
      finalize([...enclosure, ...freeAndSpur, ...wing]).issues,
    ).toContainEqual(
      expect.objectContaining({
        code: "OPEN_ROOM_LOOP",
        severity: "error",
        point: { x: 9000, y: 1500 },
      }),
    );
  });
  it("validates 100 walls in well under 200 ms", () => {
    const pairs = Array.from({ length: 25 }, (_, index) =>
      rectangle((index % 5) * 5000, Math.floor(index / 5) * 5000, 4000, 4000),
    ).flat();
    const plan = document(levelFromPairs(pairs));
    const start = performance.now();
    expect(validate(plan, { stage: "review" }).passed).toBe(true);
    const elapsed = performance.now() - start;
    console.info("100-wall validation took " + elapsed.toFixed(2) + " ms");
    expect(elapsed).toBeLessThan(100);
  });

  it("blocks a provisional room whose boundary is absent from the editable walls", () => {
    const level = levelFromPairs(rectangle(0, 0, 4000, 4000));
    const otherLevel = levelFromPairs(rectangle(5000, 0, 9000, 4000));
    const visibleRoom = roomsFor(level)[0]!;
    const sourceRoom = {
      ...roomsFor(otherLevel)[0]!,
      id: "room_provisional",
      boundaryWallIds: [],
    };
    level.rooms = [visibleRoom, sourceRoom];

    expect(validate(document(level), { stage: "review" }).passed).toBe(true);
    const provisional = validate(document(level), {
      stage: "review",
      requireRoomAgreement: true,
    });
    expect(provisional.passed).toBe(false);
    expect(provisional.issues).toContainEqual(
      expect.objectContaining({
        code: "OPEN_ROOM_LOOP",
        severity: "error",
        ref: { type: "room", id: sourceRoom.id },
      }),
    );
  });
});

describe("structural suggestions", () => {
  it("suggests square enclosures and thick walls, and only suggests beams from explicit hints", () => {
    const level = levelFromPairs([
      ...rectangle(0, 0, 4000, 4000),
      ...rectangle(1500, 1500, 400, 400),
    ]);
    level.walls[0]!.thicknessMm = 500;
    const derived = structureFor(level, []);
    expect(derived).toHaveLength(2);
    expect(
      derived.every(
        ({ kind, reason, confidence }) =>
          kind === "column" && reason && confidence < 1,
      ),
    ).toBe(true);
    const hint: StructuralHint = {
      kind: "beam",
      ref: "S-BEAM/1",
      confidence: 0.9,
      reason: "Beam on S-BEAM",
      geometry: {
        shape: "segment",
        a: point(0, 500),
        b: point(4000, 500),
        widthMm: 250,
        depthMm: 300,
      },
    };
    const suggestions = structureFor(level, [hint]);
    const beam = suggestions.find(({ kind }) => kind === "beam")!;
    expect(beam).toMatchObject({
      status: "suggested",
      reason: hint.reason,
      elevation: { bottomMm: 2400, topMm: 2700 },
    });
    level.structural = suggestions.map((element) => ({
      ...element,
      status: element.kind === "beam" ? "confirmed" : "dismissed",
    }));
    expect(structureFor(level, [])).toEqual(level.structural);
    expect(structureFor(level, [hint])).toEqual(level.structural);
    assertFloorplanIntegrity(document(level));
  });

  it("runs all public functions on deeply frozen input", () => {
    function freeze(value: unknown) {
      if (value && typeof value === "object") {
        for (const child of Object.values(value)) freeze(child);
        Object.freeze(value);
      }
    }
    const plan = fixture("with-columns");
    const snapshot = structuredClone(plan);
    freeze(plan);
    const level = plan.levels[0]!;
    roomsFor(level);
    structureFor(level, []);
    footprints(level);
    validate(plan, { stage: "final" });
    expect(plan).toEqual(snapshot);
  });
});
