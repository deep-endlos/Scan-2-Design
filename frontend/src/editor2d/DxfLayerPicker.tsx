import { useMemo, useState } from "react";
import { Circle, Group, Layer, Line, Stage } from "./canvasPrimitives";
import {
  dxfUnitsSchema,
  layerRoleSchema,
  normalizeSourceRequestSchema,
  type DxfInfo,
  type DxfUnits,
  type LayerPreview,
  type LayerRole,
  type NormalizeSourceRequest,
  type Point,
} from "@scan-design/shared";
import { boundsOf, fitPlan } from "./coordinates";
import { useViewportWidth } from "./PlanCanvas";
import "./editor.css";

export interface DxfLayerPickerProps {
  info: DxfInfo;
  preview?: LayerPreview;
  onNormalize: (request: NormalizeSourceRequest) => void;
  busy?: boolean;
  error?: string;
}

const palette = [
  "#385771",
  "#097b69",
  "#a04422",
  "#744795",
  "#9b3059",
  "#256a97",
] as const;
const pointsFor = (ring: Point[]) => ring.flatMap(({ x, y }) => [x, -y]);

export function DxfLayerPicker({
  info,
  preview,
  onNormalize,
  busy,
  error,
}: DxfLayerPickerProps) {
  const { container, width } = useViewportWidth();
  const height = 280;
  const [roles, setRoles] = useState(new Map<string, LayerRole>());
  const [hidden, setHidden] = useState(new Set<string>());
  const [units, setUnits] = useState<DxfUnits>(info.units);
  const [confirmed, setConfirmed] = useState(false);
  const [doubleLine, setDoubleLine] = useState(true);
  const colors = useMemo(
    () =>
      new Map(
        info.layers.map(({ name, color }, index) => [
          name,
          color ?? palette[index % palette.length] ?? palette[0],
        ]),
      ),
    [info.layers],
  );
  const primitives = preview?.primitives;
  const bound = useMemo(
    () =>
      preview?.bbox ??
      info.bbox ??
      boundsOf(
        (primitives ?? []).flatMap((primitive) => {
          if (primitive.kind === "segment") return [primitive.a, primitive.b];
          if (primitive.kind === "polyline") return primitive.points;
          const { center, radius } = primitive;
          return [
            { x: center.x - radius, y: center.y - radius },
            { x: center.x + radius, y: center.y + radius },
          ];
        }),
      ),
    [info.bbox, preview?.bbox, primitives],
  );
  const camera = fitPlan({ width, height }, bound, Infinity);
  const hasWall = info.layers.some(
    ({ name, suggestedRole }) => (roles.get(name) ?? suggestedRole) === "wall",
  );

  return (
    <section className="sd2d-source" aria-label="DXF layer picker">
      <div
        ref={container}
        className="sd2d-canvas"
        style={{ height }}
        aria-label="DXF layer preview"
      >
        {width > 0 && primitives?.length ? (
          <Stage width={width} height={height}>
            <Layer listening={false}>
              <Group
                x={camera.x}
                y={camera.y}
                scaleX={camera.scale}
                scaleY={camera.scale}
              >
                {primitives.map((primitive, index) => {
                  if (hidden.has(primitive.layer)) return null;
                  const stroke = colors.get(primitive.layer) ?? palette[0];
                  const style = { stroke, strokeWidth: 1.4 / camera.scale };
                  switch (primitive.kind) {
                    case "segment":
                      return (
                        <Line
                          key={index}
                          {...style}
                          points={pointsFor([primitive.a, primitive.b])}
                        />
                      );
                    case "polyline":
                      return (
                        <Line
                          key={index}
                          {...style}
                          points={pointsFor(primitive.points)}
                          closed={primitive.closed}
                        />
                      );
                    case "circle":
                      return (
                        <Circle
                          key={index}
                          {...style}
                          x={primitive.center.x}
                          y={-primitive.center.y}
                          radius={primitive.radius}
                        />
                      );
                  }
                })}
              </Group>
            </Layer>
          </Stage>
        ) : (
          <p>
            {preview
              ? "No preview geometry is available."
              : "Layer preview is unavailable."}
          </p>
        )}
      </div>
      {preview?.truncated && <p>The preview shows a subset of the drawing.</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || !confirmed || !hasWall) return;
          const request = normalizeSourceRequestSchema.safeParse({
            layerMap: Object.fromEntries(
              info.layers.map(({ name, suggestedRole }) => [
                name,
                roles.get(name) ?? suggestedRole,
              ]),
            ),
            units,
            options: { wallMode: doubleLine ? "double_line" : "centerline" },
          });
          if (request.success) onNormalize(request.data);
        }}
      >
        <fieldset disabled={busy}>
          <legend>Layer roles</legend>
          <table className="sd2d-layers">
            <thead>
              <tr>
                <th scope="col">Layer</th>
                <th scope="col">Preview</th>
                <th scope="col">Role</th>
              </tr>
            </thead>
            <tbody>
              {info.layers.map(({ name, suggestedRole, entityCounts }) => (
                <tr key={name}>
                  <th scope="row">
                    <span
                      className="sd2d-swatch"
                      aria-hidden="true"
                      style={{ background: colors.get(name) }}
                    />
                    {name}
                    <small>
                      {Object.values(entityCounts).reduce(
                        (total, count) => total + count,
                        0,
                      )}{" "}
                      entities
                    </small>
                  </th>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Show ${name} in preview`}
                      checked={!hidden.has(name)}
                      onChange={(event) => {
                        const next = new Set(hidden);
                        if (event.currentTarget.checked) next.delete(name);
                        else next.add(name);
                        setHidden(next);
                      }}
                    />
                  </td>
                  <td>
                    <select
                      aria-label={`Role for ${name}`}
                      value={roles.get(name) ?? suggestedRole}
                      onChange={(event) => {
                        const parsed = layerRoleSchema.safeParse(
                          event.currentTarget.value,
                        );
                        if (parsed.success)
                          setRoles(new Map(roles).set(name, parsed.data));
                      }}
                    >
                      {layerRoleSchema.options.map((role) => (
                        <option key={role} value={role}>
                          {role}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <label>
            Drawing units
            <select
              value={units}
              onChange={(event) => {
                const parsed = dxfUnitsSchema.safeParse(
                  event.currentTarget.value,
                );
                if (parsed.success) {
                  setUnits(parsed.data);
                  setConfirmed(false);
                }
              }}
            >
              {dxfUnitsSchema.options.map((unit) => (
                <option key={unit} value={unit}>
                  {unit}
                </option>
              ))}
            </select>
          </label>
          {info.unitSource === "guess" && (
            <small>
              Verify the estimated drawing units against the original plan.
            </small>
          )}
          <label className="sd2d-inline">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.currentTarget.checked)}
            />{" "}
            Confirm drawing units
          </label>
          <label className="sd2d-inline">
            <input
              type="checkbox"
              checked={doubleLine}
              onChange={(event) => setDoubleLine(event.currentTarget.checked)}
            />{" "}
            Double-line walls
          </label>
          {!hasWall && (
            <p role="status">Assign at least one layer the wall role.</p>
          )}
          <button type="submit" disabled={!confirmed || !hasWall}>
            {busy ? "Submitting layers…" : "Normalize drawing"}
          </button>
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
