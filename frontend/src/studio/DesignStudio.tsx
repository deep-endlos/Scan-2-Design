import { useEffect, useMemo, useState } from "react";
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
  clearances,
  fitItem,
  itemFootprint,
  itemSize,
  placementIssue,
  resizeItem,
  squareTurn,
  strictlyInside,
  turnTo,
  type Fit,
  type FitOptions,
  type Grip,
  type Space,
} from "@scan-design/shared/geometry";
import { CatalogueSidebar, fileUrl, request } from "./CatalogueSidebar";
import {
  animationsPreferred,
  preferAnimations,
  type FinishTarget,
  type Renovation,
} from "../viewer3d/renovation/config";
import type { Spot } from "../viewer3d/runtime";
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
  /** The legal place nearest to a wanted one. */
  fit: (item: PlacedItem, options?: FitOptions) => Fit | undefined;
  /** Turned to an angle and nudged clear of the walls. */
  turn: (
    item: PlacedItem,
    deg: number,
    free: boolean,
  ) => PlacedItem | undefined;
  resize: (item: PlacedItem, grip: Grip, toMm: number) => PlacedItem;
  /** Where the waiting catalogue item would land. */
  land: (at: Spot, snapMm: number) => Fit | undefined;
  clearances: (item: PlacedItem) => ReturnType<typeof clearances>;
  /** Saves a changed item. False when it cannot be changed now. */
  change: (item: PlacedItem) => boolean;
}
const NO_ROOM = "There is not enough room for this here.";
const sameItem = (a: PlacedItem, b: PlacedItem) =>
  a.x === b.x &&
  a.y === b.y &&
  a.rotationDeg === b.rotationDeg &&
  a.elevationMm === b.elevationMm &&
  a.size?.widthMm === b.size?.widthMm &&
  a.size?.depthMm === b.size?.depthMm &&
  a.size?.heightMm === b.size?.heightMm;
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

const SIDES = [
  ["widthMm", "Width"],
  ["depthMm", "Depth"],
  ["heightMm", "Height"],
] as const;

