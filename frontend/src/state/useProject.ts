import { useCallback, useEffect, useRef, useState } from "react";
import {
  projectEventSchema,
  type FloorplanVersion,
  type ProjectEvent,
  type ProjectDetails,
} from "@scan-design/shared";
import {
  errorMessage,
  projectEventsUrl,
  request,
  RequestError,
} from "../api/client";
import { activeJob } from "../flow/status";
import { accountCredentials } from "../api/nestlike";

interface Snapshot {
  project: ProjectDetails;
  version?: FloorplanVersion;
}

const eventTypes = [
  "status.changed",
  "job.progress",
  "job.done",
  "job.failed",
] as const;

function useProjectEvents(
  id: string,
  enabled: boolean,
  onEvent: (event?: ProjectEvent) => void,
) {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let stream: EventSource;
    let reconnect: number | undefined;
    let backoff = 1000;
    const onMessage = (message: MessageEvent<string>) => {
      try {
        const parsed = projectEventSchema.safeParse(JSON.parse(message.data));
        if (parsed.success && parsed.data.projectId === id)
          onEvent(parsed.data);
      } catch {
        // A subsequent event or the polling fallback will reconcile the snapshot.
      }
    };
    function close() {
      stream.close();
      for (const type of eventTypes)
        stream.removeEventListener(type, onMessage);
    }
    function open() {
      stream = new EventSource(projectEventsUrl(id), {
        withCredentials: accountCredentials === "include",
      });
      stream.onopen = () => {
        backoff = 1000;
        setConnected(true);
        onEvent();
      };
      stream.onerror = () => {
        setConnected(false);
        if (stream.readyState !== EventSource.CLOSED) return;
        close();
        reconnect = window.setTimeout(open, backoff);
        backoff = Math.min(backoff * 2, 15_000);
      };
      for (const type of eventTypes) stream.addEventListener(type, onMessage);
    }
    open();
    return () => {
      window.clearTimeout(reconnect);
      close();
    };
  }, [id, enabled, onEvent]);
  return connected;
}

async function readSnapshot(
  id: string,
  signal: AbortSignal,
): Promise<Snapshot> {
  const params = { id };
  for (let attempt = 0; attempt < 3; attempt++) {
    const project = await request("getProject", { params, signal });
    const [job, version] = await Promise.all([
      project.currentJob ??
        (project.currentJobId
          ? request("getJob", {
              params: { id, jobId: project.currentJobId },
              signal,
            })
          : undefined),
      project.currentFloorplanVersionId
        ? request("getFloorplan", { params, signal }).catch(
            (error: unknown) => {
              if (
                error instanceof RequestError &&
                error.body.code === "FLOORPLAN_NOT_FOUND"
              )
                return undefined;
              throw error;
            },
          )
        : undefined,
    ]);
    if (
      version?.id !== project.currentFloorplanVersionId ||
      (version && version.sourceId !== project.currentSourceId)
    )
      continue;
    if (
      job?.id === project.currentJobId &&
      job?.sourceId === project.currentSourceId
    )
      project.currentJob = job;
    else delete project.currentJob;
    return version ? { project, version } : { project };
  }
  throw new Error(
    "The project changed while loading. Refresh the project to continue.",
  );
}

export function useProject(id: string) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState<string>();
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const observed = useRef<Snapshot>(undefined);
  const eventTimer = useRef<number>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    let inFlight: Promise<void> | undefined;
    let requested = false;
    function refresh() {
      requested = true;
      inFlight ??= (async () => {
        while (requested && !controller.signal.aborted) {
          requested = false;
          try {
            const next = await readSnapshot(id, controller.signal);
            if (!controller.signal.aborted) {
              const previousVersion = observed.current?.version;
              if (previousVersion && next.version?.id === previousVersion.id) {
                // Validation can change independently of the immutable geometry.
                next.version.document = previousVersion.document;
              }
              observed.current = next;
              setSnapshot(next);
              setError(undefined);
            }
          } catch (error) {
            if (!controller.signal.aborted) {
              if (
                error instanceof RequestError &&
                [401, 403, 404].includes(error.status)
              ) {
                observed.current = undefined;
                setSnapshot(undefined);
              }
              setError(errorMessage(error));
            }
          }
        }
      })().finally(() => {
        inFlight = undefined;
      });
      return inFlight;
    }
    refreshRef.current = refresh;
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(eventTimer.current);
      eventTimer.current = undefined;
    };
  }, [id]);

  const refresh = useCallback(() => refreshRef.current(), []);
  const onEvent = useCallback(
    (event?: ProjectEvent) => {
      // Events are hints, never applied directly to the current state or progress.
      if (
        event?.type === "job.progress" &&
        event.jobId !== observed.current?.project.currentJobId
      )
        return;
      if (eventTimer.current !== undefined) return;
      eventTimer.current = window.setTimeout(() => {
        eventTimer.current = undefined;
        void refresh();
      }, 100);
    },
    [refresh],
  );

  const connected = useProjectEvents(id, !!snapshot, onEvent);
  const busy =
    activeJob(snapshot?.project.currentJob) ||
    snapshot?.project.status === "processing";
  useEffect(() => {
    const timer = window.setInterval(
      () => void refresh(),
      busy ? (connected ? 5000 : 1500) : 12000,
    );
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    window.addEventListener("online", onVisible);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", onVisible);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [busy, connected, refresh]);

  return { snapshot, error, connected, refresh };
}
