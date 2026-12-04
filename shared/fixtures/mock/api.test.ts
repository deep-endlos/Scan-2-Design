import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import type { z } from "zod";
import {
  API_BASE_PATH,
  apiErrorSchema,
  floorplanVersionSchema,
  jobAcceptedResponseSchema,
  jobSchema,
  layerPreviewSchema,
  listFloorplanVersionsResponseSchema,
  listProjectsResponseSchema,
  presignSourceResponseSchema,
  projectDetailsSchema,
  projectEventSchema,
  projectSchema,
  sourceDetailsSchema,
  versionValidationSchema,
} from "../../src/contracts/index.js";
import type {
  FloorplanVersion,
  Project,
  ProjectEvent,
  ValidationStage,
} from "../../src/contracts/index.js";
import { mockRasterBytes } from "./assets.js";
import { createMockApiHandlers, type MockApiOptions } from "./index.js";

const origin = "http://scan-design.test";
const server = setupServer();
const minimalDxf = "0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

function enableMock(options?: MockApiOptions) {
  server.use(...createMockApiHandlers({ origin, jobDelayMs: 10, ...options }));
}

function call(path: string, method = "GET", body?: unknown) {
  return fetch(origin + API_BASE_PATH + path, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
}

async function read<S extends z.ZodType>(
  response: Response,
  status: number,
  schema: S,
): Promise<z.output<S>> {
  const data: unknown = await response.json();
  expect(response.status, JSON.stringify(data)).toBe(status);
  return schema.parse(data);
}

const projectPath = ({ id }: Project) => `/projects/${id}`;
const sourcePath = (project: Project, sourceId: string) =>
  `${projectPath(project)}/sources/${sourceId}`;

async function create(name = "Test apartment") {
  return read(
    await call("/projects", "POST", { name, propertyType: "apartment" }),
    201,
    projectSchema,
  );
}

async function put(
  project: Project,
  fileName: string,
  mimeType: string,
  body: string | Uint8Array<ArrayBuffer>,
) {
  const sizeBytes =
    typeof body === "string"
      ? new TextEncoder().encode(body).length
      : body.length;
  const reservation = await read(
    await call(`${projectPath(project)}/sources/presign`, "POST", {
      fileName,
      mimeType,
      sizeBytes,
    }),
    201,
    presignSourceResponseSchema,
  );
  const response = await fetch(reservation.uploadUrl, {
    method: "PUT",
    headers: reservation.headers,
    body,
  });
  expect(response.status).toBe(204);
  return sourcePath(project, reservation.sourceId);
}

async function complete(source: string) {
  return read(
    await call(`${source}/complete`, "POST"),
    202,
    jobAcceptedResponseSchema,
  );
}

async function waitForJob(
  project: Project,
  jobId: string,
  status: "done" | "failed" = "done",
) {
  return vi.waitFor(
    async () => {
      const job = await read(
        await call(`${projectPath(project)}/jobs/${jobId}`),
        200,
        jobSchema,
      );
      expect(job.status).toBe(status);
      return job;
    },
    { timeout: 2_000, interval: 15 },
  );
}

async function getProject(project: Project) {
  return read(await call(projectPath(project)), 200, projectDetailsSchema);
}

async function getFloorplan(project: Project) {
  return read(
    await call(`${projectPath(project)}/floorplan`),
    200,
    floorplanVersionSchema,
  );
}

async function save(project: Project, floorplan: FloorplanVersion) {
  return read(
    await call(`${projectPath(project)}/floorplan/versions`, "POST", {
      baseVersion: floorplan.version,
      document: floorplan.document,
    }),
    201,
    floorplanVersionSchema,
  );
}

async function validate(
  project: Project,
  floorplan: FloorplanVersion,
  stage: ValidationStage,
) {
  const path = `${projectPath(project)}/floorplan/validate`;
  const body = { baseVersion: floorplan.version, stage };
  const accepted = await read(
    await call(path, "POST", body),
    202,
    jobAcceptedResponseSchema,
  );
  await waitForJob(project, accepted.jobId);
  const result = await read(
    await call(path, "POST", body),
    200,
    versionValidationSchema,
  );
  expect(result).toMatchObject({
    version: floorplan.version,
    floorplanVersionId: floorplan.id,
    stage,
  });
  return result.report;
}

async function normalize(project: Project, source: string) {
  const details = await read(await call(source), 200, sourceDetailsSchema);
  const layerMap = Object.fromEntries(
    details.dxfInfo!.layers.map(({ name, suggestedRole }) => [
      name,
      suggestedRole,
    ]),
  );
  const normalization = await read(
    await call(`${source}/normalize`, "POST", {
      layerMap,
      units: "mm",
      options: { wallMode: "centerline" },
    }),
    202,
    jobAcceptedResponseSchema,
  );
  await waitForJob(project, normalization.jobId);
  return getFloorplan(project);
}

it("serves the DXF wizard, prevents cross-project reads and gates the exact version", async () => {
  enableMock();
  const owner = await create();
  const other = await create("Other project");
  const renamed = await read(
    await call(projectPath(owner), "PATCH", { name: "Renamed" }),
    200,
    projectSchema,
  );
  const list = await read(
    await call("/projects?page=1&pageSize=1"),
    200,
    listProjectsResponseSchema,
  );
  expect(list).toMatchObject({ total: 2, pageSize: 1 });
  expect(renamed.name).toBe("Renamed");

  const source = await put(
    owner,
    "layout.dxf",
    "application/octet-stream",
    minimalDxf,
  );
  const { jobId } = await complete(source);
  expect(await complete(source)).toEqual({ jobId });
  await waitForJob(owner, jobId);
  expect((await getProject(owner)).status).toBe("source_review");
  const missingSource = await read(
    await call(source.replace(owner.id, other.id)),
    404,
    apiErrorSchema,
  );
  expect(missingSource.error.code).toBe("SOURCE_NOT_FOUND");
  const missingJob = await read(
    await call(`${projectPath(other)}/jobs/${jobId}`),
    404,
    apiErrorSchema,
  );
  expect(missingJob.error.code).toBe("JOB_NOT_FOUND");
  const preview = await read(
    await call(`${source}/layer-preview`),
    200,
    layerPreviewSchema,
  );
  expect(preview.primitives.length).toBeGreaterThan(0);

  const initial = await normalize(owner, source);
  expect(initial.document.levels[0]!.ceilingHeightMm).toBeNull();
  expect(await validate(owner, initial, "review")).toMatchObject({
    passed: false,
  });
  const edit = structuredClone(initial);
  edit.document.levels[0]!.ceilingHeightMm = 2700;
  const version = await save(owner, edit);
  const direct = await read(
    await call(`${projectPath(owner)}/transitions`, "POST", {
      to: "model_review",
    }),
    409,
    apiErrorSchema,
  );
  expect(direct.error.code).toBe("VALIDATION_REQUIRED");
  const stale = await read(
    await call(`${projectPath(owner)}/floorplan/versions`, "POST", {
      baseVersion: initial.version,
      document: edit.document,
    }),
    409,
    apiErrorSchema,
  );
  expect(stale.error.code).toBe("VERSION_CONFLICT");
  expect(await validate(owner, version, "review")).toMatchObject({
    passed: true,
  });
  await read(
    await call(`${projectPath(owner)}/transitions`, "POST", {
      to: "model_review",
    }),
    200,
    projectSchema,
  );

  const failedFinal = await validate(owner, version, "final");
  expect(failedFinal.issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "ROOM_UNTYPED" }),
      expect.objectContaining({ code: "STRUCTURAL_UNRESOLVED" }),
    ]),
  );
  expect((await getProject(owner)).status).toBe("validation_failed");
  for (const room of version.document.levels[0]!.rooms) room.type = "other";
  for (const structural of version.document.levels[0]!.structural)
    structural.status = "confirmed";
  const corrected = await save(owner, version);
  expect((await getProject(owner)).status).toBe("model_review");
  expect(await validate(owner, corrected, "final")).toMatchObject({
    passed: true,
  });
  const ready = await read(
    await call(`${projectPath(owner)}/transitions`, "POST", {
      to: "ready_for_design",
    }),
    200,
    projectSchema,
  );
  expect(ready.currentFloorplanVersionId).toBe(corrected.id);
  expect(ready.status).toBe("ready_for_design");

  const editedAgain = await save(owner, corrected);
  expect(editedAgain.validation).toBeUndefined();
  expect(editedAgain.parentVersionId).toBe(corrected.id);
  expect((await getProject(owner)).status).toBe("model_review");
});

