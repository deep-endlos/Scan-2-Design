import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  lstat,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { performance } from "node:perf_hooks";
import { isDeepStrictEqual, promisify } from "node:util";
import {
  CAD_DXF_MAX_BYTES,
  CAD_ENGINE_REQUEST_MAX_BYTES,
  CAD_ENGINE_RESPONSE_MAX_BYTES,
  cadEngineRequestSchema,
  cadEngineResponseSchema,
  cadPublicationEngineResponseSchema,
  parseFloorplanDocument,
  type CadArtifactIdentity,
  type CadDwgConverter,
  type CadEngineRequest,
  type ErrorCode,
  type JobAttempt,
  type WorkerResult,
} from "@scan-design/shared";
import { normalizeDxfArtifact } from "../../cad/dwg/index.js";
import { SourceProcessingError } from "./error.js";
import { CAD_V3_ENGINE_VERSION, cadV3ConfigSha256 } from "./cad-v3-config.js";

const LIMITER = "/usr/bin/prlimit";
const DEADLINE_MS = 30_000;
interface Limits {
  prlimit: string[];
  deadlineMs: number;
}
const ENGINE_LIMITS: Limits = {
  prlimit: [
    "--as=1610612736",
    "--cpu=20:21",
    "--fsize=9437184",
    "--nofile=64",
    "--core=0",
  ],
  deadlineMs: DEADLINE_MS,
};
// One 1920 px detector tile needs about 11 s of CPU and 1.3 GB; a page is at most four tiles.
const VISION_LIMITS: Limits = {
  prlimit: [
    "--as=3221225472",
    "--cpu=300:301",
    "--fsize=9437184",
    "--nofile=64",
    "--core=0",
  ],
  deadlineMs: 180_000,
};
const HINTS_MAX_BYTES = 4 * 1024 * 1024;
const GRACE_MS = 750;
const ENGINE_ERRORS = {
  INVALID_REQUEST: "INVALID_REQUEST",
  ARTIFACT_MISMATCH: "UPLOAD_FAILED",
  DXF_PARSE_FAILED: "DXF_PARSE_FAILED",
  UNSUPPORTED_FORMAT: "UNSUPPORTED_FORMAT",
  LIMIT_EXCEEDED: "DXF_ENTITY_LIMIT_EXCEEDED",
  CANCELLED: "JOB_FAILED",
  ENGINE_FAILURE: "JOB_FAILED",
  NOT_IMPLEMENTED: "NOT_IMPLEMENTED",
} as const satisfies Record<string, ErrorCode>;

export interface CadRuntime {
  converter?: CadDwgConverter;
  python: string;
  scratch: string;
  v3?: boolean;
  // Optional ONNX plan detector. Its hints corroborate CAD V3 evidence; they never add geometry.
  vision?: { model: string; threads: number };
}

export type CadTiming = (
  stage: "subprocess_spawn" | "inspect" | "extract" | "detect",
  elapsedMs: number,
) => void;

