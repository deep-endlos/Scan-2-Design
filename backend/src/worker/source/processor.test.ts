import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createCanvas } from "@napi-rs/canvas";
import type {
  JobAttempt,
  SourceRecord,
  WorkerRepository,
  WorkerResult,
} from "@scan-design/shared";
import { describe, expect, it, vi } from "vitest";
import { createSourceProcessor, type SourceLog } from "./processor.js";
import { processSourceTask, type SourcePayload } from "./task.js";

const identity = {
  jobId: "job",
  projectId: "project",
  sourceId: "source",
  baseVersion: null,
};
const inspect = { ...identity, kind: "dxf-inspect" } as const;

function setup(
  payload:
    SourcePayload | Extract<JobAttempt["payload"], { kind: "cad-process" }>,
  bytes: Uint8Array,
  kind: SourceRecord["summary"]["kind"] = "dxf",
) {
  const attempt: JobAttempt = { payload, attempt: 2 };
  const date = "2026-12-04T00:00:00.000Z";
  const source: SourceRecord = {
    summary: {
      id: identity.sourceId,
      projectId: identity.projectId,
      kind,
      createdAt: date,
      originalName: `input.${kind}`,
      mimeType: "application/octet-stream",
      sizeBytes: bytes.length,
    },
    expiresAt: date,
    uploadKey: "isolated-test/source/staging",
    verified: {
      storageKey: "isolated-test/source/raw",
      validation: { ok: true, errors: [] },
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
  };
  const repository = {
    claimJob: vi.fn<WorkerRepository["claimJob"]>().mockResolvedValue(attempt),
    updateProgress: vi
      .fn<WorkerRepository["updateProgress"]>()
      .mockResolvedValue(true),
    publishJob: vi
      .fn<WorkerRepository["publishJob"]>()
      .mockImplementation(async (_, publication) => {
        if (publication.kind === "cad-process")
          throw new Error("Use the CAD worker fixture for CAD publications.");
        if (publication.kind === "dxf-normalize")
          return {
            outcome: "published",
            value: {
              id: payload.jobId,
              projectId: payload.projectId,
              sourceId: payload.sourceId,
              kind: payload.kind,
              attempts: attempt.attempt,
              progress: 100,
              status: "done",
              createdAt: date,
              finishedAt: date,
              result: {
                kind: publication.kind,
                floorplanVersionId: "version",
                version: 1,
                normalizationReport: publication.normalizationReport,
              },
            },
          };
        return {
          outcome: "published",
          value: {
            id: payload.jobId,
            projectId: payload.projectId,
            sourceId: payload.sourceId,
            kind: payload.kind,
            attempts: attempt.attempt,
            progress: 100,
            status: "done",
            createdAt: date,
            finishedAt: date,
            result: publication,
          },
        };
      }),
    failJob: vi
      .fn<WorkerRepository["failJob"]>()
      .mockImplementation(async (_, error, retryable) => ({
        outcome: "published",
        value: {
          id: payload.jobId,
          projectId: payload.projectId,
          sourceId: payload.sourceId,
          kind: payload.kind,
          attempts: attempt.attempt,
          progress: 0,
          status: "failed",
          createdAt: date,
          finishedAt: date,
          error,
          retryable,
        },
      })),
    getSource: vi.fn<WorkerRepository["getSource"]>().mockResolvedValue(source),
    getCurrentFloorplan: vi.fn().mockResolvedValue(null),
    getFloorplanVersion: vi.fn().mockResolvedValue(null),
    getProject: vi.fn().mockResolvedValue(null),
    getJob: vi.fn().mockResolvedValue(null),
  } satisfies WorkerRepository;
  const storage = {
    readObject: vi.fn(
      async () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes.subarray(0, 3));
            controller.enqueue(bytes.subarray(3));
            controller.close();
          },
        }),
    ),
    writeDerivedObject: vi.fn().mockResolvedValue(undefined),
  };
  const events: SourceLog[] = [];
  const dependencies = {
    repository,
    storage,
    detectRooms: vi.fn().mockReturnValue([]),
    suggestStructural: vi.fn().mockReturnValue([]),
    log: (event: SourceLog) => events.push(event),
  };
  return { dependencies, events, repository, source, storage, attempt };
}

