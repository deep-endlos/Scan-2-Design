import { useEffect, useRef, useState } from "react";
import {
  MAX_SCAN_ASSET_BYTES,
  scanReadinessSchema,
  scanStatusSchema,
  scanUploadSchema,
  type ScanStatus,
} from "@scan-design/shared";
import { errorMessage, RequestError, scanRequest } from "../api/client";
import { projectPath } from "../pages/routes";

const ignored = { parse: () => undefined };

type State =
  | { step: "choose" }
  | { step: "confirm"; file: File }
  | { step: "working"; message: string }
  | { step: "review"; status: ScanStatus }
  | { step: "done" }
  | {
      step: "failed";
      message: string;
      issues: string[];
      /** Another unfinished scan that is holding the project. */
      blocking?: { file: File; scanId: string; replace: boolean };
    };

function detail(value: unknown, key: string): unknown {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

export function issueMessages(details: unknown) {
  const issues = detail(details, "issues");
  if (!Array.isArray(issues)) return [];
  return [
    ...new Set(
      issues.map((issue) =>
        typeof issue === "string" ? issue : String(detail(issue, "message")),
      ),
    ),
  ];
}

async function digest(bytes: ArrayBuffer) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Imports the JSON a RoomPlan capture exports, through the scan lifecycle. */
export function ScanImport({ id }: { id: string }) {
  const [state, setState] = useState<State>({ step: "choose" });
  const root = `/projects/${encodeURIComponent(id)}`;
  // The unpublished scan this component owns, discarded if it goes away.
  const pending = useRef<string | undefined>(undefined);

  const cancel = (scanId: string) =>
    scanRequest(`${root}/scans/${scanId}/cancel`, ignored, {});
  const discard = () => {
    const scanId = pending.current;
    pending.current = undefined;
    if (scanId) void cancel(scanId).catch(() => undefined);
  };
  useEffect(() => discard, [id]);

  const fail = (
    error: unknown,
    blocking?: { file: File; replace: boolean },
  ) => {
    const body = error instanceof RequestError ? error.body : undefined;
    const live = detail(body?.details, "liveScanId");
    setState({
      step: "failed",
      message: errorMessage(error),
      issues: issueMessages(body?.details),
      ...(blocking && typeof live === "string"
        ? { blocking: { ...blocking, scanId: live } }
        : {}),
    });
  };

  async function choose(file: File) {
    setState({ step: "working", message: "Checking the project…" });
    try {
      if (file.size > MAX_SCAN_ASSET_BYTES)
        throw new Error("The scan file is larger than 50 MB.");
      const ready = await scanRequest(
        `${root}/scan-readiness`,
        scanReadinessSchema,
      );
      if (ready.replacementRequired) setState({ step: "confirm", file });
      else await submit(file, false);
    } catch (error) {
      fail(error);
    }
  }

  async function submit(file: File, replace: boolean) {
    discard();
    setState({ step: "working", message: "Uploading the scan…" });
    try {
      const bytes = await file.arrayBuffer();
      const scanId = crypto.randomUUID();
      const scan = `${root}/scans/${scanId}`;
      const { expectedRevision } = await scanRequest(
        `${root}/scan-readiness`,
        scanReadinessSchema,
      );
      await scanRequest(`${scan}/intent`, ignored, {
        expectedRevision,
        confirmReplacement: replace,
      });
      pending.current = scanId;
      const upload = await scanRequest(
        `${scan}/assets/presign`,
        scanUploadSchema,
        {
          kind: "captured_structure_json",
          mediaType: "application/json",
          byteLength: bytes.byteLength,
          sha256: await digest(bytes),
        },
      );
      const stored = await fetch(upload.uploadUrl, {
        method: "PUT",
        headers: upload.headers,
        body: bytes,
      });
      if (!stored.ok) throw new Error("The upload failed. Try again.");
      await scanRequest(
        `${scan}/assets/${upload.assetId}/complete`,
        ignored,
        {},
      );
      await scanRequest(`${scan}/ingest-native`, ignored, {
        assetId: upload.assetId,
      });
      setState({ step: "working", message: "Building the floor plan…" });
      for (let attempt = 0; attempt < 120; attempt++) {
        const status = await scanRequest(scan, scanStatusSchema);
        if (status.status === "candidate_ready") {
          setState({ step: "review", status });
          return;
        }
        if (!["queued", "processing"].includes(status.status))
          throw new RequestError(
            422,
            status.error ?? {
              code: "JOB_FAILED",
              message: "The scan could not be processed.",
            },
          );
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      throw new Error("Processing is taking too long. Try again.");
    } catch (error) {
      discard();
      fail(error, { file, replace });
    }
  }

  async function publish(status: ScanStatus) {
    setState({ step: "working", message: "Applying the floor plan…" });
    pending.current = undefined;
    try {
      await scanRequest(`${root}/scans/${status.scanId}/publish`, ignored, {
        candidateId: status.candidate!.candidateId,
        expectedRevision: status.expectedRevision,
        confirmAssumptions: true,
      });
      setState({ step: "done" });
    } catch (error) {
      pending.current = status.scanId;
      discard();
      fail(error);
    }
  }

  const candidate =
    state.step === "review" ? state.status.candidate : undefined;

  return (
    <div className="scan-import">
      <h3>Import a scan file</h3>
      {(state.step === "choose" || state.step === "failed") && (
        <label>
          RoomPlan JSON export
          <input
            type="file"
            accept=".json,application/json"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void choose(file);
            }}
          />
        </label>
      )}
      {state.step === "confirm" && (
        <>
          <p className="notice">
            Importing this scan replaces your current layout and clears its
            design. The previous version stays in project history.
          </p>
          <div className="actions">
            <button type="button" onClick={() => setState({ step: "choose" })}>
              Keep current layout
            </button>
            <button type="button" onClick={() => void submit(state.file, true)}>
              Continue with import
            </button>
          </div>
        </>
      )}
      {state.step === "working" && <p role="status">{state.message}</p>}
      {state.step === "failed" && (
        <div className="notice error" role="alert">
          <p>{state.message}</p>
          {state.issues.length > 0 && (
            <ul>
              {state.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
          {state.blocking && (
            <button
              type="button"
              onClick={() => {
                const { file, scanId, replace } = state.blocking!;
                void cancel(scanId).then(() => submit(file, replace), fail);
              }}
            >
              Discard the other scan and import
            </button>
          )}
        </div>
      )}
      {candidate && state.step === "review" && (
        <>
          <p>
            Found {candidate.roomCount}{" "}
            {candidate.roomCount === 1 ? "room" : "rooms"} and{" "}
            {candidate.wallCount} walls, with a ceiling height of{" "}
            {(candidate.ceilingHeightMm / 1000).toFixed(2)} m.
          </p>
          <ul>
            {candidate.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
          <div className="actions">
            <button
              type="button"
              onClick={() => {
                discard();
                setState({ step: "choose" });
              }}
            >
              Discard
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => void publish(state.status)}
            >
              Use this floor plan
            </button>
          </div>
        </>
      )}
      {state.step === "done" && (
        <p role="status">
          Floor plan imported. <a href={projectPath(id)}>Open the project</a>
        </p>
      )}
    </div>
  );
}
