import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../api/app.js";
import {
  API_BASE_PATH,
  inferSourceKind,
  type SourceRecord,
} from "@scan-design/shared";
import { verifyUpload, type UploadStorage } from "./upload.js";

describe("DWG qualification upload", () => {
  it.each([
    [false, true, 415],
    [true, false, 415],
    [true, true, 201],
  ] as const)(
    "gates reservations with qualification=%s and V3=%s",
    async (dwgQualification, cadV3, status) => {
      const reserveSource = vi.fn();
      const app = createApp({
        repository: {
          getProject: async () => ({ id: "project" }),
          reserveSource,
        },
        storage: { signUpload: async () => "http://localhost/upload" },
        log: vi.fn(),
        origins: [],
        objectPrefix: "test",
        maxUploadBytes: 1024,
        presignTtl: 60,
        uploadRateLimit: 10,
        cadV3,
        dwgQualification,
      } as unknown as Parameters<typeof createApp>[0]);
      await request(app)
        .post(API_BASE_PATH + "/projects/project/sources/presign")
        .send({
          fileName: "plan.DWG",
          mimeType: "application/octet-stream",
          sizeBytes: 512,
        })
        .expect(status);
      expect(reserveSource).toHaveBeenCalledTimes(status === 201 ? 1 : 0);
      if (status === 201)
        expect(reserveSource.mock.calls[0]?.[0]).toMatchObject({
          summary: { kind: "dwg" },
        });
    },
  );
  it("signs the retained derivative for the CAD viewer", async () => {
    const signDownload = vi.fn(async () => "http://localhost/verified.dxf");
    const cadArtifact = {
      sourceKind: "dwg",
      sha256: "a".repeat(64),
      sizeBytes: 123,
      dxfRevision: "AC1032",
      conversion: {
        originalSha256: "b".repeat(64),
        originalRevision: "AC1021",
        provider: "libredwg",
        providerVersion: "0.15",
      },
    };
    const app = createApp({
      repository: {
        getProject: async () => ({ id: "project" }),
        getSource: async () => ({
          summary: { id: "source", kind: "dwg", projectId: "project" },
          verified: {
            cadArtifact,
            storageKey: "original",
            derivativeKey: "derived",
          },
        }),
      },
      storage: { signDownload },
      origins: [],
      log: vi.fn(),
      presignTtl: 60,
    } as unknown as Parameters<typeof createApp>[0]);
    const result = await request(app)
      .get(API_BASE_PATH + "/projects/project/sources/source/cad-artifact")
      .expect(200);
    expect(result.body).toMatchObject({ artifact: cadArtifact });
    expect(signDownload).toHaveBeenCalledExactlyOnceWith("derived", 60);
  });
  it.each([
    "AC1014",
    "AC1015",
    "AC1018",
    "AC1021",
    "AC1024",
    "AC1027",
    "AC1032",
    "AutoCAD Binary DXF\r\n\x1a\0",
  ])("preserves %j original bytes for worker conversion", async (header) => {
    const bytes = Buffer.from(header.padEnd(128, "\0"));
    const writeVerifiedObject = vi.fn();
    const storage = {
      readStagedObject: async () => bytes,
      writeVerifiedObject,
    } as unknown as UploadStorage;
    const source = {
      summary: {
        kind: header.startsWith("AC") ? "dwg" : "dxf",
        mimeType: "application/octet-stream",
        sizeBytes: bytes.length,
      },
    } as SourceRecord;
    const verified = await verifyUpload(
      storage,
      source,
      "test",
      1024,
      true,
      true,
    );
    expect(verified.cadArtifact).toBeUndefined();
    expect(writeVerifiedObject).toHaveBeenCalledWith(
      verified.storageKey,
      bytes,
      "application/octet-stream",
    );
  });
  it("requires a DWG filename and binary transport", () => {
    expect(inferSourceKind("Plan.DWG", "application/octet-stream")).toBe("dwg");
    expect(inferSourceKind("plan.dwg", "application/dxf")).toBeUndefined();
    expect(inferSourceKind("plan.dwg", "image/png")).toBeUndefined();
    expect(inferSourceKind("plan.dxf", "application/octet-stream")).toBe("dxf");
  });
  it.each([
    ["AC9999", "DWG_UNSUPPORTED_REVISION"],
    ["notdwg", "UNSUPPORTED_FORMAT"],
    ["AC1032text", "UNSUPPORTED_FORMAT"],
  ])("rejects %s before storing it", async (header, code) => {
    const bytes = Buffer.from(header.padEnd(128, "\0"));
    const storage = {
      readStagedObject: async () => bytes,
      writeVerifiedObject: vi.fn(),
    } as unknown as UploadStorage;
    const source = {
      summary: { kind: "dwg", sizeBytes: bytes.length },
    } as SourceRecord;
    await expect(
      verifyUpload(storage, source, "test", 1024, true),
    ).rejects.toMatchObject({ body: { code } });
    expect(storage.writeVerifiedObject).not.toHaveBeenCalled();
  });
});
