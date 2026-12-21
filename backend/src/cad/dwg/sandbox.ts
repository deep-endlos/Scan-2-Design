import { spawn } from "node:child_process";
import type { CadDwgFailureCode } from "@scan-design/shared";

export type SandboxOperation =
  "version" | "convert" | "legacy" | "normalize" | "verify";
const MAX_DIAGNOSTIC_BYTES = 32 * 1024;

export interface SandboxResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  failure?: CadDwgFailureCode;
}

export function runSandbox(
  executable: string,
  operation: SandboxOperation,
  cwd: string,
  signal: AbortSignal,
): Promise<SandboxResult> {
  return new Promise((resolve) => {
    const child = spawn(executable, [operation, String(process.pid)], {
      cwd,
      detached: true,
      env: {},
      stdio: ["ignore", "pipe", "pipe"],
    });
    let failure: CadDwgFailureCode | undefined;
    // Complex custom objects can each emit a diagnostic. Bound stderr
    // separately so a verbose converter cannot relax the stdout limit.
    let outputBytes = 0;
    let errorBytes = 0;
    const errorLimit = operation === "convert" || operation === "legacy"
      ? 2 * 1024 * 1024 : MAX_DIAGNOSTIC_BYTES;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];

    const stop = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH")
          child.kill("SIGKILL");
      }
    };
    const capture = (target: Buffer[]) => (chunk: Buffer) => {
      if (target === stderr) errorBytes += chunk.length;
      else outputBytes += chunk.length;
      if (outputBytes > MAX_DIAGNOSTIC_BYTES || errorBytes > errorLimit) {
        failure = "DWG_LIMIT_EXCEEDED";
        stop();
      } else {
        target.push(chunk);
      }
    };

    child.stdout.on("data", capture(stdout));
    child.stderr.on("data", capture(stderr));
    child.on("error", () => {
      failure = "DWG_PROVIDER_UNAVAILABLE";
    });
    child.on("close", (code, terminationSignal) => {
      signal.removeEventListener("abort", stop);
      resolve({
        code,
        signal: terminationSignal,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        failure,
      });
    });
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
}
