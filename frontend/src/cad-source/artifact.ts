import type {
  CadArtifactAccess,
  CadArtifactIdentity,
} from "@scan-design/shared";

export interface CadSource {
  sourceId: string;
  artifact: CadArtifactIdentity;
  load(signal: AbortSignal): Promise<ArrayBuffer>;
}

const maxDxfBytes = 100 * 1024 * 1024;

function sameArtifact(
  left: CadArtifactAccess,
  right: CadArtifactAccess,
): boolean {
  const a = left.artifact;
  const b = right.artifact;
  return (
    left.sourceId === right.sourceId &&
    a.sha256 === b.sha256 &&
    a.sizeBytes === b.sizeBytes &&
    a.dxfRevision === b.dxfRevision &&
    a.sourceKind === b.sourceKind &&
    (!a.conversion
      ? !b.conversion
      : !!b.conversion &&
        a.conversion.originalSha256 === b.conversion.originalSha256 &&
        a.conversion.originalRevision === b.conversion.originalRevision &&
        a.conversion.provider === b.conversion.provider &&
        a.conversion.providerVersion === b.conversion.providerVersion)
  );
}

async function readDownload(
  response: Response,
  size: number,
): Promise<ArrayBuffer> {
  if (!response.ok || !response.body)
    throw new Error("The DXF download failed.");
  const reader = response.body.getReader();
  const bytes = new Uint8Array(size);
  let offset = 0;
  try {
    for (
      let chunk = await reader.read();
      !chunk.done;
      chunk = await reader.read()
    ) {
      if (offset + chunk.value.byteLength > size)
        throw new Error("DXF size mismatch.");
      bytes.set(chunk.value, offset);
      offset += chunk.value.byteLength;
    }
    if (offset !== size) throw new Error("DXF size mismatch.");
    return bytes.buffer;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** The host validates the route response with cadArtifactAccessSchema before supplying it. */
export function createCadArtifactSource(
  access: CadArtifactAccess,
  renew: (signal: AbortSignal) => Promise<CadArtifactAccess>,
): CadSource {
  let current = access;
  return {
    sourceId: access.sourceId,
    artifact: access.artifact,
    async load(signal) {
      const refresh = async () => {
        const next = await renew(signal);
        signal.throwIfAborted();
        if (!sameArtifact(access, next))
          throw new Error("The selected CAD artifact changed.");
        current = next;
      };
      const download = () =>
        fetch(current.download.url, {
          signal,
          credentials: "same-origin",
          redirect: "error",
          cache: "no-store",
          referrerPolicy: "no-referrer",
        });

      const expired = Date.parse(current.download.expiresAt) <= Date.now();
      if (expired) await refresh();
      signal.throwIfAborted();
      let response = await download();
      if (!expired && (response.status === 401 || response.status === 403)) {
        await response.body?.cancel();
        await refresh();
        response = await download();
      }
      return readDownload(response, access.artifact.sizeBytes);
    },
  };
}

export async function loadVerifiedDxf(
  source: CadSource,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  const { sizeBytes, sha256, dxfRevision } = source.artifact;
  if (
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    sizeBytes > maxDxfBytes
  ) {
    throw new Error("Invalid DXF size.");
  }
  if (!globalThis.crypto.subtle)
    throw new Error("DXF verification requires a secure browser context.");

  signal.throwIfAborted();
  const bytes = await source.load(signal);
  signal.throwIfAborted();
  if (bytes.byteLength !== sizeBytes) throw new Error("DXF size mismatch.");
  const header = new TextDecoder("windows-1252").decode(
    bytes.slice(0, 64 * 1024),
  );
  const revision =
    /^\s*9[ \t]*\r?\n\$ACADVER[ \t]*\r?\n[ \t]*1[ \t]*\r?\n(AC\d{4})\b/mu.exec(
      header,
    )?.[1];
  if (header.startsWith("AutoCAD Binary DXF") || revision !== dxfRevision) {
    throw new Error(
      "Expected a verified ASCII DXF with the declared revision.",
    );
  }
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  signal.throwIfAborted();
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (hex !== sha256) throw new Error("DXF digest mismatch.");
  return bytes;
}
