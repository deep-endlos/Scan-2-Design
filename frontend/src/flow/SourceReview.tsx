import { useEffect, useState } from "react";
import type {
  CalibrateSourceRequest,
  LayerPreview,
  NormalizeSourceRequest,
  SourceDetails,
} from "@scan-design/shared";
import { errorMessage, request } from "../api/client";
import { DxfLayerPicker, RasterCalibration } from "../editor2d";

interface ReviewProps {
  source: SourceDetails;
  busy: boolean;
  normalize: (body: NormalizeSourceRequest) => void;
  selectPage: (page: number) => void;
  calibrate: (body: CalibrateSourceRequest) => void;
  renewUnderlay: () => void;
}

function DxfReview({ source, busy, normalize }: ReviewProps) {
  const [preview, setPreview] = useState<LayerPreview>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const { projectId: id, id: sourceId } = source;
  useEffect(() => {
    const controller = new AbortController();
    void request("getLayerPreview", {
      params: { id, sourceId },
      signal: controller.signal,
    })
      .then(setPreview)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(error));
      });
    return () => controller.abort();
  }, [id, sourceId, attempt]);

  return (
    <>
      <p>
        Confirm the drawing units and layer roles before extracting walls and
        openings.
      </p>
      {error && (
        <div className="notice" role="status">
          {error}{" "}
          <button
            type="button"
            onClick={() => {
              setError(undefined);
              setAttempt(attempt + 1);
            }}
          >
            Retry layer preview
          </button>
        </div>
      )}
      {source.dxfInfo && (
        <DxfLayerPicker
          info={source.dxfInfo}
          {...(preview ? { preview } : {})}
          onNormalize={normalize}
          busy={busy}
        />
      )}
    </>
  );
}

export function SourceReview(props: ReviewProps) {
  const { source, busy, selectPage, calibrate, renewUnderlay } = props;
  const page = source.raster?.derivedFromPdfPage;
  const [selectedPage, setSelectedPage] = useState(page ?? 1);

  return (
    <section className="panel" aria-labelledby="source-heading">
      <h2 id="source-heading">Review {source.kind.toUpperCase()} source</h2>
      <p className="file-name">{source.originalName}</p>
      {source.kind === "dxf" ? (
        <DxfReview {...props} />
      ) : (
        <>
          <p>
            Set the scale using a known distance on the drawing. You’ll trace
            the walls on the next screen.
          </p>
          {source.pdf && (
            <form
              className="actions page-picker"
              onSubmit={(event) => {
                event.preventDefault();
                selectPage(selectedPage);
              }}
            >
              <label>
                PDF page
                <select
                  disabled={busy}
                  value={selectedPage}
                  onChange={(event) =>
                    setSelectedPage(Number(event.target.value))
                  }
                >
                  {Array.from(
                    { length: source.pdf.pageCount },
                    (_, index) => index + 1,
                  ).map((number) => (
                    <option key={number} value={number}>
                      Page {number}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" disabled={busy || selectedPage === page}>
                Render page
              </button>
              {page && (
                <span role="status">
                  Showing page {page} of {source.pdf.pageCount}
                </span>
              )}
            </form>
          )}
          {source.raster && source.underlay ? (
            <RasterCalibration
              raster={source.raster}
              underlayUrl={source.underlay.url}
              onCalibrate={calibrate}
              busy={busy}
            />
          ) : (
            <p role="status">Waiting for the floor plan preview…</p>
          )}
          <button type="button" disabled={busy} onClick={renewUnderlay}>
            Refresh preview link
          </button>
        </>
      )}
    </section>
  );
}
