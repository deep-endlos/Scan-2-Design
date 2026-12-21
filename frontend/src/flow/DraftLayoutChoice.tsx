import { useState } from "react";
import { errorMessage, request } from "../api/client";
import { UploadStep } from "./UploadStep";
import { ScannerHandoff } from "./ScannerHandoff";

const options = [
  {
    mode: "draw",
    title: "Draw",
    description: "Start with a floor plan template",
    path: "M5 5H35V35H5ZM20 5V18H35M20 25V35",
  },
  {
    mode: "upload",
    title: "Upload",
    description: "Import a CAD drawing or image",
    path: "M5 25V35H35V25M20 28V5m-9 10 9-10 9 10",
  },
  {
    mode: "scan",
    title: "Scan",
    description: "Capture your entire home with iPhone or iPad",
    path: "M5 14V5H14M26 5H35V14M35 26V35H26M14 35H5V26M20 11L29 16V26L20 31L11 26V16ZM11 16L20 21L29 16M20 21V31",
  },
] as const;

export function DraftLayoutChoice({
  id,
  onSubmitted,
}: {
  id: string;
  onSubmitted: () => Promise<void>;
}) {
  const [mode, setMode] = useState<(typeof options)[number]["mode"]>("upload");
  const [starting, setStarting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string>();

  async function draw(starter: "rectangle" | "one-bedroom") {
    setStarting(true);
    setError(undefined);
    try {
      await request("startDrawing", { params: { id }, body: { starter } });
      await onSubmitted();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setStarting(false);
    }
  }

  return (
    <>
      <section
        className="panel layout-methods"
        aria-labelledby="layout-methods-title"
      >
        <h2 id="layout-methods-title">Create your layout</h2>
        <div className="layout-method-grid">
          {options.map((option) => (
            <button
              key={option.mode}
              type="button"
              aria-pressed={mode === option.mode}
              disabled={starting || uploading}
              onClick={() => setMode(option.mode)}
            >
              <svg
                viewBox="0 0 40 40"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <path d={option.path} />
              </svg>
              <span>
                <strong>{option.title}</strong>
                <small>{option.description}</small>
              </span>
            </button>
          ))}
        </div>
      </section>
      {mode === "upload" && (
        <UploadStep
          id={id}
          onSubmitted={onSubmitted}
          onBusyChange={setUploading}
        />
      )}
      {mode === "scan" && <ScannerHandoff id={id} />}
      {mode === "draw" && (
        <section className="panel">
          <h2>Choose a drawing template</h2>
          <div className="starter-options">
            <button
              type="button"
              disabled={starting}
              onClick={() => void draw("rectangle")}
            >
              Rectangle · 8 × 6 m
            </button>
            <button
              type="button"
              disabled={starting}
              onClick={() => void draw("one-bedroom")}
            >
              1 BHK · 8 × 6 m
            </button>
          </div>
          {starting && <p role="status">Creating your floor plan…</p>}
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
        </section>
      )}
    </>
  );
}