export async function checkCadRuntime(runtime: CadRuntime) {
  if (
    process.platform !== "linux" ||
    !isAbsolute(runtime.python) ||
    !isAbsolute(runtime.scratch)
  )
    throw new Error(
      "CAD requires Linux and absolute interpreter and scratch paths.",
    );
  if (runtime.vision && !isAbsolute(runtime.vision.model))
    throw new Error("The CAD vision model requires an absolute path.");
  await Promise.all([
    access(LIMITER),
    access(runtime.python),
    access(runtime.scratch),
    ...(runtime.vision ? [access(runtime.vision.model)] : []),
  ]);
  if (!runtime.v3) return;
  const directory = await mkdtemp(join(runtime.scratch, "sd-cad-check-"));
  try {
    const { stdout } = await promisify(execFile)(
      LIMITER,
      [
        "--as=1610612736",
        "--cpu=5",
        "--",
        runtime.python,
        "-I",
        "-m",
        "cad_engine",
        "--v3-config",
      ],
      {
        cwd: directory,
        timeout: 10_000,
        maxBuffer: 4096,
        env: {
          HOME: directory,
          XDG_CACHE_HOME: directory,
          XDG_CONFIG_HOME: directory,
          OPENBLAS_NUM_THREADS: "1",
          OMP_NUM_THREADS: "1",
          LANG: "C.UTF-8",
        },
      },
    );
    if (stdout.trim() !== cadV3ConfigSha256({}))
      throw new Error(
        "The CAD V3 runtime configuration digest does not match.",
      );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function execute(
  runtime: CadRuntime,
  directory: string,
  args: string[],
  signal: AbortSignal,
  timing?: CadTiming,
  limits: Limits = ENGINE_LIMITS,
) {
  signal.throwIfAborted();
  return new Promise<number>((resolve, reject) => {
    const started = performance.now();
    const child = spawn(
      LIMITER,
      [
        ...limits.prlimit,
        "--",
        runtime.python,
        "-I",
        "-m",
        "cad_engine",
        ...args,
      ],
      {
        cwd: directory,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          HOME: directory,
          XDG_CACHE_HOME: directory,
          TMPDIR: directory,
          OPENBLAS_NUM_THREADS: "1",
          OMP_NUM_THREADS: "1",
          LANG: "C.UTF-8",
        },
      },
    );
    child.once("spawn", () =>
      timing?.("subprocess_spawn", Math.round(performance.now() - started)),
    );
    let failure: SourceProcessingError | undefined;
    let escalation: NodeJS.Timeout | undefined;
    let diagnostics = 0;
    let finished = false;
    const killGroup = (kind: NodeJS.Signals) => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, kind);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    };
    function terminate(error: SourceProcessingError) {
      if (failure || finished) return;
      failure = error;
      killGroup("SIGTERM");
      escalation = setTimeout(() => killGroup("SIGKILL"), GRACE_MS);
    }
    const abort = () =>
      terminate(
        new SourceProcessingError(
          "JOB_FAILED",
          "CAD processing was interrupted.",
        ),
      );
    const deadline = setTimeout(
      () =>
        terminate(
          new SourceProcessingError("JOB_TIMEOUT", "CAD processing timed out."),
        ),
      limits.deadlineMs,
    );
    child.stdout.on("data", () =>
      terminate(
        new SourceProcessingError(
          "JOB_FAILED",
          "The CAD engine wrote unexpected output.",
        ),
      ),
    );
    child.stderr.on("data", (chunk: Buffer) => {
      diagnostics += chunk.length;
      if (diagnostics > 32 * 1024)
        terminate(
          new SourceProcessingError(
            "JOB_FAILED",
            "CAD engine diagnostics exceeded the limit.",
          ),
        );
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    child.once("error", () =>
      terminate(
        new SourceProcessingError(
          "JOB_FAILED",
          "The CAD engine could not start.",
        ),
      ),
    );
    child.once("close", (code, exitSignal) => {
      finished = true;
      clearTimeout(deadline);
      clearTimeout(escalation);
      signal.removeEventListener("abort", abort);
      if (failure) {
        killGroup("SIGKILL");
        reject(failure);
      } else if (exitSignal === "SIGXCPU") {
        reject(
          new SourceProcessingError(
            "JOB_TIMEOUT",
            "CAD processing exceeded its CPU time budget.",
          ),
        );
      } else if (exitSignal === "SIGXFSZ") {
        reject(
          new SourceProcessingError(
            "DXF_ENTITY_LIMIT_EXCEEDED",
            "CAD engine output exceeded the byte limit.",
          ),
        );
      } else if (code === null) {
        reject(
          new SourceProcessingError(
            "JOB_FAILED",
            "The CAD engine stopped unexpectedly.",
          ),
        );
      } else {
        resolve(code);
      }
    });
  });
}

async function invoke(
  runtime: CadRuntime,
  directory: string,
  inputPath: string,
  request: CadEngineRequest,
  signal: AbortSignal,
  mode: "v2" | "repair" | "v3" = "v2",
  timing?: CadTiming,
  hintsPath?: string,
) {
  const body = JSON.stringify(cadEngineRequestSchema.parse(request));
  if (Buffer.byteLength(body) > CAD_ENGINE_REQUEST_MAX_BYTES)
    throw new SourceProcessingError(
      "INVALID_REQUEST",
      "CAD choices exceed the request byte limit.",
    );
  const requestPath = join(directory, request.operation + ".request.json");
  const outputPath = join(directory, request.operation + ".result.json");
  await writeFile(requestPath, body, { mode: 0o600, flag: "wx" });
  const started = performance.now();
  let code: number;
  try {
    code = await execute(
      runtime,
      directory,
      [
        request.operation,
        inputPath,
        "--request",
        requestPath,
        "--output",
        outputPath,
        ...(mode === "v3"
          ? ["--v3", ...(hintsPath ? ["--hints", hintsPath] : [])]
          : mode === "repair"
            ? ["--editable-draft"]
            : []),
      ],
      signal,
      timing,
    );
  } finally {
    timing?.(request.operation, Math.round(performance.now() - started));
  }
  signal.throwIfAborted();
  const stat = await lstat(outputPath).catch(() => null);
  if (!stat)
    throw new SourceProcessingError(
      "JOB_FAILED",
      "The CAD engine could not write its result. Retry this job.",
    );
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > CAD_ENGINE_RESPONSE_MAX_BYTES
  )
    throw new SourceProcessingError(
      mode === "v3" ? "CAD_V3_INVALID_PUBLICATION" : "JOB_FAILED",
      "The CAD engine did not return a bounded result.",
    );
  let decoded: unknown;
  try {
    decoded = JSON.parse(await readFile(outputPath, "utf8"));
  } catch {
    throw new SourceProcessingError(
      mode === "v3" ? "CAD_V3_INVALID_PUBLICATION" : "JOB_FAILED",
      "The CAD engine returned unreadable output.",
    );
  }
  const response = cadPublicationEngineResponseSchema.safeParse(decoded);
  if (!response.success)
    throw new SourceProcessingError(
      mode === "v3" ? "CAD_V3_INVALID_PUBLICATION" : "JOB_FAILED",
      "The CAD engine returned an invalid result.",
    );
  if (
    response.data.operation !== request.operation ||
    !isDeepStrictEqual(response.data.context, request.context)
  )
    throw new SourceProcessingError(
      mode === "v3" ? "CAD_V3_LINEAGE_MISMATCH" : "JOB_FAILED",
      "The CAD engine returned a result for a different request.",
    );
  if (response.data.status === "error") {
    const { code: error } = response.data.error;
    const expected =
      error === "CANCELLED"
        ? 130
        : error === "INVALID_REQUEST" || error === "ARTIFACT_MISMATCH"
          ? 2
          : 1;
    if (code !== expected)
      throw new SourceProcessingError(
        "JOB_FAILED",
        "The CAD engine exit status conflicts with its result.",
      );
    throw new SourceProcessingError(
      ENGINE_ERRORS[error],
      "The CAD engine could not process this drawing.",
    );
  }
  if (code !== 0)
    throw new SourceProcessingError(
      "JOB_FAILED",
      "The CAD engine exit status conflicts with its result.",
    );
  const evidence =
    "trace" in response.data
      ? response.data.trace
      : "reviewEvidence" in response.data
        ? response.data.reviewEvidence
        : undefined;
  if (mode === "v3") {
    if (
      !evidence ||
      request.operation !== "extract" ||
      response.data.engineVersion !== CAD_V3_ENGINE_VERSION
    )
      throw new SourceProcessingError(
        "CAD_V3_INVALID_PUBLICATION",
        "The selected CAD V3 engine returned an incompatible result.",
      );
    if (
      !isDeepStrictEqual(evidence.overrides, request.overrides) ||
      evidence.configSha256 !== cadV3ConfigSha256(request.overrides)
    )
      throw new SourceProcessingError(
        "CAD_V3_LINEAGE_MISMATCH",
        "The CAD V3 result does not match the requested extraction configuration.",
      );
  } else if (evidence) {
    throw new SourceProcessingError("JOB_FAILED", "Expected a CAD V2 result.");
  }
  return response.data;
}

