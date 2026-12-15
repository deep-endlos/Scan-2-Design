import { alignWallEndpoints } from "@scan-design/shared/geometry";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Group, Layer, Line, Stage } from "./canvasPrimitives";
import type { KonvaEventObject } from "konva/lib/Node";
import type {
  CadEditableDraft,
  CadPlanCamera,
  Level,
  Point,
} from "@scan-design/shared";
import {
  Grid,
  IssueMarker,
  levelBounds,
  PlanDrawing,
  RasterImage,
  selectedColor,
} from "./PlanDrawing";
import {
  cadPlanForCamera,
  cameraForCadPlan,
  fitPlan,
  flipY,
  screenToPlan,
  zoomAt,
  type Camera,
} from "./coordinates";
import type { PlanSelection } from "./commands";
import "./editor.css";

export interface PlanCanvasProps {
  overlay?: HTMLElement | null | undefined;
  level: Level;
  cadLevel?: CadEditableDraft["level"] | undefined;
  underlayUrl?: string | undefined;
  height?: number | undefined;
  selection?: PlanSelection | null;
  onSelect?: (selection: PlanSelection | null) => void;
  onPlanClick?: (point: Point, mmPerScreenPixel: number) => void;
  onPlanHover?: (point: Point, mmPerScreenPixel: number) => void;
  onMoveNode?: (id: string, point: Point) => void;
  draftWall?: { start: Point; end: Point } | null;
  issuePoint?: Point | undefined;
  mode?: "select" | "pan" | "wall";
  cadCamera?: CadPlanCamera | undefined;
  onCadCameraChange?: ((camera: CadPlanCamera) => void) | undefined;
}

export function useViewportWidth(target?: HTMLElement | null) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = target ?? container.current;
    if (!element) return;
    const update = () => setWidth(Math.floor(element.clientWidth));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [target]);
  return { container, width };
}

export function useRasterImage(url: string | undefined) {
  const [loaded, setLoaded] = useState<{
    url: string;
    image?: HTMLImageElement;
  }>();
  useEffect(() => {
    if (!url) return;
    const image = new window.Image();
    image.onload = () => setLoaded({ url, image });
    image.onerror = () => setLoaded({ url });
    image.src = url;
    return () => {
      image.onload = image.onerror = null;
    };
  }, [url]);
  return {
    image: loaded?.url === url ? loaded?.image : undefined,
    failed: url !== undefined && loaded?.url === url && !loaded.image,
  };
}

/** Remount for a different project. The view is retained while the same level is edited. */
export function PlanCanvas(props: PlanCanvasProps) {
  return <LevelCanvas key={props.level.id} {...props} />;
}

