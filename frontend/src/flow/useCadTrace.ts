import { useEffect, useState } from "react";
import type { CadStoredEvidence } from "@scan-design/shared";
import { errorMessage, request } from "../api/client";

export function useCadTrace(
  projectId: string,
  sourceId: string,
  originVersionId: string,
) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<
    { trace: CadStoredEvidence } | { error: string }
  >();
  useEffect(() => {
    if (!originVersionId) return;
    const abort = new AbortController();
    request("getCadExtractionTrace", {
      params: { id: projectId, sourceId, floorplanVersionId: originVersionId },
      signal: abort.signal,
    })
      .then((trace) => {
        if (!abort.signal.aborted) setState({ trace });
      })
      .catch((error: unknown) => {
        if (!abort.signal.aborted) setState({ error: errorMessage(error) });
      });
    return () => abort.abort();
  }, [originVersionId, projectId, sourceId, attempt]);
  function retry() {
    setState(undefined);
    setAttempt((value) => value + 1);
  }
  return { state, retry };
}