/**
 * Run the optional plan detector for an extraction request. Detection only assists, so any
 * failure other than cancellation yields no hints and extraction proceeds unchanged.
 * Returns the path of hints made for this exact artifact, or undefined.
 */
export async function detectHints(
  runtime: CadRuntime,
  directory: string,
  inputPath: string,
  request: CadEngineRequest,
  signal: AbortSignal,
  timing?: CadTiming,
): Promise<string | undefined> {
  const vision = runtime.vision;
  if (!vision || request.operation !== "extract") return undefined;
  const requestPath = join(directory, "detect.request.json");
  const outputPath = join(directory, "detect.result.json");
  const started = performance.now();
  try {
    await writeFile(
      requestPath,
      JSON.stringify(cadEngineRequestSchema.parse(request)),
      { mode: 0o600, flag: "wx" },
    );
    const code = await execute(
      runtime,
      directory,
      [
        "detect",
        inputPath,
        "--request",
        requestPath,
        "--output",
        outputPath,
        "--model",
        vision.model,
        "--threads",
        String(vision.threads),
      ],
      signal,
      undefined,
      VISION_LIMITS,
    );
    signal.throwIfAborted();
    const stat = await lstat(outputPath);
    if (
      code !== 0 ||
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size > HINTS_MAX_BYTES
    )
      return undefined;
    const value = JSON.parse(await readFile(outputPath, "utf8")) as unknown;
    const ok =
      typeof value === "object" &&
      value !== null &&
      "operation" in value &&
      value.operation === "detect" &&
      "status" in value &&
      value.status === "ok" &&
      "sourceSha256" in value &&
      value.sourceSha256 === request.context.artifact.sha256;
    return ok ? outputPath : undefined;
  } catch (error) {
    if (signal.aborted) throw error;
    return undefined;
  } finally {
    timing?.("detect", Math.round(performance.now() - started));
  }
}

