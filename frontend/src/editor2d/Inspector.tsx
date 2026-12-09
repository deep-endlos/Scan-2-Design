import {
  DEFAULT_CEILING_HEIGHT_MM,
  roomTypeSchema,
  type Level,
  type CadEditableDraft,
  type Opening,
  type StructuralElement,
  type WallNode,
} from "@scan-design/shared";
import { useEffect, useState, type ReactNode } from "react";
import type { EditorCommand, PlanSelection } from "./commands";
import { endpoints, openingError } from "./commands";

const pretty = (value: string) =>
  value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
export const numberValue = (value: string) =>
  value.trim() ? Number(value) : NaN;

export function CeilHeightInput({
  heightMm,
  onApply,
  disabled = false,
}: {
  heightMm: number | null;
  onApply: (heightMm: number) => void;
  disabled?: boolean;
}) {
  const [unit, setUnit] = useState<"mm" | "m" | "ft-in">("mm");
  const [primary, setPrimary] = useState<string>();
  const [inches, setInches] = useState<string>();
  const source = heightMm ?? DEFAULT_CEILING_HEIGHT_MM;
  const [display, remainder] = ceilingDisplay(unit, source);
  const value = primary ?? display;
  const extra = inches ?? remainder;
  const amount = numberValue(value);
  const inchValue = numberValue(extra);
  const converted =
    unit === "mm"
      ? amount
      : unit === "m"
        ? amount * 1000
        : (amount * 12 + inchValue) * 25.4;
  const valid =
    Number.isFinite(converted) &&
    converted > 0 &&
    (unit !== "ft-in" ||
      (Number.isInteger(amount) &&
        amount >= 0 &&
        inchValue >= 0 &&
        inchValue < 12));

  useEffect(() => {
    setPrimary(undefined);
    setInches(undefined);
  }, [heightMm]);

  function changeUnit(next: typeof unit) {
    setUnit(next);
    if (valid && (primary !== undefined || inches !== undefined)) {
      const [first, second] = ceilingDisplay(next, converted);
      setPrimary(first);
      setInches(next === "ft-in" ? second : undefined);
    } else {
      setPrimary(undefined);
      setInches(undefined);
    }
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (valid)
          onApply(
            primary === undefined && inches === undefined ? source : converted,
          );
      }}
    >
      <fieldset disabled={disabled}>
        <legend>Ceiling height</legend>
        <label>
          Display units
          <select
            value={unit}
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (value === "mm" || value === "m" || value === "ft-in")
                changeUnit(value);
            }}
          >
            <option value="mm">Millimetres</option>
            <option value="m">Metres</option>
            <option value="ft-in">Feet and inches</option>
          </select>
        </label>
        <div className="sd2d-fields">
          <label>
            {unit === "ft-in" ? "Feet" : `Height (${unit})`}
            <input
              type="number"
              min="0"
              step={unit === "ft-in" ? 1 : "any"}
              value={value}
              onChange={(event) => setPrimary(event.currentTarget.value)}
            />
          </label>
          {unit === "ft-in" && (
            <label>
              Inches
              <input
                type="number"
                min="0"
                step="any"
                value={extra}
                onChange={(event) => setInches(event.currentTarget.value)}
              />
            </label>
          )}
        </div>
        {heightMm === null && (
          <small>Confirm a height before generating 3D.</small>
        )}
        <button type="submit" disabled={!valid}>
          {heightMm === null ? "Confirm height" : "Apply height"}
        </button>
      </fieldset>
    </form>
  );
}

function ceilingDisplay(
  unit: "mm" | "m" | "ft-in",
  mm: number,
): [string, string] {
  if (unit === "mm") return [String(mm), "0"];
  if (unit === "m") return [String(mm / 1000), "0"];
  const totalInches = Number((mm / 25.4).toFixed(8));
  const feet = Math.floor(totalInches / 12);
  return [String(feet), String(Number((totalInches - feet * 12).toFixed(8)))];
}

