import { useEffect, useState } from "react";
import {
  API_BASE_PATH,
  type DesignState,
  type CatalogueAsset,
  type Level,
  type SurfaceFinish,
} from "@scan-design/shared";
import { CatalogueSidebar, fileUrl, request } from "./CatalogueSidebar";
import {
  animationsPreferred,
  preferAnimations,
  type Renovation,
} from "../viewer3d/renovation/config";
import "./finishes.css";

type Target = { roomId: string } | { wallId: string; side: "A" | "B" };
type Change = {
  target: Target;
  before: CatalogueAsset | null;
  after: CatalogueAsset | null;
};
function matches(f: SurfaceFinish, t: Target) {
  return "roomId" in t
    ? "roomId" in f && f.roomId === t.roomId
    : "wallId" in f && f.wallId === t.wallId && f.side === t.side;
}
function preview(
  state: DesignState,
  levelId: string,
  target: Target,
  a: CatalogueAsset | null,
) {
  const finishes = state.finishes.filter(
    (f) => f.levelId !== levelId || !matches(f, target),
  );
  if (a)
    finishes.push({
      levelId,
      ...target,
      assetId: a.assetId,
      revision: a.revision,
    });
  return {
    ...state,
    finishes,
    assets:
      a && !state.assets.includes(a)
        ? [
            ...state.assets.filter(
              (x) => x.assetId !== a.assetId || x.revision !== a.revision,
            ),
            a,
          ]
        : state.assets,
  };
}