function LevelCanvas({
  level,
  cadLevel,
  underlayUrl,
  selection = null,
  height: requestedHeight = 520,
  overlay,
  onSelect,
  onPlanClick,
  onPlanHover,
  onMoveNode,
  draftWall,
  issuePoint,
  mode = "select",
  cadCamera,
  onCadCameraChange,
}: PlanCanvasProps) {
  const { container, width } = useViewportWidth(overlay);
  const [overlayHeight, setOverlayHeight] = useState(0);
  const [dimensions, setDimensions] = useState(true);
  const [labels, setLabels] = useState(true);
  const [opacity, setOpacity] = useState(35);
  useLayoutEffect(() => {
    if (!overlay) return;
    const update = () => setOverlayHeight(overlay.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(overlay);
    return () => observer.disconnect();
  }, [overlay]);
  const height = overlay ? overlayHeight : requestedHeight;
  const [camera, setCamera] = useState<Camera>();
  const [grid, setGrid] = useState(true);
  const [drag, setDrag] = useState<{ id: string; point: Point }>();
  const pan = useRef<{ anchor: Point; camera: Camera; moved: boolean } | null>(
    null,
  );
  const suppressClick = useRef(false);
  const { image, failed } = useRasterImage(underlayUrl);
  const bounds = useMemo(
    () => levelBounds(level, image, cadLevel),
    [level, image, cadLevel],
  );
  const viewport = { width, height };
  const fitted = fitPlan(viewport, bounds);
  const view = cadCamera
    ? cameraForCadPlan(cadCamera, viewport)
    : (camera ?? fitted);
  const setView = (next: Camera) => {
    setCamera(next);
    if (cadCamera && width)
      onCadCameraChange?.(cadPlanForCamera(next, viewport));
  };
  useLayoutEffect(() => {
    if (cadCamera && width)
      setCamera(cameraForCadPlan(cadCamera, { width, height }));
  }, [width, height, cadCamera]);
  useLayoutEffect(() => {
    if (
      camera ||
      !width ||
      (underlayUrl && level.underlay && !image && !failed)
    )
      return;
    setCamera(fitted);
  }, [camera, width, underlayUrl, level.underlay, image, failed, fitted]);
  const fit = () => setView(fitted);
  const zoom = (factor: number) =>
    setView(zoomAt(view, { x: width / 2, y: height / 2 }, factor));
  const displayedLevel = useMemo(() => {
    const preview = drag
      ? {
          ...level,
          nodes: level.nodes.map((node) =>
            node.id === drag.id ? { ...node, ...drag.point } : node,
          ),
        }
      : level;
    return cadLevel ? preview : alignWallEndpoints(preview);
  }, [level, cadLevel, drag]);

  const pick = useCallback(
    (item: PlanSelection) => {
      if (mode === "select" && !pan.current && !suppressClick.current)
        onSelect?.(item);
    },
    [mode, onSelect],
  );

  const previewNode = useCallback(
    (id: string, point: Point) => setDrag({ id, point }),
    [],
  );
  const moveNode = useCallback(
    (id: string, point: Point) => {
      setDrag(undefined);
      onMoveNode?.(id, point);
    },
    [onMoveNode],
  );

  function handleClick(event: KonvaEventObject<Event>) {
    const stage = event.target.getStage();
    const pointer = stage?.getPointerPosition();
    if (!pointer || suppressClick.current || mode === "pan") return;
    if (mode === "wall")
      onPlanClick?.(screenToPlan(pointer, view), 1 / view.scale);
    else if (event.target === stage) onSelect?.(null);
  }

  const mount = (canvas: React.ReactElement) =>
    overlay ? createPortal(canvas, overlay) : canvas;
  return (
    <section className="sd2d-view" aria-label="Plan canvas">
      <div className="sd2d-actions" role="group" aria-label="View controls">
        <button type="button" onClick={fit}>
          Fit to view
        </button>
        <button type="button" onClick={() => zoom(1.25)} aria-label="Zoom in">
          +
        </button>
        <button type="button" onClick={() => zoom(0.8)} aria-label="Zoom out">
          −
        </button>
        <button
          type="button"
          aria-pressed={grid}
          onClick={() => setGrid(!grid)}
        >
          Grid
        </button>
        <button
          type="button"
          aria-pressed={dimensions}
          onClick={() => setDimensions(!dimensions)}
        >
          Dimensions
        </button>
        <button
          type="button"
          aria-pressed={labels}
          onClick={() => setLabels(!labels)}
        >
          Room labels
        </button>
        {overlay && (
          <label className="sd2d-inline">
            CAD opacity
            <input
              type="range"
              min="0"
              max="100"
              value={opacity}
              onChange={(event) => setOpacity(Number(event.target.value))}
            />
            {opacity}%
          </label>
        )}
      </div>
      {mount(
        <div
          ref={container}
          className="sd2d-canvas"
          data-plan-viewport
          data-overlay={overlay ? "true" : undefined}
          tabIndex={0}
          aria-label="Floor plan. Use arrow keys to pan and plus or minus to zoom."
          onPointerDown={() =>
            container.current?.focus({ preventScroll: true })
          }
          style={{
            height,
            ...(overlay
              ? {
                  backgroundColor:
                    "rgba(236, 240, 243, " + (1 - opacity / 100) + ")",
                }
              : {}),
            cursor:
              mode === "pan"
                ? "grab"
                : mode === "wall"
                  ? "crosshair"
                  : undefined,
          }}
          onKeyDown={(event) => {
            const amount = event.shiftKey ? 100 : 30;
            const steps: Partial<Record<string, Point>> = {
              ArrowUp: { x: 0, y: amount },
              ArrowDown: { x: 0, y: -amount },
              ArrowLeft: { x: amount, y: 0 },
              ArrowRight: { x: -amount, y: 0 },
            };
            const step = steps[event.key];
            if (step) {
              event.preventDefault();
              setView({ ...view, x: view.x + step.x, y: view.y + step.y });
            } else if (["+", "=", "-"].includes(event.key)) {
              event.preventDefault();
              zoom(event.key === "-" ? 0.8 : 1.25);
            } else if (event.key.toLowerCase() === "f") {
              event.preventDefault();
              fit();
            }
          }}
        >
          {width > 0 && height > 0 && (
            <Stage
              width={width}
              height={height}
              onWheel={(event) => {
                event.evt.preventDefault();
                const pointer = event.target.getStage()?.getPointerPosition();
                if (!pointer) return;
                const { deltaMode, deltaY } = event.evt;
                const delta =
                  deltaY *
                  (deltaMode === 1 ? 16 : deltaMode === 2 ? height : 1);
                const factor = Math.exp(
                  -Math.max(-250, Math.min(250, delta)) * 0.002,
                );
                if (cadCamera) setView(zoomAt(view, pointer, factor));
                else
                  setCamera((previous) =>
                    zoomAt(previous ?? fitted, pointer, factor),
                  );
              }}
              onPointerDown={(event) => {
                suppressClick.current = false;
                const point = event.target.getStage()?.getPointerPosition();
                if (point && (mode === "pan" || event.evt.button === 1)) {
                  event.evt.preventDefault();
                  pan.current = { anchor: point, camera: view, moved: false };
                  setCamera(view);
                } else if (mode === "wall") {
                  setCamera(view);
                }
              }}
              onPointerMove={(event) => {
                const point = event.target.getStage()?.getPointerPosition();
                if (!point) return;
                const active = pan.current;
                if (active) {
                  const dx = point.x - active.anchor.x;
                  const dy = point.y - active.anchor.y;
                  if (dx || dy) active.moved = true;
                  setView({
                    ...active.camera,
                    x: active.camera.x + dx,
                    y: active.camera.y + dy,
                  });
                } else if (mode === "wall") {
                  onPlanHover?.(screenToPlan(point, view), 1 / view.scale);
                }
              }}
              onPointerUp={() => {
                suppressClick.current = pan.current?.moved ?? false;
                pan.current = null;
              }}
              onPointerCancel={() => {
                pan.current = null;
              }}
              onPointerLeave={() => {
                if (pan.current) suppressClick.current = true;
                pan.current = null;
              }}
              onClick={handleClick}
              onTap={handleClick}
            >
              <Layer listening={false}>
                {grid && (
                  <Grid
                    left={view.x}
                    top={view.y}
                    width={width}
                    height={height}
                    scale={view.scale}
                  />
                )}
                {image && level.underlay && (
                  <Group
                    x={view.x}
                    y={view.y}
                    scaleX={view.scale}
                    scaleY={view.scale}
                  >
                    <RasterImage image={image} underlay={level.underlay} />
                  </Group>
                )}
              </Layer>
              <Layer>
                <Group
                  x={view.x}
                  y={view.y}
                  scaleX={view.scale}
                  scaleY={view.scale}
                >
                  <PlanDrawing
                    level={displayedLevel}
                    dimensions={dimensions}
                    labels={labels}
                    cadLevel={cadLevel}
                    scale={view.scale}
                    selection={selection}
                    canDrag={mode === "select" && Boolean(onMoveNode)}
                    showNodes={Boolean(onSelect)}
                    onPick={pick}
                    onNodePreview={previewNode}
                    onNodeMove={moveNode}
                  />
                  {draftWall && (
                    <Line
                      points={[
                        flipY(draftWall.start),
                        flipY(draftWall.end),
                      ].flatMap(({ x, y }) => [x, y])}
                      stroke={selectedColor}
                      strokeWidth={2 / view.scale}
                      dash={[7 / view.scale, 4 / view.scale]}
                      listening={false}
                    />
                  )}
                  {issuePoint && (
                    <IssueMarker point={issuePoint} scale={view.scale} />
                  )}
                </Group>
              </Layer>
            </Stage>
          )}
        </div>,
      )}
      {failed && <p role="alert">The plan image could not be loaded.</p>}
    </section>
  );
}
