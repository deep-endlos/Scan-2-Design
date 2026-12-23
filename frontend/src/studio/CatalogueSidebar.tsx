import { useEffect, useState } from "react";
import {
  API_BASE_PATH,
  type CatalogueAsset,
  type CataloguePage,
  type AssetRef,
} from "@scan-design/shared";
import { fetchWithNestlikeSession } from "../api/nestlike";
export const fileUrl = (a: AssetRef, file: string) =>
  API_BASE_PATH + "/catalogue/" + a.assetId + "/" + a.revision + "/" + file;
export async function request<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetchWithNestlikeSession(
    url,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  if (!response.ok)
    throw new Error((await response.json()).error?.message ?? "Request failed");
  return response.json();
}
const pageSize = 24;
// 24 unit line icons for the top level of the tree.
const icons: Record<string, string> = {
  finishes: "M4 4h13v5H4zM17 6h3v6h-9v3M9 15h4v6H9z",
  construction: "M4 21V4h16v17M8 21V9h8v12M3 21h18",
  "living-room":
    "M5 11V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v4M3 11h3v4h12v-4h3v7H3zM5 18v2M19 18v2",
  bedroom: "M3 19V6M3 16h18v3M21 16v-3a3 3 0 0 0-3-3H3M6 10V8h5v2",
  "dining-room": "M3 10h18M6 10v9M18 10v9M9 6h6M12 6v4",
  kitchen: "M4 10h16v10H4zM12 10v10M9 14v2M15 14v2M7 4h10v3H7z",
  bathroom:
    "M3 12h18v2a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5zM6 12V6a2 2 0 0 1 4 0M7 19v2M17 19v2",
  "baby-and-kid": "M4 6v14M20 6v14M4 10h16M4 17h16M8 10v7M12 10v7M16 10v7",
  "home-office": "M3 11h18M5 11v9M19 11v9M14 11v5h5M8 4h7v5H8z",
  entertainment: "M3 5h18v12H3zM8 20h8",
  "prayer-room": "M5 20V11l7-7 7 7v9zM10 20v-5a2 2 0 0 1 4 0v5M12 4V2",
  utility: "M5 3h14v18H5zM5 7h14M12 10a4 4 0 1 0 0 8 4 4 0 0 0 0-8",
  lighting: "M12 2v5M6 14a6 6 0 0 1 12 0zM10 17h4",
  decor:
    "M9 13h6l-1 8h-4zM12 13V7M12 9c-4 0-5-2-5-5 3 0 5 2 5 5M12 8c0-3 2-4 5-4 0 3-2 5-5 5",
  outdoor: "M12 21v-8M12 3l5 7H7zM12 7l6 8H6z",
};
function Icon({ path }: { path: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path d={path} />
    </svg>
  );
}
export function CatalogueSidebar({
  target,
  label,
  onApply,
  busy,
  current,
  placing,
  onPlace,
  locked,
}: {
  target: "floor" | "wall" | undefined;
  /** Shown instead of the target's own name. */
  label?: string | undefined;
  onApply: (asset: CatalogueAsset) => void;
  busy: boolean;
  current: CatalogueAsset | undefined;
  /** Furniture waiting for a spot in the room. */
  placing: CatalogueAsset | undefined;
  onPlace: (asset: CatalogueAsset | undefined) => void;
  locked: boolean;
}) {
  const [filter, set] = useState({
    q: "",
    category: "",
    collection: "",
    offset: 0,
  });
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set(["finishes"]));
  const [retry, refresh] = useState(0);
  const [page, show] = useState<CataloguePage>();
  const [status, message] = useState("Loading");
  useEffect(() => {
    let active = true;
    message("Loading");
    const timer = setTimeout(() => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filter))
        if (value) params.set(key, String(value));
      request<CataloguePage>(API_BASE_PATH + "/catalogue?" + params)
        .then((result) => {
          if (active) {
            show(result);
            message("");
          }
        })
        .catch(() => {
          if (active) message("Catalogue unavailable");
        });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [filter, retry]);
  const childrenOf = (parentId: string | null) =>
    page?.categories.filter((c) => c.parentId === parentId) ?? [];
  const count = (id: string): number =>
    childrenOf(id).reduce((sum, c) => sum + count(c.id), page?.counts[id] ?? 0);
  function choose(id: string) {
    const next = new Set(open);
    // The first click opens and shows a group. A second click closes it.
    if (open.has(id) && filter.category === id) next.delete(id);
    else next.add(id);
    setOpen(next);
    set({ ...filter, category: id, collection: "", offset: 0 });
  }
  function branch(parentId: string | null): React.ReactNode {
    return (
      <ul>
        {childrenOf(parentId).map((c) => {
          const group = childrenOf(c.id).length > 0;
          const total = count(c.id);
          return (
            <li key={c.id}>
              <button
                className={total ? undefined : "finish-empty"}
                aria-pressed={filter.category === c.id}
                aria-expanded={group ? open.has(c.id) : undefined}
                onClick={() => choose(c.id)}
              >
                {parentId === null && (
                  <Icon path={icons[c.id] ?? "M4 4h16v16H4z"} />
                )}
                {c.name}
                {total > 0 && <small aria-hidden="true">{total}</small>}
              </button>
              {group && open.has(c.id) && branch(c.id)}
            </li>
          );
        })}
      </ul>
    );
  }
  const title =
    page?.categories.find((c) => c.id === filter.category)?.name ??
    page?.collections.find((c) => c.id === filter.collection)?.name ??
    "All items";
  const pages = Math.max(1, Math.ceil((page?.total ?? 0) / pageSize));
  const number = filter.offset / pageSize + 1;
  return (
    <aside className="finish-browser" aria-label="Catalogue">
      <input
        type="search"
        placeholder="Search by keyword"
        aria-label="Search catalogue"
        maxLength={80}
        value={filter.q}
        onChange={(e) => set({ ...filter, q: e.target.value, offset: 0 })}
      />
      <nav aria-label="Categories">
        <h3>Catalogs</h3>
        <ul>
          <li>
            <button
              aria-pressed={!filter.category && !filter.collection}
              onClick={() =>
                set({ ...filter, category: "", collection: "", offset: 0 })
              }
            >
              <Icon path="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />
              All items
            </button>
          </li>
        </ul>
        {branch(null)}
        {!!page?.collections.length && (
          <>
            <h3>Collections</h3>
            <ul>
              {page.collections.map((c) => (
                <li key={c.id}>
                  <button
                    aria-pressed={filter.collection === c.id}
                    onClick={() =>
                      set({
                        ...filter,
                        category: "",
                        collection: c.id,
                        offset: 0,
                      })
                    }
                  >
                    {c.name}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </nav>
      <section aria-label="Items">
        <h3>{title}</h3>
        <p className="finish-hint">
          {placing
            ? "Click a floor to place " + placing.name + ". Esc cancels."
            : target
              ? "Applying to the selected " + (label ?? target)
              : "Select a floor, wall or column to apply a finish, or drag furniture into a room"}
        </p>
        {status ? (
          <p role="status">
            {status}
            {status !== "Loading" && (
              <button onClick={() => refresh(retry + 1)}>Retry</button>
            )}
          </p>
        ) : (
          <>
            {!page?.items.length && (
              <p>
                {filter.q
                  ? "No items match your search."
                  : "No items here yet."}
              </p>
            )}
            <div className="finish-grid">
              {page?.items.map((a) => {
                const surface = a.type === "pbr";
                const placeable = a.type === "furniture" && !!a.model;
                const waiting = placing?.assetId === a.assetId;
                const compatible =
                  surface && !!target && a.targets.includes(target);
                const selected =
                  current?.assetId === a.assetId &&
                  current.revision === a.revision;
                const { widthMm, depthMm, heightMm } = a.dimensions;
                return (
                  <article key={a.assetId}>
                    <button
                      className={
                        surface && target && !compatible
                          ? "finish-incompatible"
                          : undefined
                      }
                      disabled={
                        placeable ? locked : !compatible || busy || selected
                      }
                      aria-pressed={
                        placeable ? waiting : surface ? selected : undefined
                      }
                      onClick={() =>
                        placeable
                          ? onPlace(waiting ? undefined : a)
                          : onApply(a)
                      }
                      draggable={placeable && !locked}
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = "copy";
                        e.dataTransfer.setData("text/plain", a.name);
                        onPlace(a);
                      }}
                      // A drop has already cleared this. Otherwise it missed.
                      onDragEnd={() => onPlace(undefined)}
                    >
                      {a.color ? (
                        <i style={{ background: a.color }} />
                      ) : (
                        <img
                          alt=""
                          draggable={false}
                          loading="lazy"
                          src={fileUrl(a, "thumbnail")}
                        />
                      )}
                      {a.name}
                    </button>
                    {!surface ? (
                      <small>
                        {[widthMm, depthMm, heightMm]
                          .filter((v) => v !== undefined)
                          .join(" × ")}{" "}
                        mm
                      </small>
                    ) : (
                      a.targets.length === 1 && (
                        <small>{a.targets[0]} only</small>
                      )
                    )}
                  </article>
                );
              })}
            </div>
            {pages > 1 && (
              <footer>
                <button
                  aria-label="Previous page"
                  disabled={number === 1}
                  onClick={() =>
                    set({ ...filter, offset: filter.offset - pageSize })
                  }
                >
                  ‹
                </button>
                {number} / {pages}
                <button
                  aria-label="Next page"
                  disabled={number >= pages}
                  onClick={() =>
                    set({ ...filter, offset: filter.offset + pageSize })
                  }
                >
                  ›
                </button>
              </footer>
            )}
          </>
        )}
      </section>
    </aside>
  );
}
