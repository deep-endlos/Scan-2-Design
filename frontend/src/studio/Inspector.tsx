import { roomTypeSchema, type Level, type Point } from "@scan-design/shared";
import { labels } from "./Catalog";
import { dist } from "./model";
import { floorHost } from "@scan-design/shared/geometry";
import { arcInfo, arcOf, polygonArea } from "./structure-edit";

type OpeningStyleFields=Pick<Level["openings"][number],"kind"|"windowStyle"|"swing">;
export function OpeningStyle({item,onChange}:{item:OpeningStyleFields;onChange:(patch:Partial<OpeningStyleFields>)=>void}){
  if(item.kind!=="door" && item.kind!=="window")return null;
  const door=item.kind==="door";
  const swings=["left","right","double","sliding"] as const;
  const styles=["normal","linear","bay","french"] as const;
  return <label>Style<select value={door?item.swing??"left":item.windowStyle??"normal"}
    onChange={e=>{
      const v=e.target.value;
      if(door)onChange({swing:swings.find(k=>k===v)});
      else onChange({windowStyle:styles.find(k=>k===v&&k!=="normal") as OpeningStyleFields["windowStyle"]});
    }}>
    {(door?swings:styles).map(k=><option key={k} value={k}>{k[0]!.toUpperCase()+k.slice(1)}</option>)}
  </select></label>
}
export function Inspector({
  level: l,
  id,
  change,
  remove,
  deselect,
}: {
  level: Level;
  id: string | undefined;
  change: (l: Level) => void;
  remove: () => void;
  deselect: () => void;
}) {
  const wall = l.walls.find((w) => w.id === id),
    room = l.rooms.find((r) => r.id === id),
    o = l.openings.find((o) => o.id === id),
    s = l.structural.find((s) => s.id === id),
    f = l.fixtures?.find((f) => f.id === id),
    n = l.nodes.find((n) => n.id === id),
    zone = l.outdoorAreas?.find((z) => z.id === id);
  const arc = wall ? arcOf(l, wall.id) : undefined;
  const arcGeometry = arc && arcInfo(arc.points);
  const setArcWalls = (patch: { thicknessMm?: number; heightMm?: number }) =>
    change({
      ...l,
      walls: l.walls.map((w) =>
        arc?.wallIds.includes(w.id) ? { ...w, ...patch } : w,
      ),
    });
  const a = l.nodes.find((n) => n.id === wall?.startNodeId),
    b = l.nodes.find((n) => n.id === wall?.endNodeId);
  function field(
    label: string,
    value: number,
    set: (v: number) => void,
    min = 1,
    unit = "mm",
  ) {
    return (
      <label key={label}>
        {label}
        <span>
          <input
            type="number"
            key={id + label + value}
            defaultValue={+value.toFixed(2)}
            min={min}
            step="any"
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            onBlur={(e) => {
              const num = e.target.valueAsNumber;
              if (
                Number.isFinite(num) &&
                num >= min &&
                num !== +value.toFixed(2)
              )
                set(num);
              e.target.value = String(+value.toFixed(2));
            }}
          />
          {unit}
        </span>
      </label>
    );
  }
  function position(p: Point, update: (p: Point) => void) {
    return (
      <>
        {field("X", p.x, (x) => update({ x, y: p.y }), -1e9)}
        {field("Y", p.y, (y) => update({ x: p.x, y }), -1e9)}
      </>
    );
  }
  const setNode = (nodeId: string, p: Point) =>
    change({
      ...l,
      nodes: l.nodes.map((n) => (n.id === nodeId ? { ...n, ...p } : n)),
    });
  const geometry = s?.geometry;
  const title = arc
    ? "Arc wall"
    : zone
      ? "Outdoor area"
      : wall
    ? "Wall"
    : n
      ? "Wall point"
      : room
        ? "Room"
        : o
          ? o.windowStyle
            ? labels[o.windowStyle]
            : o.kind
          : s
            ? s.kind
            : f
              ? labels[f.kind]
              : "Floor";
  const net =
    l.rooms.reduce((sum, r) => sum + r.areaSqMm, 0) -
    (l.fixtures ?? []).reduce(
      (sum, v) => sum + (v.kind === "void" ? v.widthMm * v.depthMm : 0),
      0,
    );
  const area = (key: string, total: number) =>
    (
      (total -
        (l.fixtures ?? [])
          .filter((f) => f.kind === "void" && floorHost(l, f)?.id === key)
          .reduce((sum, v) => sum + v.widthMm * v.depthMm, 0)) /
      1e6
    ).toFixed(2);
  return (
    <section className="fp-properties">
      <h2>
        {title}
        {id && (
          <button aria-label="Clear selection" onClick={deselect}>
            ×
          </button>
        )}
      </h2>
      {arc && wall && arcGeometry && (
        <>
          <label>
            Radius<strong>{Math.round(arcGeometry.radius)} mm</strong>
          </label>
          <label>
            Sweep<strong>{Math.abs(arcGeometry.sweepDeg).toFixed(1)}°</strong>
          </label>
          <label>
            Length<strong>{Math.round(arcGeometry.lengthMm)} mm</strong>
          </label>
          {field("Thickness", arc.thicknessMm, (thicknessMm) =>
            setArcWalls({ thicknessMm }),
          )}
          {field(
            "Height",
            wall.heightMm ?? l.ceilingHeightMm ?? 2700,
            (heightMm) => setArcWalls({ heightMm }),
          )}
          <p>
            Drag the ends to stretch, the middle grip to bend, the outer grip
            for thickness and the round grip to rotate. Drag the wall to move
            it.
          </p>
        </>
      )}
      {zone && (
        <>
          <label>
            Name
            <input
              key={zone.id + zone.label}
              defaultValue={zone.label}
              maxLength={120}
              onBlur={(e) => {
                const label = e.target.value.trim();
                if (label !== zone.label)
                  change({
                    ...l,
                    outdoorAreas: l.outdoorAreas!.map((z) =>
                      z === zone ? { ...z, label } : z,
                    ),
                  });
              }}
            />
          </label>
          <label>
            Surface
            <select
              value={zone.surface}
              onChange={(e) =>
                change({
                  ...l,
                  outdoorAreas: l.outdoorAreas!.map((z) =>
                    z === zone
                      ? { ...z, surface: e.target.value === "paving" ? "paving" : "lawn" }
                      : z,
                  ),
                })
              }
            >
              <option value="lawn">Lawn</option>
              <option value="paving">Paving</option>
            </select>
          </label>
          <label>
            Area<strong>{(polygonArea(zone.polygon) / 1e6).toFixed(2)} m²</strong>
          </label>
          <p>Drag a corner to reshape, or drag the area to move it.</p>
        </>
      )}
      {wall && !arc && a && b && (
        <>
          {field(
            "Length",
            dist(a, b),
            (length) =>
              setNode(b.id, {
                x: a.x + ((b.x - a.x) * length) / dist(a, b),
                y: a.y + ((b.y - a.y) * length) / dist(a, b),
              }),
            50,
          )}
          {field("Thickness", wall.thicknessMm, (thicknessMm) =>
            change({
              ...l,
              walls: l.walls.map((w) =>
                w === wall ? { ...w, thicknessMm } : w,
              ),
            }),
          )}
          {field(
            "Height",
            wall.heightMm ?? l.ceilingHeightMm ?? 2700,
            (heightMm) =>
              change({
                ...l,
                walls: l.walls.map((w) =>
                  w === wall ? { ...w, heightMm } : w,
                ),
              }),
          )}
          <p>Drag the wall or either endpoint to reshape the plan.</p>
        </>
      )}
      {n && position(n, (p) => setNode(n.id, p))}
      {room && (
        <>
          <label>
            Name
            <input
              key={room.id + room.label}
              defaultValue={room.label}
              onBlur={(e) => {
                const label = e.target.value.trim();
                if (label !== room.label)
                  change({
                    ...l,
                    rooms: l.rooms.map((r) =>
                      r === room ? { ...r, label } : r,
                    ),
                  });
              }}
            />
          </label>
          <label>
            Room type
            <select
              value={room.type ?? ""}
              onChange={(e) => {
                const type = roomTypeSchema.parse(e.target.value);
                change({
                  ...l,
                  rooms: l.rooms.map((r) =>
                    r === room
                      ? {
                          ...r,
                          type,
                          label: r.label || type.replaceAll("_", " "),
                        }
                      : r,
                  ),
                });
              }}
            >
              <option disabled value="">
                Choose
              </option>
              {roomTypeSchema.options.map((t) => (
                <option key={t} value={t}>
                  {t.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </label>
          <label>
            Interior area <strong>{area(room.id, room.areaSqMm)} m²</strong>
          </label>
        </>
      )}
      {o && (
        <>
          {(["widthMm", "heightMm", "offsetMm", "sillHeightMm"] as const).map(
            (key, i) =>
              field(
                ["Width", "Height", "Offset", "Sill height"][i]!,
                o[key],
                (v) =>
                  change({
                    ...l,
                    openings: l.openings.map((x) =>
                      x === o ? { ...o, [key]: v } : x,
                    ),
                  }),
                i < 2 ? 1 : 0,
              ),
          )}
          <OpeningStyle item={o} onChange={style=>change({...l, openings:l.openings.map(x=>x===o?{...o,...style}:x)})}/>
        </>
      )}
      {f && (
        <>
          {(["widthMm", "depthMm", "heightMm", "rotationDeg"] as const).map(
            (key, i) =>
              (f.kind === "round" && (i === 1 || i === 3)) ||
              (f.kind === "void" && i === 2)
                ? null
                : field(
                    i === 0 && f.kind === "round"
                      ? "Diameter"
                      : ["Width", "Depth", "Height", "Rotation"][i]!,
                    f[key],
                    (v) =>
                      change({
                        ...l,
                        fixtures: l.fixtures!.map((x) =>
                          x === f
                            ? {
                                ...f,
                                [key]: v,
                                ...(i === 0 && f.kind === "round"
                                  ? { depthMm: v }
                                  : {}),
                              }
                            : x,
                        ),
                      }),
                    i === 3 ? -360 : 1,
                    i === 3 ? "°" : "mm",
                  ),
          )}
          {position(f.center, (center) =>
            change({
              ...l,
              fixtures: l.fixtures!.map((x) =>
                x === f ? { ...f, center } : x,
              ),
            }),
          )}
        </>
      )}
      {s && geometry?.shape === "rect" && (
        <>
          {(["widthMm", "depthMm", "rotationDeg"] as const).map((key, i) =>
            field(
              ["Width", "Depth", "Rotation"][i]!,
              geometry[key],
              (v) =>
                change({
                  ...l,
                  structural: l.structural.map((x) =>
                    x === s ? { ...s, geometry: { ...geometry, [key]: v } } : x,
                  ),
                }),
              i === 2 ? -360 : 1,
              i === 2 ? "°" : "mm",
            ),
          )}
          {field("Height", s.elevation.topMm - s.elevation.bottomMm, (v) =>
            change({
              ...l,
              structural: l.structural.map((x) =>
                x === s
                  ? {
                      ...s,
                      elevation: {
                        ...s.elevation,
                        topMm: s.elevation.bottomMm + v,
                      },
                    }
                  : x,
              ),
            }),
          )}
          {position(geometry.center, (center) =>
            change({
              ...l,
              structural: l.structural.map((x) =>
                x === s ? { ...s, geometry: { ...geometry, center } } : x,
              ),
            }),
          )}
        </>
      )}
      {id && !room && (
        <button className="fp-delete" onClick={remove}>
          Delete selection
        </button>
      )}
      {!id && (
        <>
          <label>
            Current floor<strong>Ground floor</strong>
          </label>
          <label>
            Net floor area<strong>{(net / 1e6).toFixed(2)} m²</strong>
          </label>
          {field("Room height", l.ceilingHeightMm ?? 2700, (ceilingHeightMm) =>
            change({ ...l, ceilingHeightMm }),
          )}
          <h3>Rooms · {l.rooms.length}</h3>
          {l.rooms.map((r, i) => (
            <label key={r.id}>
              {r.label || r.type || "Room " + (i + 1)}
              <strong>{area(r.id, r.areaSqMm)} m²</strong>
            </label>
          ))}
        </>
      )}
    </section>
  );
}
