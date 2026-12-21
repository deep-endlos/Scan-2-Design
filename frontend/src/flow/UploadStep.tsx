import { useEffect, useRef, useState, type DragEvent } from "react";
import { idSchema } from "@scan-design/shared";
import { errorMessage, request, RequestError } from "../api/client";
import { checkFile, putUpload, uploadLimit } from "../api/upload";

type Stage = "preparing" | "uploading" | "submitting";
const limitLabel = Math.round(uploadLimit / 1024 / 1024);

function readPending(key: string) {
  try {
    return idSchema.safeParse(sessionStorage.getItem(key)).data;
  } catch {
    return undefined;
  }
}

function recordPending(key: string, sourceId: string | null) {
  try {
    if (sourceId) sessionStorage.setItem(key, sourceId);
    else sessionStorage.removeItem(key);
  } catch {
    // A fresh file selection remains available if session storage is disabled.
  }
}

export function UploadStep({
  id,
  onSubmitted,
  onBusyChange,
}: {
  id: string;
  onSubmitted: () => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
}) {
  const key = `scan-design:upload:${id}`;
  const [file, setFile] = useState<File>();
  const [phase, setPhase] = useState<Stage>();
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [pending, setPending] = useState(() => readPending(key));
  const [dragging, setDragging] = useState(false);
  const running = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => running.current?.abort(), []);
  useEffect(() => {
    onBusyChange?.(!!phase);
  }, [phase, onBusyChange]);

  function select(next: File | undefined) {
    if (!next || running.current) return;
    setMessage(undefined);
    setError(undefined);
    try {
      checkFile(next);
      setFile(next);
    } catch (error) {
      setFile(undefined);
      setError(errorMessage(error));
    }
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length !== 1) {
      setError("Choose one floor plan file.");
      return;
    }
    select(event.dataTransfer.files[0]);
  }

  async function upload(resumeId?: string) {
    if (running.current || (!resumeId && !file)) return;
    const controller = new AbortController();
    const { signal } = controller;
    running.current = controller;
    setError(undefined);
    setMessage(undefined);
    setProgress(undefined);
    let sourceId = resumeId;
    try {
      if (!sourceId && file) {
        setPhase("preparing");
        const reservation = await request("presignSource", {
          params: { id },
          body: checkFile(file),
          signal,
        });
        setPhase("uploading");
        await putUpload(reservation, file, signal, setProgress);
        sourceId = reservation.sourceId;
        recordPending(key, sourceId);
        setPending(sourceId);
      }
      if (!sourceId) return;
      setPhase("submitting");
      await request("completeSource", { params: { id, sourceId }, signal });
      recordPending(key, null);
      setPending(undefined);
      await onSubmitted();
    } catch (error) {
      if (signal.aborted) {
        setMessage("Upload canceled. You can upload the selected file again.");
        return;
      }
      if (
        error instanceof RequestError &&
        [400, 403, 404, 409, 413, 415, 422].includes(error.status)
      ) {
        recordPending(key, null);
        setPending(undefined);
      }
      setError(errorMessage(error));
      if (sourceId) void onSubmitted();
    } finally {
      running.current = undefined;
      setPhase(undefined);
    }
  }

  return (
    <section className="panel upload-panel" aria-labelledby="upload-heading">
      <h2 id="upload-heading">Upload a floor plan</h2>
      <p>
        Upload a single floor in model space as an ASCII DXF. We check the
        scale, wall outlines and enclosed rooms before opening a preview. If
        recognition is incomplete, repair the draft or trace over the original
        CAD drawing. Images and PDFs open for calibrated tracing.
      </p>
      <details className="notice">
        <summary>CAD requirements and drawing examples</summary>
        <ol>
          <li>
            Keep one floor plan in model space, drawn at real size with the
            units set (mm, cm, m, inches or feet). Bind external references.
            Save as ASCII DXF.
          </li>
          <li>
            Put walls on a layer called <strong>WALLS</strong> and windows on a
            layer called <strong>WINDOWS</strong>.
          </li>
          <li>
            Use straight, axis-aligned walls. Draw each wall as a closed
            outline, 75–400 mm thick, with no gaps at the corners.
          </li>
          <li>
            Draw a swing arc on every door. Fill each window gap with two to
            four parallel lines.
          </li>
          <li>
            Write a name inside every room. Put the room size on a separate
            line.
          </li>
          <li>
            Delete furniture, fittings, plot lines, title blocks and other
            floors from your copy.
          </li>
        </ol>
        <p>
          Sliding doors and open archways need to be added in 2D after import.
          Check the model against your drawing before designing with it.
        </p>
      </details>
      <div
        className={dragging ? "drop-area dragging" : "drop-area"}
        onDragOver={(event) => {
          event.preventDefault();
          if (!phase) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
      >
        <span className="upload-icon" aria-hidden="true">
          ↑
        </span>
        <strong>Drop your floor plan here</strong>
        <span id="upload-formats">
          ASCII DXF, PDF, JPG or PNG · up to {limitLabel} MB
        </span>
        <label className="file-field">
          <span className="visually-hidden">Choose a floor plan file</span>
          <input
            type="file"
            accept=".dxf,.pdf,.jpg,.jpeg,.png"
            aria-describedby="upload-formats"
            disabled={!!phase}
            onChange={(event) => select(event.currentTarget.files?.[0])}
          />
        </label>
        {file && <span className="file-name">{file.name}</span>}
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {phase && (
        <div className="progress-area">
          <span role="status">
            {phase === "preparing"
              ? "Preparing the upload…"
              : phase === "submitting"
                ? "Verifying the uploaded file…"
                : progress === undefined
                  ? "Uploading…"
                  : `Uploading · ${progress}%`}
          </span>
          <progress
            max={100}
            value={phase === "uploading" ? progress : undefined}
            aria-label="Floor plan upload"
          />
        </div>
      )}
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={!file || !!phase}
          onClick={() => void upload()}
        >
          Upload floor plan
        </button>
        {phase && phase !== "submitting" && (
          <button type="button" onClick={() => running.current?.abort()}>
            Cancel upload
          </button>
        )}
        {pending && !phase && (
          <button type="button" onClick={() => void upload(pending)}>
            Finish previous upload
          </button>
        )}
      </div>
    </section>
  );
}
