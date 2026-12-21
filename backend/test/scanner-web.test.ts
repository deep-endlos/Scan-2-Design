import { expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import request from "supertest";
import type { Request } from "express";
import type { Connection } from "mongoose";
import {
  API_BASE_PATH,
  projectDetailsSchema,
  type FloorplanDocument,
} from "@scan-design/shared";
import type { Database, DataSession } from "../src/repositories/database.js";
import { ScanRepository } from "../src/repositories/scan-repository.js";
import { createApp } from "../src/api/app.js";
import { createNestlikeAuthenticator } from "../src/api/nestlike-auth.js";
import { createScannerPairingIssuer } from "../src/api/scanner-pairing.js";
import type { UploadStorage } from "../src/storage/upload.js";

// Exercise the actual repository and HTTP routes without requiring the
// optional local MongoDB, Redis and RustFS integration stack.
function memoryDatabase(): Database {
  type Row = { fields: Record<string, unknown>; value: unknown };
  const tables = new Map<string, Row[]>();
  const rows = (collection: string) => {
    if (!tables.has(collection)) tables.set(collection, []);
    return tables.get(collection)!;
  };
  const matches = (row: Row, filter: object) =>
    Object.entries(filter).every(([key, value]) =>
      value && typeof value === "object" && "$exists" in value
        ? (row.fields[key] !== undefined) === value.$exists
        : row.fields[key] === value,
    );
  const db: Database = {
    async get(collection, filter) {
      return structuredClone(
        rows(collection).find((row) => matches(row, filter))?.value ?? null,
      ) as never;
    },
    async list(collection, filter, options) {
      return rows(collection)
        .filter((row) => matches(row, filter))
        .slice(
          options?.offset ?? 0,
          (options?.offset ?? 0) + (options?.limit ?? 1000),
        )
        .map((row) => structuredClone(row.value)) as never;
    },
    async count(collection, filter) {
      return rows(collection).filter((row) => matches(row, filter)).length;
    },
    async put(collection, id, fields, value) {
      const table = rows(collection);
      const current = table.findIndex((row) => row.fields._id === id);
      const ownerAccountId =
        collection === "projects" && "ownerAccountId" in value
          ? value.ownerAccountId
          : undefined;
      const row = {
        fields: { ...fields, _id: id, ownerAccountId },
        value: structuredClone(value),
      };
      if (current < 0) table.push(row);
      else table[current] = row;
    },
    async removeSource() {
      throw Error("Unexpected source removal");
    },
    async expiredUploads() {
      return [];
    },
    transaction<T>(
      _projectId: string,
      work: (session: DataSession) => Promise<T>,
    ) {
      return work(db);
    },
  };
  return db;
}

const origin = "http://localhost:5173";
const projects = API_BASE_PATH + "/projects";

it("generates random, expiring pairing invitations without persisting the raw code", async () => {
  const replaceOne = vi.fn(
    async (
      ...args: [filter: unknown, invitation: unknown, options: unknown]
    ) => {
      void args;
    },
  );
  const connection = {
    db: { collection: () => ({ createIndex: async () => {}, replaceOne }) },
  } as unknown as Connection;
  const authorize = vi.fn(async () => "account-id");
  const issue = await createScannerPairingIssuer(
    connection,
    "https://scanner.example.invalid",
    authorize,
  );
  const result = await issue({} as Request, "project-id", "qr");
  expect(result.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(result.handoffUrl).toBe(
    "https://scanner.example.invalid/pair#code=" + result.code,
  );
  expect(Date.parse(result.expiresAt) - Date.now()).toBeGreaterThan(295_000);
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(replaceOne.mock.calls[0]?.[1]).toMatchObject({
    accountId: "account-id",
    projectId: "project-id",
    channel: "qr",
    codeHash: createHash("sha256").update(result.code).digest("hex"),
    redeemedAt: null,
  });
  expect(JSON.stringify(replaceOne.mock.calls)).not.toContain(result.code);
});

it("reuses the NestLIKE customer session and limits all project routes by owner", async () => {
  const events = { publish: async () => {}, subscribe: () => () => {} };
  const repository = new ScanRepository(memoryDatabase(), events);
  const legacy = await repository.createProject({
    name: "Unassigned",
    propertyType: "villa",
  });
  const fetchSession = vi.fn<typeof fetch>(async (_url, options) => {
    const cookie = new Headers(options?.headers).get("Cookie");
    if (cookie === "accessToken=expired")
      return Response.json({ code: "TOKEN_EXPIRED" }, { status: 401 });
    if (cookie === "accessToken=unverified")
      return Response.json({ user: { _id: "unverified", s2dVerified: false } });
    if (cookie === "accessToken=alice" || cookie === "accessToken=bob")
      return Response.json({
        user: { _id: cookie.split("=")[1], s2dVerified: true },
      });
    return Response.json({ code: "INVALID_TOKEN" }, { status: 401 });
  });
  const code = "a".repeat(43);
  const scannerPairing = vi.fn(async () => ({
    code,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    handoffUrl: "https://scanner.example.invalid/pair#code=" + code,
  }));
  const deps = {
    repository,
    events,
    storage: {} as UploadStorage,
    dispatch: async () => {},
    deriveFloorplan: (document: FloorplanDocument) => document,
    origins: [origin],
    maxUploadBytes: 50000,
    objectPrefix: "test",
    presignTtl: 120,
    uploadRateLimit: 30,
    log: () => {},
  };
  const app = createApp({
    ...deps,
    scannerDashboardOrigin: "https://scanner.example.invalid",
    authenticateAccount: createNestlikeAuthenticator(
      "https://auth.example.invalid",
      fetchSession,
    ),
    scannerPairing,
  });
  const alice = "accessToken=alice; refreshToken=never-forward";
  const bob = "accessToken=bob";
  const tunnel = "https://scanner.example.invalid";
  for (const path of [projects, "/api/user/login", "/api/auth/refresh"]) {
    await request(app).options(path).set("Origin", tunnel).expect(204);
    await request(app)
      .options(path)
      .set("Origin", tunnel + ".other")
      .expect(403);
  }
  await request(app)
    .options("/api/user/send-otp")
    .set("Origin", tunnel)
    .expect(403);
  await request(app).get(projects).set("Origin", tunnel).expect(401);
  await request(app).get(projects).expect(401);
  await request(app)
    .get(projects)
    .set("Cookie", "accessToken=unverified")
    .expect(403);
  const expired = await request(app)
    .get(projects)
    .set("Cookie", "accessToken=expired")
    .expect(401);
  expect(expired.body.error.details.authCode).toBe("TOKEN_EXPIRED");
  await request(app)
    .post(projects)
    .set("Cookie", alice)
    .send({ name: "CSRF", propertyType: "villa" })
    .expect(403);
  const created = await request(app)
    .post(projects)
    .set("Origin", origin)
    .set("Cookie", alice)
    .send({ name: "Alice house", propertyType: "villa" })
    .expect(201);
  const project = projectDetailsSchema.parse(created.body);
  const path = projects + "/" + project.id;
  const list = await request(app)
    .get(projects)
    .set("Cookie", alice)
    .expect(200);
  expect(list.body.total).toBe(1);
  expect(list.body.items[0].id).toBe(project.id);
  expect(
    (await request(app).get(projects).set("Cookie", bob).expect(200)).body
      .total,
  ).toBe(0);
  await request(app)
    .get(projects + "/" + legacy.id)
    .set("Cookie", alice)
    .expect(404);
  await request(app).get(path).set("Cookie", bob).expect(404);
  await request(app)
    .get(path + "/floorplan")
    .set("Cookie", bob)
    .expect(404);
  await request(app)
    .post(path + "/scanner-pairing")
    .set("Origin", origin)
    .set("Cookie", bob)
    .send({ channel: "qr" })
    .expect(404);
  expect(scannerPairing).not.toHaveBeenCalled();
  const paired = await request(app)
    .post(path + "/scanner-pairing")
    .set("Origin", origin)
    .set("Cookie", alice)
    .send({ channel: "qr" })
    .expect(201);
  expect(paired.body.code).toBe(code);
  expect(paired.headers["cache-control"]).toBe("no-store");
  const draw = () =>
    request(app)
      .post(path + "/draw/start")
      .set("Origin", origin)
      .set("Cookie", alice)
      .send({ starter: "one-bedroom" });
  const drawn = await draw().expect(200);
  expect(drawn.body.id).toBe(project.id);
  expect(drawn.body.source).toBe("draw");
  expect((await draw().expect(200)).body.currentFloorplanVersionId).toBe(
    drawn.body.currentFloorplanVersionId,
  );
  await request(app)
    .get(path + "/floorplan")
    .set("Cookie", alice)
    .expect(200);
  await request(app)
    .post(path + "/draw/start")
    .set("Origin", origin)
    .set("Cookie", alice)
    .send({ starter: "rectangle" })
    .expect(409);
  const localApp = createApp(deps);
  await request(localApp).get(path).expect(404);
  const local = await request(localApp).get(projects).expect(200);
  expect(local.body.items.map((item: { id: string }) => item.id)).toEqual([
    legacy.id,
  ]);
  for (const [, options] of fetchSession.mock.calls)
    expect(new Headers(options?.headers).get("Cookie")).not.toContain(
      "refreshToken",
    );
});
