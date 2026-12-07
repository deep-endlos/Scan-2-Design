import { describe, expect, it } from "vitest";
import fixtures from "../../../cad-engine/tests/fixtures/contract-v1.json" with { type: "json" };
import {
  cadArtifactAccessSchema,
  cadEngineRecordsSchema,
  cadEngineRequestSchema,
  cadEngineResponseSchema,
  toCadPlanCamera,
  toCadSourceCamera,
} from "./cad-engine.js";
import { parseFloorplanDocument } from "./floorplan.js";

describe("CAD V2 Python contract", () => {
  it("accepts both artifact kinds, mock ingestion records and canonical room data", async () => {
    const bytes = new TextEncoder().encode(fixtures.inputAscii);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const sha256 = Array.from(digest, (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    expect(cadEngineRecordsSchema.parse(fixtures.records)).toEqual(
      fixtures.records,
    );
    expect(
      cadEngineResponseSchema.parse(fixtures.invalidRequestResponse),
    ).toEqual(fixtures.invalidRequestResponse);
    for (const {
      request: rawRequest,
      response: rawResponse,
    } of fixtures.cases) {
      const request = cadEngineRequestSchema.parse(rawRequest);
      const response = cadEngineResponseSchema.parse(rawResponse);
      expect(response.context).toEqual(request.context);
      expect(response.operation).toBe(request.operation);
      expect(sha256).toBe(request.context.artifact.sha256);
      expect(bytes.length).toBe(request.context.artifact.sizeBytes);
      if (response.operation === "extract" && response.status === "ok")
        expect(parseFloorplanDocument(response.document).success).toBe(true);
    }
  });

  it("rejects incompatible scale, provenance and noncanonical extract results", () => {
    const { response } = fixtures.cases[2]!;
    if (!response.registration || !response.document)
      throw new Error("Missing extraction data");
    const registration = { ...response.registration };
    expect(
      cadEngineResponseSchema.safeParse({
        ...response,
        registration: {
          ...registration,
          measurement: { unit: "in", mmPerDrawingUnit: 1 },
        },
      }).success,
    ).toBe(false);
    expect(
      cadEngineResponseSchema.safeParse({
        ...response,
        registration: { ...registration, dxfSha256: "0".repeat(64) },
      }).success,
    ).toBe(false);
    expect(
      cadEngineResponseSchema.safeParse({
        ...response,
        document: { ...response.document, levels: [] },
      }).success,
    ).toBe(false);
    const { request } = fixtures.cases[1]!;
    expect(
      cadArtifactAccessSchema.safeParse({
        schemaVersion: 1,
        sourceId: request.context.sourceId,
        artifact: request.context.artifact,
        download: {
          url: "file:///drawing.dxf",
          expiresAt: "2026-12-07T10:00:00Z",
        },
      }).success,
    ).toBe(false);
  });

  it("registers an asymmetric inch camera and round-trips it without inverting Y", () => {
    const response = cadEngineResponseSchema.parse(fixtures.cases[2]!.response);
    if (response.status !== "ok" || response.operation !== "extract")
      throw new Error("Missing extract fixture");
    const original = {
      centerWcs: { x: -10, y: 15 },
      drawingUnitsPerCssPixel: 2,
    };
    const plan = toCadPlanCamera(original, response.registration);
    expect(plan).toEqual({
      centerMm: { x: -254, y: 381 },
      mmPerCssPixel: 50.8,
    });
    expect(toCadSourceCamera(plan, response.registration)).toEqual(original);
  });
});
