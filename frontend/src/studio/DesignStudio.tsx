import { useEffect, useState } from "react";
import {
  API_BASE_PATH,
  type DesignState,
  type CatalogueAsset,
  type Level,
  type PlacedItem,
  type Point,
  type SurfaceFinish,
} from "@scan-design/shared";
import {
  itemFootprint,
  placementIssue,
  strictlyInside,
} from "@scan-design/shared/geometry";
import { CatalogueSidebar, fileUrl, request } from "./CatalogueSidebar";
import {
  animationsPreferred,
  preferAnimations,
  type FinishTarget,
  type Renovation,
} from "../viewer3d/renovation/config";
import { uid } from "./model";
import "./finishes.css";

type Target = FinishTarget;
type SurfaceChange = {
  target: Target;
  before: CatalogueAsset | null;
  after: CatalogueAsset | null;
};
type ItemChange = {
  itemId: string;
  from: PlacedItem | null;
  to: PlacedItem | null;
  asset: CatalogueAsset;
};
type Change = SurfaceChange | ItemChange;
export interface Furniture {
  items: PlacedItem[];
  selected: string | undefined;
  /** Catalogue item waiting for its spot. */
  placing: CatalogueAsset | undefined;
  assetOf: (item: PlacedItem) => CatalogueAsset | undefined;
  issueOf: (item: PlacedItem, asset: CatalogueAsset) => string | undefined;
  onSelect: (id: string) => void;
  /** Saves a moved or turned item. False when another save is running. */
  change: (item: PlacedItem) => boolean;
}
const quarter = (deg: number) => ((Math.round(deg) % 360) + 360) % 360;
/** The design as it will look once an item change is saved. */
function withItem(
  state: DesignState,
  { itemId, asset }: ItemChange,
  to: PlacedItem | null,
) {
  const known = state.items.some((i) => i.id === itemId);
  return {
    ...state,
    items: known
      ? state.items.flatMap((i) => (i.id === itemId ? (to ?? []) : i))
      : to
        ? [...state.items, to]
        : state.items,
    assets: state.assets.some(
      (a) => a.assetId === asset.assetId && a.revision === asset.revision,
    )
      ? state.assets
      : [...state.assets, asset],
  };
}
function matches(f: SurfaceFinish, t: Target) {
  return "roomId" in t
    ? "roomId" in f && f.roomId === t.roomId
    : "columnId" in t
      ? "columnId" in f && f.columnId === t.columnId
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
  /** The CAD draft's structure when there is one; the plan's own otherwise. */
  structural: readonly { id: string; kind: string; status: string }[],
) {
  const url = API_BASE_PATH + "/projects/" + projectId + "/design";
  const [saved, setSaved] = useState<DesignState>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [past, setPast] = useState<Change[]>([]),
    [future, setFuture] = useState<Change[]>([]);
  const [draft, setDraft] = useState<SurfaceChange>();
  // Shows a moved item in its new place while the save is on its way.
  const [pending, setPending] = useState<DesignState>();
  const [placing, setPlacing] = useState<CatalogueAsset>();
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
    setPending(undefined);
    setPlacing(undefined);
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
  const isColumn = (key: string | undefined) =>
    structural.some(
      (s) => s.id === key && s.kind === "column" && s.status !== "dismissed",
    ) || !!level.fixtures?.some((f) => f.id === key && f.kind === "round");
  const column = !!id && isColumn(id);
  const target: Target | undefined = room
    ? { roomId: room.id }
    : wall && side
      ? { wallId: wall.id, side }
      : column
        ? { columnId: id }
        : undefined;
  const display =
    state && draft
      ? preview(state, level.id, draft.target, draft.after)
      : state && (pending ?? state);
  const item = display?.items.find((i) => i.id === id);
  const assetOf = (i: PlacedItem) =>
    display?.assets.find(
      (a) => a.assetId === i.assetId && a.revision === i.revision,
    );
  const itemAsset = item && assetOf(item);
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
    const undoing = action === "undo";
    let body;
    if ("itemId" in change) {
      const to = undoing ? change.from : change.to;
      setPending(withItem(state, change, to));
      body = {
        levelId: (to ?? change.from ?? change.to)!.levelId,
        itemId: change.itemId,
        item: to && {
          assetId: to.assetId,
          revision: to.revision,
          x: to.x,
          y: to.y,
          rotationDeg: to.rotationDeg,
        },
      };
    } else {
      const a = undoing ? change.before : change.after;
      body = {
        levelId: level.id,
        ...change.target,
        asset: a ? { assetId: a.assetId, revision: a.revision } : null,
      };
    }
    setBusy(true);
    fail("");
    try {
      const next = await request<DesignState>(url, {
        versionId,
        baseRevision: state.revision,
        ...body,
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
      setPending(undefined);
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
  function changeItem(
    itemId: string,
    from: PlacedItem | null,
    to: PlacedItem | null,
    asset: CatalogueAsset | undefined,
  ) {
    if (!state || busy || draft || !asset) return false;
    void save({ itemId, from, to, asset });
    return true;
  }
  function add(asset: CatalogueAsset, at: Point, rotationDeg = 0) {
    const next: PlacedItem = {
      id: uid("item"),
      levelId: level.id,
      assetId: asset.assetId,
      revision: asset.revision,
      x: Math.round(at.x),
      y: Math.round(at.y),
      rotationDeg,
    };
    if (changeItem(next.id, null, next, asset)) select(next.id);
  }
  const furniture: Furniture = {
    items: display?.items.filter((i) => i.levelId === level.id) ?? [],
    selected: item?.id,
    placing,
    assetOf,
    issueOf: (i, asset) =>
      placementIssue(
        level,
        { ...i, levelId: level.id },
        asset.dimensions,
        (display?.items ?? []).flatMap((other) => {
          const size = assetOf(other)?.dimensions;
          return size ? [{ item: other, size }] : [];
        }),
      ),
    onSelect: select,
    change: (to) => {
      const from = state?.items.find((i) => i.id === to.id);
      return !!from && changeItem(to.id, from, to, assetOf(from));
    },
  };
  const turnBy = (deg: number) =>
    item &&
    furniture.change({ ...item, rotationDeg: quarter(item.rotationDeg + deg) });
  const remove = () =>
    item && changeItem(item.id, item, null, itemAsset) && select(undefined);
  const issue = item && itemAsset && furniture.issueOf(item, itemAsset);
  const a = wall && level.nodes.find((n) => n.id === wall.startNodeId),
    b = wall && level.nodes.find((n) => n.id === wall.endNodeId);
  const locked = !!draft || busy;
  return {
    display,
    renovation: animations ? renovation : null,
    locked,
    furniture,
    isColumn,
    /** Puts the waiting catalogue item on the floor. */
    place: (at: Point) => {
      if (!placing) return;
      setPlacing(undefined);
      add(placing, at);
    },
    cancelPlacing: () => setPlacing(undefined),
    itemAt: (p: Point) =>
      furniture.items.findLast((i) => {
        const asset = assetOf(i);
        return asset && strictlyInside(p, itemFootprint(i, asset.dimensions));
      })?.id,
    turn: () => turnBy(90),
    remove,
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
        target={wall || column ? "wall" : room ? "floor" : undefined}
        label={column ? "column" : undefined}
        current={material}
        busy={busy || !state}
        onApply={apply}
        placing={placing}
        onPlace={(asset) => {
          if (!locked) setPlacing(asset);
        }}
        locked={locked || !state}
      />
    ),
    properties:
      item && itemAsset ? (
        <section className="finish-actions">
          <h2>Furniture</h2>
          {error && (
            <p role="alert">
              {error} <button onClick={() => location.reload()}>Reload</button>
            </p>
          )}
          <img
            className="finish-model"
            src={fileUrl(itemAsset, "thumbnail")}
            alt=""
          />
          <strong>{itemAsset.name}</strong>
          <span>
            {itemAsset.dimensions.widthMm} ×{" "}
            {itemAsset.dimensions.depthMm ?? itemAsset.dimensions.widthMm} ×{" "}
            {itemAsset.dimensions.heightMm} mm
          </span>
          {issue && (
            <p className="finish-warning" role="status">
              {issue}
            </p>
          )}
          <label>
            Rotation (°)
            <input
              // Remount so the field follows drags, undo and redo.
              key={item.id + item.rotationDeg}
              type="number"
              min={0}
              max={359}
              defaultValue={item.rotationDeg}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              onBlur={(e) => {
                const value = quarter(e.target.valueAsNumber || 0);
                e.target.value = String(value);
                if (value !== item.rotationDeg)
                  furniture.change({ ...item, rotationDeg: value });
              }}
            />
          </label>
          <button disabled={locked} onClick={() => turnBy(90)}>
            Rotate 90° <kbd>R</kbd>
          </button>
          <button
            disabled={locked}
            onClick={() => {
              // Beside the original, on whichever side has room.
              const gap =
                Math.max(
                  itemAsset.dimensions.widthMm,
                  itemAsset.dimensions.depthMm ?? 0,
                ) + 100;
              const spots = [
                { ...item, id: "copy", x: item.x + gap },
                { ...item, id: "copy", x: item.x - gap },
                { ...item, id: "copy", y: item.y - gap },
                { ...item, id: "copy", y: item.y + gap },
              ];
              const spot =
                spots.find((s) => !furniture.issueOf(s, itemAsset)) ??
                spots[0]!;
              add(itemAsset, spot, item.rotationDeg);
            }}
          >
            Duplicate
          </button>
          <button disabled={locked} onClick={remove}>
            Remove <kbd>Del</kbd>
          </button>
          <p>Drag it in the plan or the 3D view to move it.</p>
        </section>
      ) : (
        <section className="finish-actions">
          <h2>
            {draft ? "Edit " : ""}
            {wall
              ? "Wall · face " + side
              : room
                ? "Floor"
                : column
                  ? "Column"
                  : "Surface finishes"}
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
              {wall.heightMm ?? level.ceilingHeightMm} mm · {wall.thicknessMm}{" "}
              mm thick
            </strong>
          ) : column ? (
            <strong>All sides</strong>
          ) : (
            <p>Select a floor in either view, or a wall face or column in 3D.</p>
          )}
          {target && (
            <>
              {material ? (
                <>
                  <img
                    src={fileUrl(material, "thumbnail")}
                    alt={material.name}
                  />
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
                  Edit {wall ? "Wall" : column ? "Column" : "Floor"}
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