export type CadInput =
  | { bytes: Uint8Array; normalizeSha256: string }
  | {
      bytes: Uint8Array;
      artifact: CadArtifactIdentity;
    }
  | {
      bytes: Uint8Array;
      qualification: {
        converter: CadDwgConverter;
        original: { sha256: string; sizeBytes: number; revision: string };
      };
    };

// The qualification caller is server-side. The upload route cannot supply a converter.
export async function withCadArtifact<T>(
  runtime: CadRuntime,
  input: CadInput,
  signal: AbortSignal,
  use: (artifact: CadArtifactIdentity, path: string) => Promise<T>,
) {
  const directory = await mkdtemp(join(runtime.scratch, "sd-cad-"));
  try {
    signal.throwIfAborted();
    const dxf = join(directory, "verified.dxf");
    if ("artifact" in input) {
      await writeFile(dxf, input.bytes, { mode: 0o400, flag: "wx" });
      return await use(input.artifact, dxf);
    }
    if ("normalizeSha256" in input) {
      const bytes = Buffer.from(
        input.bytes.buffer,
        input.bytes.byteOffset,
        input.bytes.byteLength,
      );
      const source = bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191]))
        ? bytes.subarray(3)
        : bytes;
      await writeFile(join(directory, "input.dxf"), source, {
        mode: 0o400,
        flag: "wx",
      });
      const artifact = await normalizeDxfArtifact(
        directory,
        input.normalizeSha256,
        signal,
      );
      if (!artifact)
        throw new SourceProcessingError(
          "DXF_PARSE_FAILED",
          "Unable to verify this DXF. Check the original for damaged records or external references.",
        );
      return await use(artifact, join(directory, "derived.dxf"));
    }
    const originalPath = join(directory, "original.dwg");
    const { converter, original } = input.qualification;
    await writeFile(originalPath, input.bytes, { mode: 0o400, flag: "wx" });
    const result = await converter.convert({
      inputPath: originalPath,
      outputPath: dxf,
      original,
      signal,
    });
    signal.throwIfAborted();
    if (result.status === "error")
      throw new SourceProcessingError(
        result.code,
        `The local DWG reader could not verify this drawing (${result.code}).`,
      );
    const artifact = result.artifact;
    const stat = await lstat(dxf);
    if (
      !stat.isFile() ||
      stat.size !== artifact.sizeBytes ||
      stat.size > CAD_DXF_MAX_BYTES ||
      artifact.conversion.originalSha256 !== original.sha256 ||
      artifact.conversion.originalRevision !== original.revision ||
      createHash("sha256")
        .update(await readFile(dxf))
        .digest("hex") !== artifact.sha256
    )
      throw new SourceProcessingError(
        "UPLOAD_FAILED",
        "The verified CAD derivative does not match its provenance.",
      );
    return await use(artifact, dxf);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function processCad(
  runtime: CadRuntime,
  attempt: JobAttempt,
  input: CadInput,
  signal: AbortSignal,
  progress: (value: number) => Promise<void>,
  retainDerivative?: (
    artifact: CadArtifactIdentity,
    path: string,
  ) => Promise<void>,
  timing?: CadTiming,
): Promise<Extract<WorkerResult, { kind: "cad-process" }>> {
  const { payload } = attempt;
  if (payload.kind !== "cad-process") throw new Error("CAD job required.");
  return withCadArtifact(runtime, input, signal, async (artifact, path) => {
    if (artifact.conversion && !("artifact" in input)) {
      if (!retainDerivative)
        throw new Error("DWG qualification requires derivative retention.");
      await retainDerivative(artifact, path);
    }
    const {
      projectId,
      sourceId,
      jobId,
      baseVersion,
      overrides,
      editableDraft,
      engine,
    } = payload;
    const context = {
      projectId,
      sourceId,
      jobId,
      attempt: attempt.attempt,
      baseVersion,
      artifact,
    };
    const review = ({
      inspection,
      reasons,
    }: Extract<
      ReturnType<typeof cadEngineResponseSchema.parse>,
      { status: "review_required" }
    >) =>
      ({
        kind: "cad-process",
        outcome: {
          status: "review_required",
          inspection,
          reasons,
          ...(overrides ? { overrides } : {}),
        },
      }) as const;
    if (engine === "v3") {
      if (!runtime.v3 || editableDraft)
        throw new SourceProcessingError(
          "SOURCE_NOT_READY",
          "CAD V3 requires the opted-in worker and a verified DXF.",
        );
      const request: CadEngineRequest = {
        schemaVersion: 1,
        operation: "extract",
        context,
        overrides: overrides ?? {},
      };
      const hints = await detectHints(
        runtime,
        dirname(path),
        path,
        request,
        signal,
        timing,
      );
      await progress(45);
      const publication = await invoke(
        runtime,
        dirname(path),
        path,
        request,
        signal,
        "v3",
        timing,
        hints,
      );
      signal.throwIfAborted();
      if (!("trace" in publication || "reviewEvidence" in publication))
        throw new SourceProcessingError(
          "CAD_V3_INVALID_PUBLICATION",
          "Expected CAD V3 evidence.",
        );
      return { kind: "cad-process", publication };
    }
    if (!overrides) {
      const inspection = await invoke(
        runtime,
        dirname(path),
        path,
        { schemaVersion: 1, operation: "inspect", context },
        signal,
        "v2",
        timing,
      );
      if (
        inspection.status === "review_required" &&
        !("reviewEvidence" in inspection)
      )
        return review(inspection);
    }
    await progress(45);
    const result = await invoke(
      runtime,
      dirname(path),
      path,
      {
        schemaVersion: 1,
        operation: "extract",
        context,
        overrides: overrides ?? {},
      },
      signal,
      editableDraft ? "repair" : "v2",
      timing,
    );
    signal.throwIfAborted();
    if (result.status === "review_required" && !("reviewEvidence" in result))
      return review(result);
    if (
      !("document" in result) ||
      (overrides?.unit &&
        result.registration.measurement.unit !== overrides.unit)
    )
      throw new SourceProcessingError(
        "JOB_FAILED",
        "CAD extraction returned a different operation or scale.",
      );
    const parsed = parseFloorplanDocument(result.document);
    if (!parsed.success)
      throw new SourceProcessingError(
        parsed.error.code,
        "Extracted geometry failed the floorplan contract.",
      );
    if (!parsed.data.levels[0]?.walls.length)
      throw new SourceProcessingError(
        "JOB_FAILED",
        "CAD extraction returned no editable walls.",
      );
    return {
      kind: "cad-process",
      floorplan: { document: parsed.data, createdBy: "system" },
      registration: result.registration,
      ...(editableDraft ||
      result.diagnostics.some(({ code }) => code === "INCOMPLETE_TOPOLOGY")
        ? { importedForRepair: true as const }
        : {}),
    };
  });
}