function NumberField({
  label,
  title,
  value,
  disabled,
  onCommit,
}: {
  label: string;
  title?: string;
  value: number;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  return (
    <label title={title}>
      {label}
      <input
        // Remount so the field follows drags, undo and redo.
        key={value}
        type="number"
        step="any"
        disabled={disabled}
        defaultValue={value}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        onBlur={(e) => {
          const next = e.target.valueAsNumber;
          // Shows the old value until the new one, or the nearest legal one, is in.
          e.target.value = String(value);
          if (Number.isFinite(next) && next !== value) onCommit(next);
        }}
      />
    </label>
  );
}

export function useDesign(
  projectId: string,
  versionId: string | undefined,
  level: Level,
  id: string | undefined,
  side: "A" | "B" | undefined,
  select: (id: string | undefined) => void,
  /** The CAD draft's structure when there is one; the plan's own otherwise. */
  structural: Space["structural"],
  /** In the walk view furniture stays in its room. */
  walking: boolean,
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
  // An item change made while the previous one was still being saved.
  const [queued, setQueued] = useState<ItemChange>();
  const [placing, setPlacing] = useState<CatalogueAsset>();
  const [notice, setNotice] = useState("");
  const space = useMemo(
    (): Space => ({ ...level, structural }),
    [level, structural],
  );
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
    setQueued(undefined);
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
      : state &&
        (queued
          ? withItem(pending ?? state, queued, queued.to)
          : (pending ?? state));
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
          ...(to.elevationMm === undefined
            ? {}
            : { elevationMm: to.elevationMm }),
          ...(to.size ? { size: to.size } : {}),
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
      setQueued(undefined);
    } finally {
      setPending(undefined);
      setBusy(false);
    }
  }
  useEffect(() => {
    if (busy || !queued) return;
    setQueued(undefined);
    void save(queued);
  });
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
    if (!state || draft || !asset) return false;
    setNotice("");
    const next = { itemId, from, to, asset };
    if (!busy) void save(next);
    // Fast edits of one item collapse into the newest.
    else if (!queued) setQueued(next);
    else if (queued.itemId === itemId)
      setQueued({ ...next, from: queued.from });
    else return false;
    return true;
  }
  const others = (display?.items ?? []).flatMap((other) => {
    const kind = assetOf(other);
    return kind ? [{ item: other, kind }] : [];
  });
  function add(fit: Fit | undefined, asset: CatalogueAsset) {
    if (!fit) return setNotice(NO_ROOM);
    const next = { ...fit.item, id: uid("item") };
    if (changeItem(next.id, null, next, asset)) select(next.id);
  }
  function land(asset: CatalogueAsset, at: Spot, snapMm: number) {
    const wanted: PlacedItem = {
      id: "new",
      levelId: level.id,
      assetId: asset.assetId,
      revision: asset.revision,
      x: Math.round(at.x),
      y: Math.round(at.y),
      rotationDeg: 0,
      ...(at.elevationMm === undefined ? {} : { elevationMm: at.elevationMm }),
    };
    return fitItem(space, wanted, asset, others, {
      snapMm,
      turn: "back",
      within: at.within,
    });
  }
  const furniture: Furniture = {
    items: display?.items.filter((i) => i.levelId === level.id) ?? [],
    selected: item?.id,
    placing,
    assetOf,
    issueOf: (i, asset) =>
      placementIssue(space, { ...i, levelId: level.id }, asset, others),
    onSelect: (key) => {
      setNotice("");
      select(key);
    },
    fit: (i, options) => {
      const kind = assetOf(i);
      // A copy counts from the selected original.
      const home = display?.items.find((other) => other.id === i.id) ?? item;
      return (
        kind &&
        fitItem(space, i, kind, others, {
          ...(walking ? { within: home } : {}),
          ...options,
        })
      );
    },
    turn: (i, deg, free) => {
      const to = free
        ? turnTo(deg)
        : squareTurn(space, i, Math.round(deg / 15) * 15);
      return furniture.fit({ ...i, rotationDeg: to }, { within: i })?.item;
    },
    resize: (i, grip, toMm) => {
      const kind = assetOf(i);
      return kind ? resizeItem(space, i, kind, grip, toMm) : i;
    },
    land: (at, snapMm) => placing && land(placing, at, snapMm),
    clearances: (i) => {
      const kind = assetOf(i);
      return kind ? clearances(space, i, kind) : [];
    },
    change: (to) => {
      const from = display?.items.find((i) => i.id === to.id);
      if (!from) return false;
      if (sameItem(from, to)) return true;
      return changeItem(to.id, from, to, assetOf(from));
    },
  };
  /** Saves an item as close to the wanted place as the room allows. */
  function settle(wanted: PlacedItem) {
    const fit = furniture.fit(wanted);
    if (fit) furniture.change(fit.item);
    else setNotice(NO_ROOM);
  }
  const adjust = (to: Partial<PlacedItem>) =>
    item && settle({ ...item, ...to });
  const turnBy = (deg: number) =>
    item &&
    itemAsset?.mount !== "wall" &&
    adjust({ rotationDeg: turnTo(item.rotationDeg + deg) });
  const remove = () =>
    item && changeItem(item.id, item, null, itemAsset) && select(undefined);
  const issue = item && itemAsset && furniture.issueOf(item, itemAsset);
  const a = wall && level.nodes.find((n) => n.id === wall.startNodeId),
    b = wall && level.nodes.find((n) => n.id === wall.endNodeId);
  const locked = !!draft || busy;
  const size = item && itemAsset && itemSize(item, itemAsset);
  const hangs = itemAsset?.mount === "wall";
  return {
    display,
    renovation: animations ? renovation : null,
    locked,
    furniture,
    isColumn,
    /** Puts the waiting catalogue item on the floor. */
    place: (at: Spot, snapMm: number) => {
      if (!placing) return;
      setPlacing(undefined);
      add(land(placing, at, snapMm), placing);
    },
    cancelPlacing: () => setPlacing(undefined),
    itemAt: (p: Point) =>
      furniture.items.findLast((i) => {
        const asset = assetOf(i);
        return asset && strictlyInside(p, itemFootprint(i, asset));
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
          {(notice || issue) && (
            <p className="finish-warning" role="status">
              {notice || issue}
            </p>
          )}
          <fieldset>
            <legend>Size (mm)</legend>
            {SIDES.map(([key, name]) => (
              <NumberField
                key={key}
                label={name}
                value={size![key]}
                disabled={!itemAsset.resize?.[key]}
                onCommit={(value) => {
                  // Grows to the other side when the first runs out of room.
                  furniture.change(
                    ([1, -1] as const).reduce(
                      (next, side) =>
                        itemSize(next, itemAsset)[key] === value
                          ? next
                          : furniture.resize(next, { axis: key, side }, value),
                      item,
                    ),
                  );
                }}
              />
            ))}
            {itemAsset.resize ? (
              <button
                disabled={locked || !item.size}
                onClick={() => {
                  const { size: _size, ...usual } = item;
                  void _size;
                  settle(usual);
                }}
              >
                Reset size
              </button>
            ) : (
              <small>This item comes in one size.</small>
            )}
          </fieldset>
          <fieldset>
            <legend>Position (mm)</legend>
            <NumberField
              label="X"
              value={item.x}
              onCommit={(x) => adjust({ x })}
            />
            <NumberField
              label="Y"
              value={item.y}
              onCommit={(y) => adjust({ y })}
            />
            <NumberField
              label="Z"
              title="Height above the floor"
              value={hangs ? (item.elevationMm ?? 0) : 0}
              disabled={!hangs}
              onCommit={(elevationMm) => adjust({ elevationMm })}
            />
          </fieldset>
          {!hangs && (
            <fieldset>
              <legend>Rotation</legend>
              <NumberField
                label="Rotation (°)"
                value={item.rotationDeg}
                onCommit={(deg) => adjust({ rotationDeg: turnTo(deg) })}
              />
              <button disabled={locked} onClick={() => turnBy(90)}>
                Rotate 90° <kbd>R</kbd>
              </button>
            </fieldset>
          )}
          <button
            disabled={locked}
            onClick={() => {
              // Beside the original, on whichever side has room.
              const gap = Math.max(size!.widthMm, size!.depthMm) + 100;
              const copy = { ...item, id: "copy" };
              const spots = [
                { ...copy, x: item.x + gap },
                { ...copy, x: item.x - gap },
                { ...copy, y: item.y - gap },
                { ...copy, y: item.y + gap },
              ].flatMap((spot) => furniture.fit(spot) ?? []);
              add(
                spots.find((s) => !furniture.issueOf(s.item, itemAsset)) ??
                  spots[0],
                itemAsset,
              );
            }}
          >
            Duplicate
          </button>
          <button disabled={locked} onClick={remove}>
            Remove <kbd>Del</kbd>
          </button>
          <p>
            {hangs
              ? "Drag it along the walls. The handles raise and resize it."
              : "Drag it, or use the arrows and the ring around it."}{" "}
            Hold Alt to stop snapping.
          </p>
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
          {notice && (
            <p className="finish-warning" role="status">
              {notice}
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
            <p>
              Select a floor in either view, or a wall face or column in 3D.
            </p>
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
