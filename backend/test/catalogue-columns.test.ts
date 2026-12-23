import express from "express";
import request from "supertest";
import { expect, it } from "vitest";
import type { SurfaceFinish } from "@scan-design/shared";
import {
  catalogueRoutes,
  type CatalogueServices,
} from "../src/api/catalogue.js";
import type { ScanRepository } from "../src/repositories/scan-repository.js";

const levelId = "level_a";
const asset = { assetId: "solid-red", revision: 1 };

function setup() {
  let saved: { revision: number; finishes: SurfaceFinish[] } | null = null;
  const db = {
    assets: {
      findOne: async (query: { targets: string }) =>
        query.targets === "wall" ? asset : null,
      find: () => ({ toArray: async () => [asset] }),
    },
    designs: {
      findOne: async () => saved,
      insertOne: async (next: NonNullable<typeof saved>) => {
        saved = next;
      },
    },
  } as unknown as CatalogueServices["db"];
  const column = (id: string, kind = "column", status = "confirmed") => ({
    id,
    kind,
    status,
  });
  const plan = {
    id: "version_a",
    validation: { final: { report: { passed: true } } },
    document: {
      levels: [
        {
          id: levelId,
          rooms: [],
          walls: [],
          structural: [],
          fixtures: [
            { id: "round_a", kind: "round" },
            { id: "stairs_a", kind: "straight" },
          ],
        },
      ],
    },
    // CAD plans leave the document's structure empty.
    cadV3: {
      draft: {
        level: {
          id: levelId,
          structural: [
            column("column_a"),
            column("beam_a", "beam"),
            column("column_b", "column", "dismissed"),
          ],
        },
      },
    },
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
        error: { status?: number },
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        void _next;
        res.status(error.status ?? 500).json({});
      },
    );
  return (columnId: string, baseRevision: number, value: unknown = asset) =>
    request(app)
      .post("/projects/project_a/design")
      .send({
        versionId: plan.id,
        baseRevision,
        levelId,
        columnId,
        asset: value,
      });
}

it("saves, replaces and removes finishes on CAD and round columns", async () => {
  const post = setup();
  expect((await post("column_a", 0)).body.finishes).toEqual([
    { levelId, columnId: "column_a", ...asset },
  ]);
  expect((await post("column_a", 1)).body.finishes).toHaveLength(1);
  expect((await post("round_a", 2)).body.finishes).toHaveLength(2);
  expect((await post("column_a", 3, null)).body.finishes).toEqual([
    { levelId, columnId: "round_a", ...asset },
  ]);
});
it.each(["beam_a", "column_b", "stairs_a", "missing"])(
  "rejects %s as a column",
  async (id) => {
    expect((await setup()(id, 0)).status).toBe(400);
  },
);
