import { spawn } from "node:child_process";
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
import { isDeepStrictEqual } from "node:util";
import {
  CAD_DXF_MAX_BYTES,
  CAD_ENGINE_REQUEST_MAX_BYTES,
  CAD_ENGINE_RESPONSE_MAX_BYTES,
  cadEngineRequestSchema,
  cadEngineResponseSchema,
  parseFloorplanDocument,
  type CadArtifactIdentity,
  type CadDwgConverter,
  type CadEngineRequest,
  type ErrorCode,
  type JobAttempt,
  type WorkerResult,
} from "@scan-design/shared";
import { SourceProcessingError } from "./error.js";

const LIMITER = "/usr/bin/prlimit";
const DEADLINE_MS = 30_000;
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
  python: string;
  scratch: string;
}

export type CadTiming = (
  stage: "subprocess_spawn" | "inspect" | "extract",
  elapsedMs: number,
) => void;

export async function checkCadRuntime(runtime: CadRuntime) {
  if (
    process.platform !== "linux" ||
    !isAbsolute(runtime.python) ||
    !isAbsolute(runtime.scratch)
  )
    throw new Error(
      "CAD V2 requires Linux and absolute interpreter and scratch paths.",
    );
  await Promise.all([
    access(LIMITER),
    access(runtime.python),
    access(runtime.scratch),
  ]);
}

function execute(
  runtime: CadRuntime,
  directory: string,
  args: string[],
  signal: AbortSignal,
  timing?: CadTiming,
) {
  signal.throwIfAborted();
  return new Promise<number>((resolve, reject) => {
    const started = performance.now();
    const child = spawn(
      LIMITER,
      [
        "--as=1610612736",
        "--cpu=20:21",
        "--fsize=9437184",
        "--nofile=64",
        "--core=0",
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
      DEADLINE_MS,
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
  editableDraft = false,
  timing?: CadTiming,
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
        ...(editableDraft ? ["--editable-draft"] : []),
      ],
      signal,
      timing,
    );
  } finally {
    timing?.(request.operation, Math.round(performance.now() - started));
  }
  signal.throwIfAborted();
  const stat = await lstat(outputPath).catch(() => null);
  if (
    !stat?.isFile() ||
    stat.nlink !== 1 ||
    stat.size > CAD_ENGINE_RESPONSE_MAX_BYTES
  )
    throw new SourceProcessingError(
      "JOB_FAILED",
      "The CAD engine did not return a bounded result.",
    );
  let decoded: unknown;
  try {
    decoded = JSON.parse(await readFile(outputPath, "utf8"));
  } catch {
    throw new SourceProcessingError(
      "JOB_FAILED",
      "The CAD engine returned unreadable output.",
    );
  }
  const response = cadEngineResponseSchema.safeParse(decoded);
  if (
    !response.success ||
    response.data.operation !== request.operation ||
    !isDeepStrictEqual(response.data.context, request.context)
  )
    throw new SourceProcessingError(
      "JOB_FAILED",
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
  return response.data;
}

type NativeArtifact = Extract<CadArtifactIdentity, { sourceKind: "dxf" }>;
export type CadInput =
  | {
      bytes: Uint8Array;
      artifact: NativeArtifact;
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
      throw new SourceProcessingError("JOB_FAILED", result.code);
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
    artifact: Extract<CadArtifactIdentity, { sourceKind: "dwg" }>,
    path: string,
  ) => Promise<void>,
  timing?: CadTiming,
): Promise<Extract<WorkerResult, { kind: "cad-process" }>> {
  const { payload } = attempt;
  if (payload.kind !== "cad-process") throw new Error("CAD job required.");
  return withCadArtifact(runtime, input, signal, async (artifact, path) => {
    if (artifact.sourceKind === "dwg") {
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
    if (!overrides) {
      const inspection = await invoke(
        runtime,
        dirname(path),
        path,
        { schemaVersion: 1, operation: "inspect", context },
        signal,
        false,
        timing,
      );
      if (inspection.status === "review_required") return review(inspection);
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
      editableDraft,
      timing,
    );
    signal.throwIfAborted();
    if (result.status === "review_required") return review(result);
    if (
      result.operation !== "extract" ||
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
