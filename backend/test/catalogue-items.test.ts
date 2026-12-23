import express from "express";
import request from "supertest";
import { expect, it } from "vitest";
import type { PlacedItem } from "@scan-design/shared";
import { starterPlan } from "@scan-design/shared/geometry";
import {
  catalogueRoutes,
  type CatalogueServices,
} from "../src/api/catalogue.js";
import { ApiError } from "../src/api/errors.js";
import { mirrorModel } from "../src/mirror-model.js";
import type { ScanRepository } from "../src/repositories/scan-repository.js";

const document = starterPlan("one-bedroom");
const level = document.levels[0]!;
const living = level.rooms.find((r) => r.type === "living")!.polygon;
const x0 = Math.min(...living.map((p) => p.x)),
  y0 = Math.min(...living.map((p) => p.y));
const dimensions = {
  widthMm: 600,
  depthMm: 600,
  heightMm: 400,
  estimated: false,
};
const catalogue: Record<string, object> = {
  table: { assetId: "table", revision: 1, dimensions },
  mirror: {
    assetId: "mirror",
    revision: 1,
    dimensions: { ...dimensions, depthMm: 30, heightMm: 800 },
    mount: "wall",
    resize: { widthMm: [300, 2400] },
  },
};

async function post(item: object, structural: object[] = []) {
  let saved: { items: PlacedItem[] } | null = null;
  const db = {
    assets: {
      findOne: async (q: { assetId: string }) => catalogue[q.assetId] ?? null,
      find: () => ({ toArray: async () => [] }),
    },
    designs: {
      findOne: async () => null,
      insertOne: async (next: { items: PlacedItem[] }) => {
        saved = next;
      },
    },
  } as unknown as CatalogueServices["db"];
  const plan = {
    id: "version_a",
    validation: { final: { report: { passed: true } } },
    document,
    cadV3: { draft: { level: { id: level.id, structural } } },
  };
  const repository = {
    getProject: async () => ({ status: "ready_for_design" }),
    getCurrentFloorplan: async () => plan,
    withProjectLock: async (
      _id: string,
      run: (db: unknown, record: unknown) => Promise<unknown>,
    ) => run(null, { project: { currentFloorplanVersionId: plan.id } }),
  } as unknown as ScanRepository;
  const app = express()
    .use(express.json())
    .use(
      catalogueRoutes(
        { db, read: async () => new ReadableStream() },
        repository,
        "",
      ),
    )
    .use(
      (
        error: ApiError,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        void _next;
        res.status(error.status ?? 500).json({ message: error.message });
      },
    );
  const response = await request(app)
    .post("/projects/project_a/design")
    .send({
      versionId: plan.id,
      baseRevision: 0,
      levelId: level.id,
      itemId: "item_a",
      item: { revision: 1, rotationDeg: 0, ...item },
    });
  return {
    status: response.status,
    message: response.body.message as string,
    saved: saved as { items: PlacedItem[] } | null,
  };
}

it("saves furniture that stands inside a room and refuses the rest", async () => {
  const table = { assetId: "table", x: x0 + 300, y: y0 + 300 };
  expect((await post(table)).status).toBe(200);
  const crossing = await post({ ...table, x: table.x - 50 });
  expect(crossing.status).toBe(400);
  expect(crossing.message).toMatch("wall");
  expect(crossing.saved).toBeNull();
  // CAD plans keep their columns in the draft.
  const column = {
    id: "column_a",
    kind: "column",
    status: "confirmed",
    geometry: {
      shape: "rect",
      center: { x: x0 + 600, y: y0 + 600 },
      widthMm: 300,
      depthMm: 300,
      rotationDeg: 0,
    },
    elevation: { bottomMm: 0, topMm: 2700 },
  };
  expect((await post(table, [column])).message).toMatch("column");
});
it("allows heights and sizes only where the catalogue does", async () => {
  const table = { assetId: "table", x: x0 + 300, y: y0 + 300 };
  expect((await post({ ...table, elevationMm: 100 })).status).toBe(400);
  const size = { widthMm: 500, depthMm: 600, heightMm: 400 };
  expect((await post({ ...table, size })).message).toMatch("size");
  const mirror = {
    assetId: "mirror",
    x: x0 + 15,
    y: y0 + 600,
    rotationDeg: 90,
    elevationMm: 1100,
    size: { widthMm: 900, depthMm: 30, heightMm: 800 },
  };
  const ok = await post(mirror);
  expect(ok.status).toBe(200);
  expect(ok.saved!.items[0]).toMatchObject(mirror);
  for (const wrong of [
    { elevationMm: 2500 },
    { x: x0 + 500 },
    { size: { ...mirror.size, widthMm: 100 } },
    { size: { ...mirror.size, heightMm: 900 } },
  ])
    expect((await post({ ...mirror, ...wrong })).status).toBe(400);
});
it("writes a well-formed mirror model", () => {
  const glb = mirrorModel(600, 800, 30);
  expect(glb.toString("latin1", 0, 4)).toBe("glTF");
  expect(glb.readUInt32LE(8)).toBe(glb.length);
  const json = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
  const last = json.bufferViews.at(-1);
  expect(last.byteOffset + last.byteLength).toBeLessThanOrEqual(
    json.buffers[0].byteLength,
  );
});
