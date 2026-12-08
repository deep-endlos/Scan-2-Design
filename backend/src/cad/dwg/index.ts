import { createHash } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import {
  link,
  lstat,
  mkdtemp,
  open,
  readdir,
  realpath,
  rm,
  unlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { performance } from "node:perf_hooks";
import {
  CAD_DXF_MAX_BYTES,
  cadArtifactIdentitySchema,
} from "@scan-design/shared";
import type { CadDwgConverter, CadDwgFailureCode } from "@scan-design/shared";
import { runSandbox } from "./sandbox.js";
import type { SandboxResult } from "./sandbox.js";

export const LIBREDWG_VERSION = "0.15";
export const LIBREDWG_QUALIFICATION_REVISIONS = [
  "AC1014", // R14
  "AC1015", // R2000
  "AC1021", // R2007
  "AC1032", // R2018 and later releases sharing the format
] as const;

// Enable each source revision only after the coordinator accepts its equivalent fixtures.
export const LIBREDWG_RELEASE_REVISIONS: readonly string[] = [];
const OUTPUT_REVISION = "AC1032";
const DEFAULT_SANDBOX = "/opt/sd-dwg/bin/dwg-sandbox";
const MAX_DWG_BYTES = 50 * 1024 * 1024;
const DEADLINE_MS = 45_000;
const INPUT = "original.dwg";
const OUTPUT = "derived.dxf";

type ConversionInput = Parameters<CadDwgConverter["convert"]>[0];
type ConversionResult = Awaited<ReturnType<CadDwgConverter["convert"]>>;

export interface DwgDiagnostics {
  stage:
    "original" | "provider" | "conversion" | "verification" | "publication";
  durationMs: number;
  converterDiagnosticLines: number;
  externalReferenceDetected: boolean;
  cleanupFailed: boolean;
}

type NativeResult = ConversionResult & { diagnostics: DwgDiagnostics };
interface NativeConverter extends CadDwgConverter {
  convert(input: ConversionInput): Promise<NativeResult>;
}

class ConversionFailure extends Error {
  constructor(readonly code: CadDwgFailureCode) {
    super(code);
  }
}

function checkedChild(result: SandboxResult, failure: CadDwgFailureCode) {
  if (result.failure) throw new ConversionFailure(result.failure);
  if (result.code === 125)
    throw new ConversionFailure("DWG_PROVIDER_UNAVAILABLE");
  if (result.signal === "SIGALRM") throw new ConversionFailure("DWG_TIMEOUT");
  if (
    result.signal === "SIGXFSZ" ||
    result.signal === "SIGXCPU" ||
    result.code === 121 ||
    /\b(?:out of memory|cannot allocate memory|memoryerror)\b/iu.test(
      result.stderr,
    )
  ) {
    throw new ConversionFailure("DWG_LIMIT_EXCEEDED");
  }
  if (result.code !== 0) throw new ConversionFailure(failure);
}

async function stageOriginal(
  input: ConversionInput,
  destination: string,
  signal: AbortSignal,
) {
  const original = await open(
    input.inputPath,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await original.stat();
    if (stat.size > MAX_DWG_BYTES)
      throw new ConversionFailure("DWG_LIMIT_EXCEEDED");
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size !== input.original.sizeBytes
    ) {
      throw new ConversionFailure("DWG_CONVERSION_FAILED");
    }
    const header = Buffer.alloc(6);
    const { bytesRead } = await original.read(header, 0, header.length, 0);
    if (
      bytesRead !== header.length ||
      header.toString("latin1") !== input.original.revision
    ) {
      throw new ConversionFailure("DWG_CONVERSION_FAILED");
    }
    const hash = createHash("sha256");
    let bytes = 0;
    await pipeline(
      original.createReadStream({ start: 0 }),
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length;
          if (bytes > stat.size) {
            callback(new ConversionFailure("DWG_CONVERSION_FAILED"));
          } else {
            hash.update(chunk);
            callback(null, chunk);
          }
        },
      }),
      createWriteStream(destination, { flags: "wx", mode: 0o400 }),
      { signal },
    );
    if (bytes !== stat.size || hash.digest("hex") !== input.original.sha256) {
      throw new ConversionFailure("DWG_CONVERSION_FAILED");
    }
  } finally {
    await original.close();
  }
}

