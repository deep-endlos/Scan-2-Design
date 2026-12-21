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
export function CatalogueSidebar({
  target,
  onApply,
  busy,
  current,
}: {
  target: "floor" | "wall";
  onApply: (asset: CatalogueAsset) => void;
  busy: boolean;
  current: CatalogueAsset | undefined;
}) {
  const [filter, set] = useState({
    q: "",
    category: "",
    collection: "",
    offset: 0,
  });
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
  function children(parentId: string | null, depth = 0): React.ReactNode {
    return page?.categories
      .filter((c) => c.parentId === parentId)
      .map((c) => (
        <div key={c.id}>
          <button
            style={{ paddingLeft: 10 + depth * 16 }}
            aria-pressed={filter.category === c.id}
            onClick={() => set({ ...filter, category: c.id, offset: 0 })}
          >
            {c.name}
          </button>
          {children(c.id, depth + 1)}
        </div>
      ));
  }
  return (
    <aside className="finish-browser" aria-label="Catalogue">
      <h3>Design Studio</h3>
      <input
        type="search"
        placeholder="Search materials"
        aria-label="Search catalogue"
        maxLength={80}
        value={filter.q}
        onChange={(e) => set({ ...filter, q: e.target.value, offset: 0 })}
      />
      <select
        aria-label="Collection"
        value={filter.collection}
        onChange={(e) =>
          set({ ...filter, collection: e.target.value, offset: 0 })
        }
      >
        <option value="">All collections</option>
        {page?.collections.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <nav aria-label="Categories">
        <button
          aria-pressed={!filter.category}
          onClick={() => set({ ...filter, category: "", offset: 0 })}
        >
          All categories
        </button>
        {children(null)}
      </nav>
      {status ? (
        <p role="status">
          {status}
          {status !== "Loading" && (
            <button onClick={() => refresh(retry + 1)}>Retry</button>
          )}
        </p>
      ) : (
        <>
          {!page?.items.length && <p>No matching assets</p>}
          <div className="finish-grid">
            {page?.items.map((a) => {
              const compatible = a.type === "pbr" && a.targets.includes(target);
              return (
                <article key={a.assetId}>
                  <button
                    disabled={
                      !compatible ||
                      busy ||
                      (current?.assetId === a.assetId &&
                        current.revision === a.revision)
                    }
                    aria-pressed={
                      current?.assetId === a.assetId &&
                      current.revision === a.revision
                    }
                    onClick={() => onApply(a)}
                  >
                    <img alt="" src={fileUrl(a, "thumbnail")} />
                    {a.name}
                  </button>
                  <small>
                    {compatible
                      ? "Apply to " + target
                      : a.targets.join(", ") + " only"}
                  </small>
                  <small>
                    <a href={a.source.url} target="_blank" rel="noreferrer">
                      {a.source.creator}
                    </a>{" "}
                    · <a href={a.source.licenseUrl}>{a.source.license}</a>
                  </small>
                </article>
              );
            })}
          </div>
          {filter.offset > 0 && (
            <button
              onClick={() => set({ ...filter, offset: filter.offset - 24 })}
            >
              Previous
            </button>
          )}
          {page?.more && (
            <button
              onClick={() => set({ ...filter, offset: filter.offset + 24 })}
            >
              Next
            </button>
          )}
        </>
      )}
    </aside>
  );
}
