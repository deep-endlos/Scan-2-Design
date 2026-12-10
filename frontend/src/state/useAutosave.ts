import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CadEditableDraft,
  FloorplanDocument,
  FloorplanVersion,
} from "@scan-design/shared";
import { errorMessage, request, RequestError } from "../api/client";

type SavePhase = "saved" | "unsaved" | "saving" | "failed" | "conflict";
type Editable = FloorplanDocument | CadEditableDraft;
interface DraftState {
  phase: SavePhase;
  base?: FloorplanVersion | undefined;
  draft?: Editable | undefined;
  acknowledgedDraft?: Editable | undefined;
  latest?: FloorplanVersion | null | undefined;
  error?: string | undefined;
}

export function useAutosave(
  projectId: string,
  version: FloorplanVersion | undefined,
  refresh: () => Promise<void>,
  paused: boolean,
) {
  const [state, setState] = useState<DraftState>(() => ({
    phase: "saved",
    base: version,
  }));
  const current = useRef(state);
  const mounted = useRef(false);

  const update = useCallback((next: DraftState) => {
    current.current = next;
    if (mounted.current) setState(next);
  }, []);

  useEffect(() => {
    mounted.current = true;
    const warn = (event: BeforeUnloadEvent) => {
      if (!current.current.draft) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      mounted.current = false;
      window.removeEventListener("beforeunload", warn);
    };
  }, []);

  useEffect(() => {
    const value = current.current;
    if (value.phase === "saving") return;
    if (version?.id === value.base?.id) return;
    if (version && value.base && version.version < value.base.version) return;
    if (value.phase === "conflict" || value.draft) {
      update({ ...value, phase: "conflict", latest: version ?? null });
    } else {
      update({ phase: "saved", base: version });
    }
  }, [version, state.phase, update]);

  const save = useCallback(
    async (unchanged?: Editable) => {
      const started = current.current;
      const { base } = started;
      const draft = started.draft ?? unchanged;
      if (
        !draft ||
        !base ||
        (started.phase !== "unsaved" &&
          started.phase !== "failed" &&
          !(started.phase === "saved" && unchanged))
      )
        return;
      update({ ...started, draft, phase: "saving", error: undefined });
      try {
        const canonical =
          "frame" in draft
            ? await request("saveCadDraft", {
                params: { id: projectId, sourceId: base.sourceId },
                body: { baseVersion: base.version, draft },
              })
            : await request("createFloorplanVersion", {
                params: { id: projectId },
                body: { baseVersion: base.version, document: draft },
              });
        if (!mounted.current) return;
        const newer = current.current.draft;
        if (newer !== draft)
          update({ phase: "unsaved", base: canonical, draft: newer });
        else
          update({ phase: "saved", base: canonical, acknowledgedDraft: draft });
        void refresh();
      } catch (error) {
        if (!mounted.current) return;
        const value = current.current;
        if (error instanceof RequestError && error.status === 409) {
          update({ ...value, phase: "conflict", error: undefined });
          void refresh();
          try {
            const latest = await request("getFloorplan", {
              params: { id: projectId },
            });
            const now = current.current;
            if (
              now.phase === "conflict" &&
              (!now.latest || latest.version > now.latest.version)
            ) {
              update({ ...now, latest });
            }
          } catch (error) {
            const now = current.current;
            if (now.phase !== "conflict") return;
            if (
              error instanceof RequestError &&
              error.body.code === "FLOORPLAN_NOT_FOUND"
            ) {
              update({ ...now, latest: null });
            } else {
              update({ ...now, error: errorMessage(error) });
            }
          }
        } else {
          update({ ...value, phase: "failed", error: errorMessage(error) });
        }
      }
    },
    [projectId, refresh, update],
  );

  useEffect(() => {
    if (paused || state.phase !== "unsaved") return;
    const timer = window.setTimeout(() => void save(), 650);
    return () => window.clearTimeout(timer);
  }, [paused, save, state.phase, state.draft]);

  const edit = useCallback(
    (draft: Editable) => {
      const value = current.current;
      const phase =
        value.phase === "saving" || value.phase === "conflict"
          ? value.phase
          : "unsaved";
      update({ ...value, phase, draft, acknowledgedDraft: undefined });
    },
    [update],
  );

  function useServerVersion() {
    const value = current.current;
    if (value.phase !== "conflict" || value.latest === undefined) return;
    update({ phase: "saved", base: value.latest ?? undefined });
    void refresh();
  }

  function downloadDraft() {
    const draft = current.current.draft;
    if (!draft) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(draft, null, 2)], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `scan-design-${projectId}-draft.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return { ...state, edit, save, useServerVersion, downloadDraft };
}
