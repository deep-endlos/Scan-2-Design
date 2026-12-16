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
import type { KonvaEventObject, Node as KonvaNode } from "konva/lib/Node";
import { bendArc, findArcs, moveArcEnd } from "./arc-chains";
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
  /** Several nodes moved as one edit, such as a curved wall reshaped. */
  onMoveNodes?: (moves: { id: string; point: Point }[]) => void;
  invalidGuide?: boolean;
  guide?: Point | undefined;
  path?: Point[] | undefined;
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
  onMoveNodes,
  draftWall,
  invalidGuide,
  guide,
  path,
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
  const [drag, setDrag] = useState<{ id: string; point: Point }[]>();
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
    const moved = new Map(drag?.map(({ id, point }) => [id, point]));
    const preview = moved.size
      ? {
          ...level,
          nodes: level.nodes.map((node) => {
            const point = moved.get(node.id);
            return point ? { ...node, ...point } : node;
          }),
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

  // Curved walls are runs of short chords. Their inner nodes are hidden and
  // follow the curve; only the ends and one curvature handle are editable.
  const arcs = useMemo(
    () => findArcs(level),
    [level],
  );
  const hiddenNodes = useMemo(
    () => new Set(arcs.flatMap(({ nodeIds }) => nodeIds.slice(1, -1))),
    [arcs],
  );
  const arcHandles = useMemo(
    () => arcs.map((arc) => ({ key: arc.wallIds[0]!, point: arc.mid })),
    [arcs],
  );
  const nodeMoves = useCallback(
    (id: string, point: Point) => {
      const moves = new Map([[id, point]]);
      for (const arc of arcs) {
        if (arc.nodeIds[0] !== id && arc.nodeIds.at(-1) !== id) continue;
        for (const move of moveArcEnd(arc, level, id, point) ?? [])
          moves.set(move.id, move.point);
      }
      return [...moves].map(([id, point]) => ({ id, point }));
    },
    [arcs, level],
  );
  const arcMoves = useCallback(
    (key: string, point: Point) => {
      const arc = arcs.find(({ wallIds }) => wallIds[0] === key);
      return arc && bendArc(arc, level, point);
    },
    [arcs, level],
  );

  // Auto-pan: while a handle is dragged, or a wall is being drawn, near the
  // edge of the view, the plan scrolls towards that edge.
  const viewRef = useRef<Camera | undefined>(undefined);
  const autoPan = useRef<{
    screen: Point;
    target?: KonvaNode | undefined;
    preview: (point: Point) => void;
  } | null>(null);
  const frame = useRef<number | null>(null);
  const setViewRef = useRef<(next: Camera) => void>(() => undefined);
  const panStep = useCallback(() => {
    frame.current = null;
    const active = autoPan.current;
    const current = viewRef.current;
    if (!active || !current) return;
    const margin = 40;
    const speed = (inside: number) =>
      inside >= margin ? 0 : Math.min(24, ((margin - inside) / margin) * 14);
    // Use the part of the canvas inside the browser window. A tall canvas
    // often continues below the fold, and its true edge cannot be reached.
    const rect = container.current?.getBoundingClientRect();
    const left = rect ? Math.max(0, -rect.left) : 0;
    const top = rect ? Math.max(0, -rect.top) : 0;
    const right = rect
      ? Math.min(width, window.innerWidth - rect.left)
      : width;
    const bottom = rect
      ? Math.min(height, window.innerHeight - rect.top)
      : height;
    const { x, y } = active.screen;
    const dx = speed(x - left) - speed(right - x);
    const dy = speed(y - top) - speed(bottom - y);
    if (!dx && !dy) return;
    const next = { ...current, x: current.x + dx, y: current.y + dy };
    viewRef.current = next;
    setViewRef.current(next);
    // Keep the dragged handle under the pointer while the plan moves.
    const plan = screenToPlan(active.screen, next);
    active.target?.position(flipY(plan));
    active.preview(plan);
    frame.current = requestAnimationFrame(panStep);
  }, [width, height, container]);
  const edgePan = useCallback(
    (
      screen: Point,
      preview: (point: Point) => void,
      target?: KonvaNode,
    ) => {
      autoPan.current = { screen, target, preview };
      if (frame.current === null)
        frame.current = requestAnimationFrame(panStep);
    },
    [panStep],
  );
  const stopPan = useCallback(() => {
    autoPan.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  useEffect(() => stopPan, [stopPan]);
  viewRef.current = view;
  setViewRef.current = setView;

  const previewNode = useCallback(
    (id: string, point: Point, target?: KonvaNode) => {
      setDrag(nodeMoves(id, point));
      if (target)
        edgePan(
          target.getAbsolutePosition(),
          (next) => setDrag(nodeMoves(id, next)),
          target,
        );
    },
    [nodeMoves, edgePan],
  );
  const moveNode = useCallback(
    (id: string, point: Point) => {
      stopPan();
      setDrag(undefined);
      const moves = nodeMoves(id, point);
      if (moves.length > 1 && onMoveNodes) onMoveNodes(moves);
      else onMoveNode?.(id, point);
    },
    [nodeMoves, onMoveNode, onMoveNodes, stopPan],
  );
  const previewArc = useCallback(
    (key: string, point: Point, target: KonvaNode) => {
      setDrag(arcMoves(key, point));
      edgePan(
        target.getAbsolutePosition(),
        (next) => setDrag(arcMoves(key, next)),
        target,
      );
    },
    [arcMoves, edgePan],
  );
  const moveArc = useCallback(
    (key: string, point: Point) => {
      stopPan();
      setDrag(undefined);
      const moves = arcMoves(key, point);
      if (moves?.length) onMoveNodes?.(moves);
    },
    [arcMoves, onMoveNodes, stopPan],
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
                const backgroundDrag =
                  mode === "select" &&
                  event.evt.button === 0 &&
                  event.target === event.target.getStage();
                if (
                  point &&
                  (backgroundDrag || mode === "pan" || event.evt.button === 1)
                ) {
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
                  if (!active.moved && Math.hypot(dx, dy) < 3) return;
                  active.moved = true;
                  setView({
                    ...active.camera,
                    x: active.camera.x + dx,
                    y: active.camera.y + dy,
                  });
                } else if (mode === "wall") {
                  onPlanHover?.(screenToPlan(point, view), 1 / view.scale);
                  if (draftWall || path)
                    edgePan(point, (plan) =>
                      onPlanHover?.(plan, 1 / (viewRef.current ?? view).scale),
                    );
                  else stopPan();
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
                if (mode === "wall") stopPan();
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
                    arcs={drag ? findArcs(displayedLevel) : arcs}
                    hiddenNodes={onMoveNodes ? hiddenNodes : undefined}
                    arcHandles={onMoveNodes ? arcHandles : undefined}
                    onArcPreview={previewArc}
                    onArcMove={moveArc}
                  />
                  {guide && (
                    <Line
                      points={[-5, -5, 5, -5, 5, 5, -5, 5].map(
                        (n) => n / view.scale,
                      )}
                      x={guide.x}
                      y={-guide.y}
                      fill="#d8fff4"
                      stroke="#008a74"
                      strokeWidth={2 / view.scale}
                      closed
                      listening={false}
                    />
                  )}
                  {path && (
                    <Line
                      points={path.flatMap((v) => [v.x, -v.y])}
                      stroke="#1b72eb"
                      strokeWidth={3 / view.scale}
                      listening={false}
                    />
                  )}
                  {!path && draftWall && (
                    <Line
                      points={[
                        flipY(draftWall.start),
                        flipY(draftWall.end),
                      ].flatMap(({ x, y }) => [x, y])}
                      stroke={invalidGuide ? "#c11928" : selectedColor}
                      strokeWidth={3 / view.scale}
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