export function EntityPicker({
  level,
  cadLevel,
  selection,
  onSelect,
}: {
  level: Level;
  cadLevel?: CadEditableDraft["level"] | undefined;
  selection: PlanSelection | null;
  onSelect: (selection: PlanSelection | null) => void;
}) {
  const counts = new Map<string, number>();
  const groups = [
    {
      label: "Walls",
      type: "wall",
      entries: level.walls.map((item, i) => ({
        id: item.id,
        name: `Wall ${i + 1}`,
      })),
    },
    {
      label: "Nodes",
      type: "node",
      entries: level.nodes.map((item, i) => ({
        id: item.id,
        name: `Node ${i + 1}`,
      })),
    },
    {
      label: "Openings",
      type: "opening",
      entries: (cadLevel?.openings ?? level.openings).map(({ id, kind }) => {
        const number = (counts.get(kind) ?? 0) + 1;
        counts.set(kind, number);
        return { id, name: `${pretty(kind)} ${number}` };
      }),
    },
    {
      label: "Rooms",
      type: "room",
      entries: level.rooms.map((item, i) => ({
        id: item.id,
        name: item.label || (item.type ? pretty(item.type) : `Room ${i + 1}`),
      })),
    },
    {
      label: "Structure",
      type: "structural",
      entries: (cadLevel?.structural ?? level.structural).map((item, i) => ({
        id: item.id,
        name: `${pretty(item.kind)} ${i + 1}`,
      })),
    },
  ] as const;
  const selected = selection
    ? JSON.stringify([selection.type, selection.id])
    : "";
  return (
    <label>
      Plan element
      <select
        value={selected}
        onChange={(event) => {
          const value = event.currentTarget.value;
          for (const group of groups) {
            const entry = group.entries.find(
              ({ id }) => JSON.stringify([group.type, id]) === value,
            );
            if (entry) {
              onSelect({ type: group.type, id: entry.id });
              return;
            }
          }
          onSelect(null);
        }}
      >
        <option value="">None selected</option>
        {groups
          .filter(({ entries }) => entries.length)
          .map(({ label, type, entries }) => (
            <optgroup key={type} label={label}>
              {entries.map(({ id, name }) => (
                <option key={id} value={JSON.stringify([type, id])}>
                  {name}
                </option>
              ))}
            </optgroup>
          ))}
      </select>
    </label>
  );
}

function MmForm({
  title,
  fields,
  onSubmit,
  action = "Apply",
}: {
  title: string;
  fields: { label: string; value: number; allowNegative?: boolean }[];
  onSubmit: (values: number[]) => void;
  action?: string;
}) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        onSubmit(
          fields.map(({ label }) => numberValue(String(data.get(label) ?? ""))),
        );
      }}
    >
      <fieldset>
        <legend>{title}</legend>
        <div className="sd2d-fields">
          {fields.map(({ label, value, allowNegative }) => (
            <label key={label}>
              {label}
              <input
                type="number"
                name={label}
                defaultValue={value}
                min={allowNegative ? undefined : 0}
                step="any"
                required
              />
            </label>
          ))}
        </div>
        <button type="submit">{action}</button>
      </fieldset>
    </form>
  );
}

function nodeFields(node: WallNode) {
  return [
    { label: "X (mm)", value: node.x, allowNegative: true },
    { label: "Y (mm)", value: node.y, allowNegative: true },
  ];
}

export function SelectionInspector({
  level,
  selection,
  dispatch,
  onAddOpening,
}: {
  level: Level;
  selection: PlanSelection | null;
  dispatch: (command: EditorCommand) => boolean;
  onAddOpening: (id: string) => void;
}) {
  if (!selection) return null;
  const { id, type } = selection;
  if (type === "wall") {
    const wall = level.walls.find((wall) => wall.id === id);
    if (!wall) return null;
    return (
      <>
        <MmForm
          key={`${id}:${wall.thicknessMm}`}
          title="Wall"
          fields={[{ label: "Thickness (mm)", value: wall.thicknessMm }]}
          onSubmit={([thicknessMm = NaN]) =>
            dispatch({ type: "wall-thickness", id, thicknessMm })
          }
        />
        <button type="button" onClick={() => onAddOpening(id)}>
          Add opening
        </button>
      </>
    );
  }
  if (type === "node") {
    const node = level.nodes.find((node) => node.id === id);
    return (
      node && (
        <MmForm
          key={`${id}:${node.x}:${node.y}`}
          title="Node position"
          fields={nodeFields(node)}
          onSubmit={([x = NaN, y = NaN]) =>
            dispatch({ type: "move-node", id, point: { x, y } })
          }
        />
      )
    );
  }
  if (type === "room") {
    const room = level.rooms.find((room) => room.id === id);
    return (
      room && (
        <label>
          Room type
          <select
            value={room.type ?? ""}
            onChange={(event) => {
              const parsed = roomTypeSchema.safeParse(
                event.currentTarget.value,
              );
              dispatch({
                type: "room-type",
                id,
                roomType: parsed.success ? parsed.data : null,
              });
            }}
          >
            <option value="">Unassigned</option>
            {roomTypeSchema.options.map((roomType) => (
              <option key={roomType} value={roomType}>
                {pretty(roomType)}
              </option>
            ))}
          </select>
        </label>
      )
    );
  }
  return null;
}

