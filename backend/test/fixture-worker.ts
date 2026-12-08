import { floorplanFixtures } from "@scan-design/shared/fixtures";
import type { JobPayload, WorkerResult } from "@scan-design/shared";
import type { ScanRepository } from "../src/repositories/scan-repository.js";

export const asciiDxf = Buffer.from(
  "0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n",
);
export const jpegSignature = Buffer.from([255, 216, 255, 224]);
export const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const pdfSignature = Buffer.from("%PDF-1.7\n");

export async function runFixtureJob(
  repository: ScanRepository,
  payload: JobPayload,
  generation: number,
  fail = false,
) {
  const attempt = await repository.claimJob(payload, generation);
  if (!attempt) return;
  try {
    if (fail) {
      await repository.failJob(
        attempt,
        { code: "JOB_TIMEOUT", message: "Fixture worker timeout." },
        true,
      );
      return;
    }
    await repository.updateProgress(attempt, 25);
    const result = await fixtureResult(repository, payload);
    await repository.publishJob(attempt, result);
  } catch (error) {
    await repository.failJob(
      attempt,
      { code: "JOB_FAILED", message: "Fixture publication failed." },
      true,
    );
    throw error;
  }
}

async function fixtureResult(
  repository: ScanRepository,
  payload: JobPayload,
): Promise<WorkerResult> {
  const { kind, sourceId, projectId } = payload;
  switch (kind) {
    case "cad-process":
      throw new Error("CAD jobs require the real worker.");
    case "source-validate":
      return { kind, validation: { ok: true, errors: [] } };
    case "dxf-inspect":
      return {
        kind,
        dxfInfo: {
          units: "mm",
          unitSource: "guess",
          layers: [
            {
              name: "WALL",
              entityCounts: { LINE: 12 },
              color: null,
              suggestedRole: "wall",
            },
          ],
          bbox: null,
        },
        layerPreview: {
          sourceId,
          bbox: null,
          truncated: false,
          primitives: [],
        },
      };
    case "dxf-normalize": {
      const document = structuredClone(floorplanFixtures["with-columns"]);
      for (const level of document.levels) {
        level.ceilingHeightMm = null;
        for (const room of level.rooms) room.type = null;
      }
      return {
        kind,
        floorplan: { document, createdBy: "system" },
        normalizationReport: {
          counts: { walls: 12, openings: 2, structuralHints: 2 },
          warnings: [],
          droppedEntities: 0,
        },
      };
    }
    case "image-inspect":
    case "pdf-rasterize": {
      const source = await repository.getSource({ projectId, sourceId });
      if (!source?.verified)
        throw new Error("Fixture expects immutable source.");
      const raster = {
        widthPx: 640,
        heightPx: 480,
        rasterKey: source.verified.storageKey,
      };
      return kind === "image-inspect"
        ? { kind, raster }
        : {
            kind,
            raster: { ...raster, derivedFromPdfPage: payload.page },
            pdf: { pageCount: 2 },
          };
    }
    case "validate": {
      const version = await repository.getFloorplanVersion({
        projectId,
        version: payload.baseVersion,
      });
      if (!version) throw new Error("Fixture expects a floorplan version.");
      const issues = version.document.levels
        .flatMap((level) => [
          ...(level.ceilingHeightMm === null
            ? [
                {
                  code: "NO_CEILING_HEIGHT",
                  message: "Set ceiling height.",
                } as const,
              ]
            : []),
          ...(payload.stage === "final" &&
          level.rooms.some((room) => !room.type)
            ? [{ code: "ROOM_UNTYPED", message: "Type all rooms." } as const]
            : []),
          ...(payload.stage === "final" &&
          level.structural.some((element) => element.status === "suggested")
            ? [
                {
                  code: "STRUCTURAL_UNRESOLVED",
                  message: "Resolve structural alerts.",
                } as const,
              ]
            : []),
        ])
        .map((issue) => ({ ...issue, severity: "error" as const }));
      return {
        kind,
        validation: {
          floorplanVersionId: version.id,
          version: version.version,
          stage: payload.stage,
          createdAt: new Date().toISOString(),
          report: { passed: !issues.length, issues },
        },
      };
    }
  }
}