it("selects a PDF page, calibrates and traces a raster, and preserves history on reset", async () => {
  enableMock();
  const project = await create();
  const pdf = await put(
    project,
    "layout.pdf",
    "application/pdf",
    "%PDF-1.7\nmock",
  );
  await waitForJob(project, (await complete(pdf)).jobId);
  const badPage = await read(
    await call(`${pdf}/page`, "POST", { page: 3 }),
    422,
    apiErrorSchema,
  );
  expect(badPage.error.code).toBe("PDF_PAGE_OUT_OF_RANGE");
  const nextPage = await read(
    await call(`${pdf}/page`, "POST", { page: 2 }),
    202,
    jobAcceptedResponseSchema,
  );
  await waitForJob(project, nextPage.jobId);
  const details = await read(await call(pdf), 200, sourceDetailsSchema);
  expect(details.raster).toMatchObject({
    derivedFromPdfPage: 2,
    widthPx: 640,
    heightPx: 480,
  });
  const underlay = await fetch(details.underlay!.url);
  expect(underlay.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await underlay.arrayBuffer()).slice(0, 8)).toEqual(
    mockRasterBytes().slice(0, 8),
  );
  const scale = {
    pointA: { x: 100, y: 85 },
    pointB: { x: 540, y: 85 },
    realDistanceMm: 4400,
  };
  const initial = await read(
    await call(`${pdf}/scale`, "POST", scale),
    201,
    floorplanVersionSchema,
  );
  expect(initial.document.levels[0]).toMatchObject({
    underlay: { scale: 10 },
    nodes: [],
    rooms: [],
    ceilingHeightMm: null,
  });

  const level = initial.document.levels[0]!;
  level.ceilingHeightMm = 2700;
  level.nodes = [
    { id: "node_0", x: 1000, y: -3950 },
    { id: "node_1", x: 5400, y: -3950 },
    { id: "node_2", x: 5400, y: -850 },
    { id: "node_3", x: 1000, y: -850 },
  ];
  level.walls = level.nodes.map(({ id }, index) => ({
    id: `wall_${index}`,
    startNodeId: id,
    endNodeId: `node_${(index + 1) % 4}`,
    thicknessMm: 150,
    loadBearing: null,
    source: { kind: "trace" },
  }));
  const traced = await save(project, initial);
  expect(traced.document.levels[0]!.rooms).toHaveLength(1);
  expect(await validate(project, traced, "review")).toMatchObject({
    passed: true,
  });
  await read(
    await call(`${projectPath(project)}/transitions`, "POST", {
      to: "model_review",
    }),
    200,
    projectSchema,
  );
  traced.document.levels[0]!.rooms[0]!.type = "living";
  const labelled = await save(project, traced);
  expect(await validate(project, labelled, "final")).toMatchObject({
    passed: true,
  });

  const reset = await read(
    await call(`${projectPath(project)}/sources/reset`, "POST"),
    200,
    projectSchema,
  );
  expect(reset.status).toBe("draft");
  expect(reset.currentSourceId).toBeUndefined();
  expect(reset.currentFloorplanVersionId).toBeUndefined();
  const png = await put(project, "layout.png", "image/png", mockRasterBytes());
  await waitForJob(project, (await complete(png)).jobId);
  const replacement = await read(
    await call(`${png}/scale`, "POST", scale),
    201,
    floorplanVersionSchema,
  );
  expect(replacement.version).toBe(labelled.version + 1);
  expect(replacement.parentVersionId).toBeUndefined();
  const history = await read(
    await call(`${projectPath(project)}/floorplan/versions`),
    200,
    listFloorplanVersionsResponseSchema,
  );
  expect(history.items.map(({ version }) => version)).toEqual([4, 3, 2, 1]);
});