export function useDesign(
  projectId: string,
  versionId: string | undefined,
  level: Level,
  id: string | undefined,
  side: "A" | "B" | undefined,
  select: (id: string | undefined) => void,
) {
  const url = API_BASE_PATH + "/projects/" + projectId + "/design";
  const [saved, setSaved] = useState<DesignState>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [past, setPast] = useState<Change[]>([]),
    [future, setFuture] = useState<Change[]>([]);
  const [draft, setDraft] = useState<Change>();
  // Transient cue for the 3D worker. It is never saved or added to the history.
  const [renovation, setRenovation] = useState<Renovation>();
  const [animations, setAnimations] = useState(animationsPreferred);
  const state = saved?.versionId === versionId ? saved : undefined;
  useEffect(() => {
    let active = true;
    setSaved(undefined);
    setPast([]);
    setFuture([]);
    setDraft(undefined);
    setRenovation(undefined);
    fail("");
    if (versionId)
      request<DesignState>(url)
        .then((result) => {
          if (result.versionId !== versionId)
            throw Error("Floor plan changed. Reload.");
          if (active) setSaved(result);
        })
        .catch((e) => {
          if (active) fail(e.message);
        });
    return () => {
      active = false;
    };
  }, [url, versionId]);
  useEffect(() => {
    if (!draft && !busy) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [draft, busy]);
  const room = level.rooms.find((r) => r.id === id);
  const wall = side && level.walls.find((w) => w.id === id);
  const target: Target | undefined = room
    ? { roomId: room.id }
    : wall && side
      ? { wallId: wall.id, side }
      : undefined;
  const display =
    state && draft
      ? preview(state, level.id, draft.target, draft.after)
      : state;
  const current =
    target &&
    display?.finishes.find((f) => f.levelId === level.id && matches(f, target));
  const material = display?.assets.find(
    (a) => a.assetId === current?.assetId && a.revision === current.revision,
  );
  async function save(
    change: Change | undefined,
    action: "apply" | "undo" | "redo" = "apply",
    cue?: Renovation,
  ) {
    if (!state || busy || !change) return;
    const a = action === "undo" ? change.before : change.after;
    setBusy(true);
    fail("");
    try {
      const next = await request<DesignState>(url, {
        versionId,
        baseRevision: state.revision,
        levelId: level.id,
        ...change.target,
        asset: a ? { assetId: a.assetId, revision: a.revision } : null,
      });
      setSaved(next);
      setRenovation(cue);
      setDraft(undefined);
      setPast(
        action === "undo" ? past.slice(0, -1) : [...past.slice(-49), change],
      );
      setFuture(
        action === "apply"
          ? []
          : action === "undo"
            ? [...future, change]
            : future.slice(0, -1),
      );
    } catch (e) {
      fail(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }
  function apply(after: CatalogueAsset | null) {
    const on = draft?.target ?? target;
    const cue =
      on && after ? { levelId: level.id, target: on, asset: after } : undefined;
    if (draft) {
      setDraft({ ...draft, after });
      setRenovation(cue);
    } else if (target)
      void save({ target, before: material ?? null, after }, "apply", cue);
  }
  const a = wall && level.nodes.find((n) => n.id === wall.startNodeId),
    b = wall && level.nodes.find((n) => n.id === wall.endNodeId);
  const locked = !!draft || busy;
  return {
    display,
    renovation: animations ? renovation : null,
    locked,
    editing: !!draft,
    status: busy
      ? "Saving..."
      : error
        ? "Design error"
        : draft
          ? "Preview"
          : state
            ? "Saved · r" + state.revision
            : "Loading...",
    undo: !!past.length && !locked,
    redo: !!future.length && !locked,
    history: (back: boolean) => {
      if (!locked)
        void save(back ? past.at(-1) : future.at(-1), back ? "undo" : "redo");
    },
    catalogue: (
      <CatalogueSidebar
        target={wall ? "wall" : room ? "floor" : undefined}
        current={material}
        busy={busy || !state}
        onApply={apply}
      />
    ),
    properties: (
      <section className="finish-actions">
        <h2>
          {draft ? "Edit " : ""}
          {wall ? "Wall · face " + side : room ? "Floor" : "Surface finishes"}
        </h2>
        {error && (
          <p role="alert">
            {error} <button onClick={() => location.reload()}>Reload</button>
          </p>
        )}
        {!draft && (
          <select
            aria-label="Room floor"
            value={room?.id ?? ""}
            onChange={(e) => select(e.target.value || undefined)}
          >
            <option value="">Choose a room floor</option>
            {level.rooms.map((r, i) => (
              <option key={r.id} value={r.id}>
                {r.label || "Room " + (i + 1)}
              </option>
            ))}
          </select>
        )}
        {room ? (
          <strong>
            {room.label || room.type} · {(room.areaSqMm / 1e6).toFixed(2)} m²
          </strong>
        ) : wall && a && b ? (
          <strong>
            {Math.round(Math.hypot(a.x - b.x, a.y - b.y))} ×{" "}
            {wall.heightMm ?? level.ceilingHeightMm} mm · {wall.thicknessMm} mm
            thick
          </strong>
        ) : (
          <p>Select a floor in either view or a wall face in 3D.</p>
        )}
        {target && (
          <>
            {material ? (
              <>
                <img src={fileUrl(material, "thumbnail")} alt={material.name} />
                <strong>{material.name}</strong>
                {material.color ? (
                  <span>Solid colour · {material.color.toUpperCase()}</span>
                ) : (
                  <span>
                    {material.dimensions.estimated ? "≈ " : ""}
                    {material.dimensions.widthMm} ×{" "}
                    {material.dimensions.heightMm} mm repeat
                  </span>
                )}
                {material.source.url && (
                  <small>
                    <a
                      href={material.source.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {material.source.creator}
                    </a>{" "}
                    ·{" "}
                    <a
                      href={material.source.licenseUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {material.source.license}
                    </a>
                  </small>
                )}
                <button disabled={busy} onClick={() => apply(null)}>
                  Remove finish
                </button>
              </>
            ) : (
              <span>No finish</span>
            )}
            {draft ? (
              <>
                <p>Choose a finish to preview on this surface.</p>
                <button
                  className="fp-review"
                  disabled={busy || draft.before === draft.after}
                  onClick={() => void save(draft)}
                >
                  Apply
                </button>
                <button disabled={busy} onClick={() => setDraft(undefined)}>
                  Cancel
                </button>
              </>
            ) : (
              <button
                className="fp-review"
                disabled={!state || busy}
                onClick={() =>
                  setDraft({
                    target,
                    before: material ?? null,
                    after: material ?? null,
                  })
                }
              >
                Edit {wall ? "Wall" : "Floor"}
              </button>
            )}
          </>
        )}
        <label className="finish-animations">
          <input
            type="checkbox"
            checked={animations}
            onChange={(e) => {
              preferAnimations(e.target.checked);
              setRenovation(undefined);
              setAnimations(e.target.checked);
            }}
          />
          Renovation animations
        </label>
      </section>
    ),
  };
}
