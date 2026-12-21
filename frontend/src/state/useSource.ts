import { useEffect, useState } from "react";
import type { ProjectDetails, SourceDetails } from "@scan-design/shared";
import { errorMessage, request } from "../api/client";

export function useSource(project: ProjectDetails, enabled: boolean) {
  const {
    id,
    currentSourceId: sourceId,
    currentJob: job,
    currentFloorplanVersionId,
  } = project;
  const inspection =
    job && job.kind !== "validate" && job.status === "done"
      ? `${job.id}:${job.attempts}`
      : "";
  // A version edit does not change the source. Calibration and source/page publication do.
  const stage = currentFloorplanVersionId ? "layout" : "source";
  const key = `${id}:${sourceId}:${stage}:${inspection}`;
  const [data, setData] = useState<{ key: string; source: SourceDetails }>();
  const [failure, setFailure] = useState<{ key: string; message: string }>();
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((value) => value + 1);
  const source =
    data &&
    (data.key === key || (stage === "layout" && data.source.id === sourceId))
      ? data.source
      : undefined;
  const expiresAt = source?.underlay?.expiresAt;

  useEffect(() => {
    if (!sourceId || !enabled || project.source!=="upload") return;
    const controller = new AbortController();
    setFailure(undefined);
    void request("getSource", {
      params: { id, sourceId },
      signal: controller.signal,
    })
      .then((source) => {
        if (!controller.signal.aborted) setData({ key, source });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setFailure({ key, message: errorMessage(error) });
      });
    return () => controller.abort();
  }, [id, sourceId, key, revision, enabled]);

  useEffect(() => {
    if (!enabled || !expiresAt) return;
    const remaining = () => Date.parse(expiresAt) - Date.now();
    const renew = () => {
      if (!document.hidden && remaining() < 10_000) refresh();
    };
    const timer = window.setTimeout(renew, Math.max(0, remaining() - 9000));
    document.addEventListener("visibilitychange", renew);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", renew);
    };
  }, [expiresAt, enabled]);

  return {
    source,
    error: failure?.key === key ? failure.message : undefined,
    refresh,
  };
}