it("rejects invalid uploads and retries failed jobs idempotently", async () => {
  enableMock({ failOnce: ["dxf-inspect"], jobDelayMs: 40 });
  const project = await create();
  const bad = await put(
    project,
    "layout.dxf",
    "application/dxf",
    "AutoCAD Binary DXF",
  );
  const invalid = await read(
    await call(`${bad}/complete`, "POST"),
    415,
    apiErrorSchema,
  );
  expect(invalid.error.code).toBe("DXF_BINARY_NOT_SUPPORTED");
  const good = await put(project, "layout.dxf", "application/dxf", minimalDxf);
  const { jobId } = await complete(good);
  const failed = await waitForJob(project, jobId, "failed");
  expect(failed).toMatchObject({ retryable: true, attempts: 1 });
  expect((await getProject(project)).status).toBe("source_uploaded");
  const retryPath = `${projectPath(project)}/jobs/${jobId}/retry`;
  const results = await Promise.all([
    call(retryPath, "POST", { failedAttempt: 1 }),
    call(retryPath, "POST", { failedAttempt: 1 }),
  ]);
  for (const result of results) {
    expect(await read(result, 202, jobAcceptedResponseSchema)).toEqual({
      jobId,
    });
  }
  expect(await waitForJob(project, jobId)).toMatchObject({ attempts: 2 });
  expect(
    await read(
      await call(retryPath, "POST", { failedAttempt: 1 }),
      202,
      jobAcceptedResponseSchema,
    ),
  ).toEqual({ jobId });
  expect((await getProject(project)).status).toBe("source_review");
});

