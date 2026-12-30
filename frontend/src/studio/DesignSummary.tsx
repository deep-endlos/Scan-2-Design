import { useEffect, useRef, useState } from "react";
import type { DesignState, CatalogueAsset } from "@scan-design/shared";
import { fileUrl } from "./CatalogueSidebar";
import "./quote.css";

export interface RoomInfo {
  id: string;
  label?: string;
  type?: string | null;
  areaSqMm: number;
}

/** What the customer has chosen so far, derived from the saved design. */
function summarise(design: DesignState | undefined, rooms: RoomInfo[]) {
  const asset = (ref: { assetId: string; revision: number }) =>
    design?.assets.find(
      (a) => a.assetId === ref.assetId && a.revision === ref.revision,
    );
  const rows = rooms.map((room, i) => {
    const floor = design?.finishes.find(
      (f) => "roomId" in f && f.roomId === room.id,
    );
    return {
      id: room.id,
      name: room.label || "Room " + (i + 1),
      area: (room.areaSqMm / 1e6).toFixed(1),
      floor: floor ? asset(floor) : undefined,
    };
  });
  const wallFaces = design?.finishes.filter((f) => "wallId" in f).length ?? 0;
  const groups = new Map<string, { asset: CatalogueAsset; count: number }>();
  for (const item of design?.items ?? []) {
    const a = asset(item);
    if (!a) continue;
    const key = a.assetId + "@" + a.revision;
    groups.set(key, { asset: a, count: (groups.get(key)?.count ?? 0) + 1 });
  }
  const furniture = [...groups.values()];
  return {
    rows,
    wallFaces,
    furniture,
    pieces: furniture.reduce((n, g) => n + g.count, 0),
    floors: rows.filter((r) => r.floor).length,
  };
}

function Swatch({ asset }: { asset: CatalogueAsset }) {
  return asset.color ? (
    <i className="quote-swatch" style={{ background: asset.color }} />
  ) : (
    <img
      className="quote-swatch"
      alt=""
      loading="lazy"
      src={fileUrl(asset, "thumbnail")}
    />
  );
}

/** Right-panel recap with the way forward to a quote. */
export function DesignSummary({
  design,
  rooms,
  onQuote,
}: {
  design: DesignState | undefined;
  rooms: RoomInfo[];
  onQuote: () => void;
}) {
  const s = summarise(design, rooms);
  return (
    <section className="quote-summary" aria-label="Design summary">
      <h2>Your design</h2>
      <dl className="quote-stats">
        <div>
          <dt>Floors</dt>
          <dd>
            {s.floors}/{rooms.length}
          </dd>
        </div>
        <div>
          <dt>Wall faces</dt>
          <dd>{s.wallFaces}</dd>
        </div>
        <div>
          <dt>Furniture</dt>
          <dd>{s.pieces}</dd>
        </div>
      </dl>
      {s.furniture.length > 0 && (
        <ul className="quote-list">
          {s.furniture.map(({ asset, count }) => (
            <li key={asset.assetId + asset.revision}>
              <Swatch asset={asset} />
              <span>{asset.name}</span>
              <b>×{count}</b>
            </li>
          ))}
        </ul>
      )}
      {s.pieces + s.floors + s.wallFaces === 0 && (
        <p className="quote-empty">
          Pick finishes and drag furniture into your rooms. They appear here.
        </p>
      )}
      <button
        className="fp-review quote-cta"
        disabled={!design}
        onClick={onQuote}
      >
        Request a quote →
      </button>
    </section>
  );
}

/** Full-screen quote request. It is a preview: nothing is sent anywhere yet. */
export function QuoteRequest({
  design,
  rooms,
  projectName,
  close,
}: {
  design: DesignState | undefined;
  rooms: RoomInfo[];
  projectName: string;
  close: () => void;
}) {
  const s = summarise(design, rooms);
  const [sent, setSent] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [sent]);
  return (
    <div
      className="quote-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quote-title"
      onKeyDown={(e) => e.key === "Escape" && close()}
    >
      <div className="quote-sheet">
        <header>
          <h1 id="quote-title" tabIndex={-1} ref={heading}>
            {sent ? "Request received" : "Request a quote"}
          </h1>
          <button onClick={close} aria-label="Close">
            ×
          </button>
        </header>
        {sent ? (
          <div className="quote-done">
            <p>
              Thanks. This is a preview of the quote step, so nothing was sent
              to the NestLIKE team yet. When it is connected, a representative
              will contact you about <strong>{projectName}</strong>.
            </p>
            <button className="fp-review" onClick={close}>
              Back to the design
            </button>
          </div>
        ) : (
          <div className="quote-body">
            <section aria-label="What is included">
              <h2>Included in your quote</h2>
              <h3>Rooms</h3>
              <ul className="quote-list">
                {s.rows.map((r) => (
                  <li key={r.id}>
                    {r.floor ? <Swatch asset={r.floor} /> : <i className="quote-swatch" />}
                    <span>
                      {r.name} · {r.area} m²
                      <small>{r.floor ? r.floor.name : "No floor finish"}</small>
                    </span>
                  </li>
                ))}
              </ul>
              <h3>Furniture</h3>
              {s.furniture.length ? (
                <ul className="quote-list">
                  {s.furniture.map(({ asset, count }) => (
                    <li key={asset.assetId + asset.revision}>
                      <Swatch asset={asset} />
                      <span>{asset.name}</span>
                      <b>×{count}</b>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="quote-empty">No furniture placed.</p>
              )}
            </section>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setSent(true);
              }}
            >
              <h2>Your details</h2>
              <label>
                Full name
                <input required autoComplete="name" />
              </label>
              <label>
                Mobile number
                <input
                  required
                  type="tel"
                  autoComplete="tel"
                  inputMode="tel"
                />
              </label>
              <label>
                Email (optional)
                <input type="email" autoComplete="email" />
              </label>
              <fieldset>
                <legend>Best way to reach you</legend>
                <label>
                  <input type="radio" name="how" defaultChecked /> Phone call
                </label>
                <label>
                  <input type="radio" name="how" /> WhatsApp
                </label>
                <label>
                  <input type="radio" name="how" /> Email
                </label>
              </fieldset>
              <label>
                Notes for the designer (optional)
                <textarea rows={3} maxLength={500} />
              </label>
              <button type="submit" className="fp-review">
                Send request
              </button>
              <p className="quote-note">
                Preview only: requests are not delivered yet.
              </p>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