const dxf = () =>
  readFile(
    new URL(
      "../../../../shared/fixtures/dxf/simple-centerline.dxf",
      import.meta.url,
    ),
  );

describe("source worker repository integration", () => {
  it("fails closed on a DWG when the local provider is disabled", async () => {
    const payload = { ...identity, kind: "cad-process", engine: "v3" } as const;
    const mock = setup(payload, Buffer.from("AC1032".padEnd(128, "\0")), "dwg");
    const process = createSourceProcessor(mock.dependencies);
    await expect(process(payload)).resolves.toMatchObject({
      status: "failed",
      error: { code: "DWG_PROVIDER_UNAVAILABLE" },
    });
    expect(mock.repository.publishJob).not.toHaveBeenCalled();
    expect(mock.storage.writeDerivedObject).not.toHaveBeenCalled();
  });
  it("reads verified bytes, publishes inspect metadata and bounds progress", async () => {
    const mock = setup(inspect, await dxf());
    const process = createSourceProcessor(mock.dependencies, processSourceTask);
    await expect(process(inspect)).resolves.toMatchObject({
      status: "published",
      job: { progress: 100 },
    });
    expect(mock.storage.readObject).toHaveBeenCalledExactlyOnceWith(
      "isolated-test/source/raw",
    );
    expect(
      mock.repository.updateProgress.mock.calls.map(([, value]) => value),
    ).toEqual([0, 15, 80, 95]);
    expect(mock.events.at(-1)).toMatchObject({
      event: "published",
      jobId: "job",
      progress: 100,
    });
    expect(mock.repository.publishJob).toHaveBeenCalledExactlyOnceWith(
      mock.attempt,
      expect.objectContaining({
        kind: "dxf-inspect",
        dxfInfo: expect.objectContaining({ units: "mm" }),
        layerPreview: expect.objectContaining({ sourceId: "source" }),
      }),
    );
  });

  it("calls geometry ports before conditional normalization publication", async () => {
    const normalize = {
      ...identity,
      kind: "dxf-normalize",
      normalize: {
        layerMap: { "A-WALL": "wall" },
        options: { wallMode: "centerline" },
        units: "mm",
      },
    } as const;
    const mock = setup(normalize, await dxf());
    await expect(
      createSourceProcessor(mock.dependencies, processSourceTask)(normalize),
    ).resolves.toMatchObject({
      status: "published",
      job: { result: { version: 1 } },
    });
    expect(mock.dependencies.detectRooms).toHaveBeenCalledOnce();
    expect(mock.dependencies.suggestStructural).toHaveBeenCalledExactlyOnceWith(
      expect.any(Object),
      [],
    );
  });

  it("publishes the original PNG as the underlay", async () => {
    const image = { ...identity, kind: "image-inspect" } as const;
    const mock = setup(
      image,
      createCanvas(70, 80).toBuffer("image/png"),
      "png",
    );
    await expect(
      createSourceProcessor(mock.dependencies, processSourceTask)(image),
    ).resolves.toMatchObject({ status: "published" });
    expect(mock.repository.publishJob).toHaveBeenCalledExactlyOnceWith(
      mock.attempt,
      {
        kind: "image-inspect",
        raster: {
          rasterKey: "isolated-test/source/raw",
          widthPx: 70,
          heightPx: 80,
        },
      } satisfies WorkerResult,
    );
    expect(mock.storage.writeDerivedObject).not.toHaveBeenCalled();
  });

  it("does no work for unclaimed jobs and skips publication after a rejected progress update", async () => {
    const mock = setup(inspect, await dxf());
    mock.repository.claimJob.mockResolvedValueOnce(null);
    const execute = vi.fn(processSourceTask);
    const process = createSourceProcessor(mock.dependencies, execute);
    await expect(process(inspect)).resolves.toEqual({ status: "unclaimed" });
    expect(mock.storage.readObject).not.toHaveBeenCalled();
    mock.repository.updateProgress
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await expect(process(inspect)).resolves.toEqual({ status: "stale" });
    expect(execute).not.toHaveBeenCalled();
    expect(mock.repository.publishJob).not.toHaveBeenCalled();
  });

  it("uses atomic publication to discard a raster result when the job goes stale", async () => {
    const rasterize = { ...identity, kind: "pdf-rasterize", page: 2 } as const;
    const mock = setup(rasterize, Buffer.from("test input"), "pdf");
    const png = createCanvas(100, 100).toBuffer("image/png");
    const execute = vi.fn<typeof processSourceTask>().mockResolvedValue({
      kind: "pdf-rasterize",
      pageNumber: 2,
      pdf: { pageCount: 3 },
      png,
      widthPx: 100,
      heightPx: 100,
    });
    mock.repository.publishJob.mockResolvedValue({ outcome: "stale" });
    await expect(
      createSourceProcessor(mock.dependencies, execute)(rasterize),
    ).resolves.toEqual({ status: "stale" });
    const written = mock.storage.writeDerivedObject.mock.calls[0]?.[0];
    expect(written).toEqual({
      key: expect.stringMatching(
        /^isolated-test\/source\/raw\/derived\/[0-9a-f]{64}\.png$/,
      ),
      contentType: "image/png",
      bytes: png,
    });
    expect(mock.repository.publishJob).toHaveBeenCalledExactlyOnceWith(
      mock.attempt,
      {
        kind: "pdf-rasterize",
        pdf: { pageCount: 3 },
        raster: {
          rasterKey: written.key,
          widthPx: 100,
          heightPx: 100,
          derivedFromPdfPage: 2,
        },
      },
    );
  });

  it("rejects malformed, oversized and modified input without publishing a result", async () => {
    const bytes = Buffer.from("not a DXF");
    const mock = setup(inspect, bytes);
    const make = (maxUploadBytes: number) =>
      createSourceProcessor(
        { ...mock.dependencies, limits: { maxUploadBytes } },
        processSourceTask,
      );
    await expect(make(1)(inspect)).resolves.toMatchObject({
      status: "failed",
      error: { code: "FILE_TOO_LARGE" },
    });
    expect(mock.storage.readObject).not.toHaveBeenCalled();
    await expect(make(100)(inspect)).resolves.toMatchObject({
      status: "failed",
      error: { code: "DXF_PARSE_FAILED" },
    });
    bytes.fill(0);
    await expect(make(100)(inspect)).resolves.toMatchObject({
      status: "failed",
      error: { code: "UPLOAD_FAILED" },
    });
    expect(mock.repository.failJob).toHaveBeenLastCalledWith(
      mock.attempt,
      expect.objectContaining({ code: "UPLOAD_FAILED" }),
      false,
    );
    expect(mock.repository.publishJob).not.toHaveBeenCalled();
  });

  it("cancels a hanging storage stream and reports a retryable timeout", async () => {
    const mock = setup(inspect, await dxf());
    const cancel = vi.fn();
    mock.storage.readObject.mockResolvedValue(
      new ReadableStream<Uint8Array>({ cancel }),
    );
    const process = createSourceProcessor(
      { ...mock.dependencies, limits: { timeoutMs: 20 } },
      processSourceTask,
    );
    await expect(process(inspect)).resolves.toMatchObject({
      status: "failed",
      error: { code: "JOB_TIMEOUT" },
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(mock.repository.failJob).toHaveBeenCalledExactlyOnceWith(
      mock.attempt,
      expect.objectContaining({ code: "JOB_TIMEOUT" }),
      true,
    );
  });
});
