import { createHash } from "node:crypto";
import { cadArtifactIdentitySchema } from "@scan-design/shared";
import type {
  SourceKind,
  SourceObjectStorage,
  SourceRecord,
  SourceSummary,
} from "@scan-design/shared";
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

export const uploadKey = (prefix: string, source: SourceSummary) =>
  [prefix, "staging", source.projectId, source.id].join("/");

export function verifyBytes(kind: SourceKind, bytes: Buffer) {
  const ascii = bytes.subarray(0, 8192).toString("latin1");
  const matches = {
    png: bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    jpg: bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])),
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
  verifyBytes(source.summary.kind, bytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  let cadArtifact: NonNullable<SourceRecord["verified"]>["cadArtifact"];
  if (verifiedCad && source.summary.kind === "dxf") {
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
    if (!identity.success || identity.data.sourceKind !== "dxf")
      throw new ApiError(
        415,
        "UNSUPPORTED_FORMAT",
        "CAD processing requires an ASCII DXF with a revision in its header.",
      );
    cadArtifact = identity.data;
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