async function identifyOutput(path: string, signal: AbortSignal) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (stat.size > CAD_DXF_MAX_BYTES)
      throw new ConversionFailure("DWG_LIMIT_EXCEEDED");
    if (!stat.isFile() || stat.nlink !== 1 || stat.size === 0) {
      throw new ConversionFailure("DWG_INVALID_DXF");
    }
    const hash = createHash("sha256");
    let sizeBytes = 0;
    for await (const chunk of file.createReadStream({ signal })) {
      sizeBytes += (chunk as Buffer).length;
      if (sizeBytes > stat.size) throw new ConversionFailure("DWG_INVALID_DXF");
      hash.update(chunk);
    }
    if (sizeBytes !== stat.size) throw new ConversionFailure("DWG_INVALID_DXF");
    return { sha256: hash.digest("hex"), sizeBytes };
  } finally {
    await file.close();
  }
}

/** The release factory is disabled until a source revision passes the acceptance gates. */
export function createLibreDwgConverter(
  options: {
    mode?: "qualification";
    sandboxPath?: string;
    deadlineMs?: number;
  } = {},
): NativeConverter {
  const supported: readonly string[] =
    options.mode === "qualification"
      ? LIBREDWG_QUALIFICATION_REVISIONS
      : LIBREDWG_RELEASE_REVISIONS;
  const executable = options.sandboxPath ?? DEFAULT_SANDBOX;
  const deadlineMs = Math.min(options.deadlineMs ?? DEADLINE_MS, DEADLINE_MS);
  return {
    async convert(input) {
      const startedAt = performance.now();
      const deadline = AbortSignal.timeout(deadlineMs);
      const signal = AbortSignal.any([input.signal, deadline]);
      const diagnostics: DwgDiagnostics = {
        stage: "original",
        durationMs: 0,
        converterDiagnosticLines: 0,
        externalReferenceDetected: false,
        cleanupFailed: false,
      };
      const failure = (code: CadDwgFailureCode): NativeResult => ({
        status: "error",
        code,
        diagnostics,
      });
      let scratch: string | undefined;
      let linked = false;
      let result: NativeResult;
      try {
        signal.throwIfAborted();
        if (
          !/^AC[0-9]{4}$/u.test(input.original.revision) ||
          !/^[0-9a-f]{64}$/u.test(input.original.sha256) ||
          !Number.isSafeInteger(input.original.sizeBytes) ||
          input.original.sizeBytes < 6
        ) {
          throw new ConversionFailure("DWG_CONVERSION_FAILED");
        }
        if (input.original.sizeBytes > MAX_DWG_BYTES) {
          throw new ConversionFailure("DWG_LIMIT_EXCEEDED");
        }
        if (
          !(LIBREDWG_QUALIFICATION_REVISIONS as readonly string[]).includes(
            input.original.revision,
          )
        ) {
          throw new ConversionFailure("DWG_UNSUPPORTED_REVISION");
        }
        if (
          process.platform !== "linux" ||
          process.arch !== "x64" ||
          !isAbsolute(executable) ||
          supported.length === 0
        ) {
          throw new ConversionFailure("DWG_PROVIDER_UNAVAILABLE");
        }
        if (!supported.includes(input.original.revision)) {
          throw new ConversionFailure("DWG_UNSUPPORTED_REVISION");
        }
        const parent = dirname(input.outputPath);
        const inputParent = dirname(input.inputPath);
        if (
          resolve(input.outputPath) !== input.outputPath ||
          resolve(input.inputPath) !== input.inputPath ||
          input.outputPath === input.inputPath ||
          (await realpath(parent)) !== parent ||
          (await realpath(inputParent)) !== inputParent
        ) {
          throw new ConversionFailure("DWG_CONVERSION_FAILED");
        }
        scratch = await mkdtemp(join(parent, "dwg-"));
        await stageOriginal(input, join(scratch, INPUT), signal);
        const output = join(scratch, OUTPUT);
        const empty = await open(output, "wx", 0o600);
        await empty.close();
        const outputInode = (await lstat(output)).ino;

        diagnostics.stage = "provider";
        signal.throwIfAborted();
        const version = await runSandbox(
          executable,
          "version",
          scratch,
          signal,
        );
        checkedChild(version, "DWG_PROVIDER_UNAVAILABLE");
        if (
          version.stdout.trim() !== `dwg2dxf ${LIBREDWG_VERSION}` ||
          version.stderr.trim()
        ) {
          throw new ConversionFailure("DWG_PROVIDER_UNAVAILABLE");
        }

        diagnostics.stage = "conversion";
        signal.throwIfAborted();
        const conversion = await runSandbox(
          executable,
          "convert",
          scratch,
          signal,
        );
        const warnings = conversion.stderr
          .split(/\r?\n/u)
          .filter((line) => line.trim());
        diagnostics.converterDiagnosticLines = warnings.length;
        checkedChild(conversion, "DWG_CONVERSION_FAILED");
        // LibreDWG can emit a complete-looking DXF and exit 0 after noncritical losses.
        if (warnings.length) throw new ConversionFailure("DWG_INVALID_DXF");
        const files = await readdir(scratch);
        const stat = await lstat(output);
        if (
          files.length !== 2 ||
          !files.includes(INPUT) ||
          !files.includes(OUTPUT) ||
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.ino !== outputInode ||
          stat.size === 0
        ) {
          throw new ConversionFailure("DWG_INVALID_DXF");
        }

        diagnostics.stage = "verification";
        signal.throwIfAborted();
        const verification = await runSandbox(
          executable,
          "verify",
          scratch,
          signal,
        );
        diagnostics.externalReferenceDetected = verification.code === 122;
        checkedChild(verification, "DWG_INVALID_DXF");
        if (
          verification.stdout.trim() !== `{"revision": "${OUTPUT_REVISION}"}` ||
          verification.stderr.trim()
        ) {
          throw new ConversionFailure("DWG_INVALID_DXF");
        }
        const outputIdentity = await identifyOutput(output, signal);
        const artifact = cadArtifactIdentitySchema.parse({
          sourceKind: "dwg",
          ...outputIdentity,
          dxfRevision: OUTPUT_REVISION,
          conversion: {
            provider: "libredwg",
            providerVersion: LIBREDWG_VERSION,
            originalSha256: input.original.sha256,
            originalRevision: input.original.revision,
          },
        });
        if (artifact.sourceKind !== "dwg")
          throw new ConversionFailure("DWG_INVALID_DXF");

        diagnostics.stage = "publication";
        signal.throwIfAborted();
        await link(output, input.outputPath);
        linked = true;
        result = { status: "ok", artifact, diagnostics };
      } catch (error) {
        result = failure(
          error instanceof ConversionFailure
            ? error.code
            : "DWG_CONVERSION_FAILED",
        );
      }
      try {
        if (scratch)
          await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        diagnostics.cleanupFailed = true;
        result = failure("DWG_CONVERSION_FAILED");
      }
      if (input.signal.aborted) result = failure("DWG_CANCELLED");
      else if (deadline.aborted) result = failure("DWG_TIMEOUT");
      if (linked && result.status === "error") {
        try {
          await unlink(input.outputPath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            diagnostics.cleanupFailed = true;
          }
        }
      }
      diagnostics.durationMs = Math.round(performance.now() - startedAt);
      return result;
    },
  };
}