export function OpeningFields({
  opening,
  level,
  onPreview,
  onApply,
  onCancel,
  kind,
}: {
  opening: Opening;
  level: Level;
  onPreview: (opening: Opening | null) => void;
  onApply: (opening: Opening) => void;
  onCancel?: () => void;
  kind: "new" | "existing";
}) {
  const [draft, setDraft] = useState(opening);
  const [fields, setFields] = useState<Partial<Record<OpeningNumber, string>>>(
    {},
  );
  const error = openingError(level, draft);
  const update = (patch: Partial<Opening>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onPreview(openingError(level, next) ? null : next);
  };
  const wall = level.walls.find(({ id }) => id === opening.wallId);
  const length = wall && endpoints(level, wall)?.length;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!error) onApply(draft);
      }}
    >
      <fieldset>
        <legend>{kind === "new" ? "New opening" : "Opening"}</legend>
        <label>
          Opening type
          <select
            value={draft.kind}
            onChange={(event) => {
              const type = event.currentTarget.value;
              if (
                type === "door" ||
                type === "window" ||
                type === "arch" ||
                type === "opening"
              ) {
                if (type === "door")
                  setFields((current) => ({ ...current, sillHeightMm: "0" }));
                update(
                  type === "door"
                    ? { kind: type, sillHeightMm: 0 }
                    : { kind: type, swing: undefined },
                );
              }
            }}
          >
            <option value="door">Door</option>
            <option value="window">Window</option>
            <option value="arch">Arch</option>
            <option value="opening">Opening</option>
          </select>
        </label>
        <div className="sd2d-fields">
          {openingNumbers.map(([field, label]) => (
            <label key={field}>
              {label}
              <input
                type="number"
                min="0"
                step="any"
                required
                value={fields[field] ?? String(draft[field])}
                disabled={field === "sillHeightMm" && draft.kind === "door"}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setFields((current) => ({ ...current, [field]: value }));
                  update({ [field]: numberValue(value) });
                }}
              />
            </label>
          ))}
        </div>
        {length !== undefined && (
          <small>
            Wall length {Math.round(length)} mm. Offset is measured from its
            start node.
          </small>
        )}
        {error && <small role="status">{error}</small>}
        <div className="sd2d-actions">
          <button type="submit" disabled={Boolean(error)}>
            {kind === "new" ? "Place opening" : "Apply opening"}
          </button>
          {onCancel && (
            <button type="button" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      </fieldset>
    </form>
  );
}

type OpeningNumber = "offsetMm" | "widthMm" | "heightMm" | "sillHeightMm";
const openingNumbers: [OpeningNumber, string][] = [
  ["offsetMm", "Offset (mm)"],
  ["widthMm", "Width (mm)"],
  ["heightMm", "Opening height (mm)"],
  ["sillHeightMm", "Sill (mm)"],
];

export function StructuralAlerts({
  items,
  selectedId,
  onSelect,
  dispatch,
  showElevations = false,
}: {
  items: StructuralElement[];
  selectedId: string | undefined;
  onSelect: (selection: PlanSelection) => void;
  dispatch: (command: EditorCommand) => boolean;
  showElevations?: boolean;
}) {
  const pending = items.filter(({ status }) => status === "suggested");
  const selected = items.find(({ id }) => id === selectedId);
  let controls: ReactNode;
  if (selected) {
    const {
      id,
      geometry: { widthMm, depthMm },
    } = selected;
    controls = (
      <>
        <MmForm
          key={`${id}:${widthMm}:${depthMm}`}
          title={`${pretty(selected.kind)} dimensions`}
          fields={[
            { label: "Width (mm)", value: widthMm },
            { label: "Depth (mm)", value: depthMm },
          ]}
          onSubmit={([widthMm = NaN, depthMm = NaN]) =>
            dispatch({ type: "structural-size", id, widthMm, depthMm })
          }
        />
        {showElevations && (
          <MmForm
            key={`${id}:${selected.elevation.bottomMm}:${selected.elevation.topMm}`}
            title="Structural elevations"
            fields={[
              { label: "Bottom (mm)", value: selected.elevation.bottomMm },
              { label: "Top (mm)", value: selected.elevation.topMm },
            ]}
            onSubmit={([bottomMm = NaN, topMm = NaN]) =>
              dispatch({ type: "structural-elevation", id, bottomMm, topMm })
            }
          />
        )}
        <div className="sd2d-actions">
          <button
            type="button"
            disabled={selected.status === "confirmed"}
            onClick={() =>
              dispatch({ type: "structural-status", id, status: "confirmed" })
            }
          >
            Confirm
          </button>
          <button
            type="button"
            disabled={selected.status === "dismissed"}
            onClick={() =>
              dispatch({ type: "structural-status", id, status: "dismissed" })
            }
          >
            Dismiss
          </button>
        </div>
      </>
    );
  }
  return (
    <section className="sd2d-alerts" aria-label="Structural alerts">
      <h3>Structural alerts</h3>
      {pending.length ? (
        <ul>
          {pending.map((item, index) => (
            <li key={item.id}>
              <button
                type="button"
                aria-pressed={item.id === selectedId}
                onClick={() => onSelect({ type: "structural", id: item.id })}
              >
                {pretty(item.kind)} suggestion {index + 1}
              </button>
              {item.reason && <small>{item.reason}</small>}
            </li>
          ))}
        </ul>
      ) : (
        <p>No unresolved suggestions.</p>
      )}
      {controls}
    </section>
  );
}