it("discards a validation result if an edit supersedes its base version", async () => {
  enableMock({ jobDelayMs: 50 });
  const project = await create();
  const source = await put(
    project,
    "layout.dxf",
    "application/dxf",
    minimalDxf,
  );
  await waitForJob(project, (await complete(source)).jobId);
  const base = await normalize(project, source);
  const validation = await read(
    await call(`${projectPath(project)}/floorplan/validate`, "POST", {
      baseVersion: base.version,
      stage: "review",
    }),
    202,
    jobAcceptedResponseSchema,
  );
  base.document.levels[0]!.ceilingHeightMm = 2700;
  const edited = await save(project, base);
  expect(await waitForJob(project, validation.jobId, "failed")).toMatchObject({
    error: { code: "STALE_JOB" },
  });
  const current = await getFloorplan(project);
  expect(current.id).toBe(edited.id);
  expect(current.validation).toBeUndefined();
});

it("rejects stale job publication and keeps only live project events on the SSE stream", async () => {
  enableMock({ jobDelayMs: 80 });
  const project = await create();
  const other = await create();
  const source = await put(
    project,
    "layout.dxf",
    "application/dxf",
    minimalDxf,
  );
  const otherSource = await put(
    other,
    "other.dxf",
    "application/dxf",
    minimalDxf,
  );
  const stream = await fetch(
    origin + API_BASE_PATH + projectPath(project) + "/events",
    {
      headers: { accept: "text/event-stream" },
      signal: AbortSignal.timeout(2_000),
    },
  );
  expect(stream.headers.get("content-type")).toContain("text/event-stream");
  const reader = stream.body!.getReader();
  const decoder = new TextDecoder();
  try {
    expect(decoder.decode((await reader.read()).value)).toBe(": connected\n\n");
    const otherJob = await complete(otherSource);
    const { jobId } = await complete(source);
    await read(
      await call(`${projectPath(project)}/sources/reset`, "POST"),
      200,
      projectSchema,
    );
    expect(await waitForJob(project, jobId, "failed")).toMatchObject({
      error: { code: "STALE_JOB" },
      retryable: false,
    });
    const events: ProjectEvent["type"][] = [];
    let pending = "";
    while (!events.includes("job.failed")) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const frames = pending.split("\n\n");
      pending = frames.pop() ?? "";
      for (const frame of frames) {
        const payload = frame.match(/^data: (.+)$/m)?.[1];
        if (!payload) continue;
        const event = projectEventSchema.parse(JSON.parse(payload));
        events.push(event.type);
        expect(event.projectId).toBe(project.id);
      }
    }
    expect(events).toEqual(
      expect.arrayContaining(["job.progress", "job.failed", "status.changed"]),
    );
    expect((await getProject(project)).status).toBe("draft");
    expect(await waitForJob(other, otherJob.jobId)).toMatchObject({
      status: "done",
    });
  } finally {
    await reader.cancel();
  }
});

it("restores source review and valid previews after reinitializing the handlers", async () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  enableMock({ storage });
  const project = await create();
  const source = await put(
    project,
    "layout.dxf",
    "application/dxf",
    minimalDxf,
  );
  await waitForJob(project, (await complete(source)).jobId);
  server.resetHandlers();
  enableMock({ storage });
  expect((await getProject(project)).status).toBe("source_review");
  const preview = await read(
    await call(`${source}/layer-preview`),
    200,
    layerPreviewSchema,
  );
  expect(preview.primitives.length).toBeGreaterThan(0);
});
