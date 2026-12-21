import { createHash } from "node:crypto";
import { cadArtifactIdentitySchema } from "@scan-design/shared";
import type {
  SourceKind,
  SourceObjectStorage,
  SourceRecord,
  SourceSummary,
} from "@scan-design/shared";
import { LIBREDWG_QUALIFICATION_REVISIONS } from "../cad/dwg/index.js";
import { ApiError } from "../api/errors.js";

export interface UploadStorage extends SourceObjectStorage {
  signUpload(
    key: string,
    mimeType: string,
    ttlSeconds: number,
  ): Promise<string>;
  signDownload(key: string, ttlSeconds: number): Promise<string>;
  readStagedObject(key: string, limit: number): Promise<Buffer>;
  writeVerifiedObject(
    key: string,
    verified: Buffer,
    mimeType: string,
  ): Promise<void>;
  deleteStagedObject(key: string): Promise<void>;
}

export function derivativeKey(
  rawKey: string,
  jobId: string,
  attempt: number,
  sha256: string,
) {
  return [rawKey, "derived", jobId, attempt, sha256 + ".dxf"].join("/");
}

export const uploadKey = (prefix: string, source: SourceSummary) =>
  [prefix, "staging", source.projectId, source.id].join("/");

export function verifyBytes(kind: SourceKind, bytes: Buffer) {
  const ascii = bytes.subarray(0, 8192).toString("latin1");
  const matches = {
    png: bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    jpg: bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])),
    dwg: bytes.length >= 64 && /^AC[0-9]{4}\x00/u.test(ascii),
    pdf: ascii.startsWith("%PDF-"),
    dxf: /^(?:[ \t]*999[ \t]*\r?\n[^\r\n]*\r?\n)*[ \t]*0[ \t]*\r?\n[ \t]*SECTION[ \t]*\r?\n[ \t]*2[ \t]*\r?\n/i.test(
      ascii,
    ),
  };
  if (kind === "dxf" && ascii.startsWith("AutoCAD Binary DXF"))
    throw new ApiError(
      415,
      "DXF_BINARY_NOT_SUPPORTED",
      "Upload an ASCII DXF file.",
    );
  if (!matches[kind])
    throw new ApiError(
      415,
      "UNSUPPORTED_FORMAT",
      "The uploaded bytes do not match the requested file type.",
    );
}

export async function verifyUpload(
  storage: UploadStorage,
  source: SourceRecord,
  prefix: string,
  limit: number,
  verifiedCad = false,
  normalizeDxf = false,
): Promise<NonNullable<SourceRecord["verified"]>> {
  const bytes = await storage.readStagedObject(
    source.uploadKey,
    Math.min(limit, source.summary.sizeBytes),
  );
  if (bytes.length !== source.summary.sizeBytes)
    throw new ApiError(
      422,
      "UPLOAD_SIZE_MISMATCH",
      "The uploaded size differs from the declared size.",
    );
  const dxf = source.summary.kind === "dxf";
  const binary =
    dxf &&
    bytes
      .subarray(0, 22)
      .equals(Buffer.from("AutoCAD Binary DXF\r\n\x1a\0", "latin1"));
  const bom = dxf && bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191]));
  const canNormalize = verifiedCad && normalizeDxf && dxf;
  if (!(binary && canNormalize))
    verifyBytes(
      source.summary.kind,
      canNormalize && bom ? bytes.subarray(3) : bytes,
    );
  if (
    source.summary.kind === "dwg" &&
    (!verifiedCad ||
      !LIBREDWG_QUALIFICATION_REVISIONS.some(
        (rev) => rev === bytes.toString("latin1", 0, 6),
      ))
  )
    throw new ApiError(
      415,
      "DWG_UNSUPPORTED_REVISION",
      "This drawing has an unrecognized DWG revision.",
    );
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  let cadArtifact: NonNullable<SourceRecord["verified"]>["cadArtifact"];
  if (verifiedCad && dxf && !binary && !bom) {
    const lines = bytes
      .subarray(0, 128 * 1024)
      .toString("latin1")
      .split(/\r?\n/);
    let inHeader = false;
    let dxfRevision: string | undefined;
    for (let index = 0; index + 1 < lines.length; index += 2) {
      const code = lines[index]!.trim();
      const value = lines[index + 1]!.trim();
      if (code === "0" && value === "ENDSEC") break;
      if (code === "2" && value === "HEADER") inHeader = true;
      if (
        inHeader &&
        code === "9" &&
        value === "$ACADVER" &&
        lines[index + 2]?.trim() === "1"
      ) {
        dxfRevision = lines[index + 3]?.trim();
        break;
      }
    }
    const identity = cadArtifactIdentitySchema.safeParse({
      sourceKind: "dxf",
      sha256,
      sizeBytes: bytes.length,
      dxfRevision,
    });
    if (identity.success && identity.data.sourceKind === "dxf")
      cadArtifact = identity.data;
    else if (!canNormalize || dxfRevision || bytes.length > 100 * 1024 * 1024)
      throw new ApiError(
        415,
        "UNSUPPORTED_FORMAT",
        "The drawing header or file size could not be validated.",
      );
  }
  const storageKey = [
    prefix,
    "raw",
    source.summary.projectId,
    source.summary.id,
    sha256,
  ].join("/");
  await storage.writeVerifiedObject(storageKey, bytes, source.summary.mimeType);
  return {
    storageKey,
    sha256,
    validation: { ok: true, errors: [] },
    ...(cadArtifact ? { cadArtifact } : {}),
  };
}
