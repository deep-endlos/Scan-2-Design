import {
  useCallback,
  useMemo,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { cadOpeningFit } from "@scan-design/shared/scene";
import {
  DEFAULT_SNAP_TOLERANCE_MM,
  cadEditableDraftSchema,
  type CadEditableDraft,
  type FloorplanDocument,
  type Opening,
  type Point,
  type Wall,
} from "@scan-design/shared";
import {
  applyEditorCommand,
  closestNode,
  endpoints,
  newOpening,
  openingPlacement,
  selectionExists,
  wallEndpoint,
  type EditorCommand,
  type EditorGeometry,
  type PlanSelection,
} from "./commands";
import {
  CeilHeightInput,
  EntityPicker,
  numberValue,
  OpeningFields,
  SelectionInspector,
  StructuralAlerts,
} from "./Inspector";
import {
  CadDraftFields,
  CadDimensionSuggestions,
  CadStructuralAlerts,
  unknownCadElevation,
} from "./CadDraftFields";
import { dimensionLabel, distance, positive } from "./coordinates";
import { PlanCanvas, type PlanCanvasProps } from "./PlanCanvas";
import { CadRepair } from "./CadRepair";
import "./editor.css";

type EditorSnapshot = FloorplanDocument | CadEditableDraft;

export interface PlanEditorProps {
  document: FloorplanDocument;
  onChange: (document: FloorplanDocument) => void;
  /** Pass the exact draft emitted to onChange when replacing it with its accepted server response. */
  acknowledgedDraft?: EditorSnapshot;
  geometry: EditorGeometry;
  levelId?: string;
  underlayUrl?: string;
  wallSource?: Wall["source"]["kind"];
  selection?: PlanSelection | null;
  onSelect?: (selection: PlanSelection | null) => void;
  issuePoint?: Point;
  height?: number;
  drawingLayer?: HTMLElement | null;
  cadCamera?: PlanCanvasProps["cadCamera"];
  onCadCameraChange?: PlanCanvasProps["onCadCameraChange"];
  cadDimensions?: boolean;
  cadDraft?: CadEditableDraft | undefined;
  onCadChange?: ((draft: CadEditableDraft) => void) | undefined;
}

const historyLimit = 100;
const snapTolerance = (mmPerPx: number) =>
  Math.max(DEFAULT_SNAP_TOLERANCE_MM, Math.min(300, 10 * mmPerPx));
type EditorMode = "select" | "wall" | "pan";

export function PlanEditor(props: PlanEditorProps) {
  const level =
    props.levelId === undefined
      ? props.document.levels[0]
      : props.document.levels.find(({ id }) => id === props.levelId);
  if (!level) return <p role="alert">The floor plan level is unavailable.</p>;
  return <LevelEditor key={level.id} {...props} levelId={level.id} />;
}

function LevelEditor({
  document: sourceDocument,
  onChange,
  acknowledgedDraft,
  geometry,
  levelId,
  underlayUrl,
  wallSource,
  selection: controlledSelection,
  onSelect,
  issuePoint,
  height,
  drawingLayer,
  cadCamera,
  onCadCameraChange,
  cadDimensions,
  cadDraft: sourceDraft,
  onCadChange,
}: PlanEditorProps & { levelId: string }) {
  // The first completed wall replaces the layout atomically. Until then
  // the saved draft and the undo snapshot both retain all source geometry.
  const [traceOrigin, setTraceOrigin] = useState<CadEditableDraft>();
  const replacing = !!traceOrigin && traceOrigin === sourceDraft;
  const blank = {
    nodes: [],
    walls: [],
    openings: [],
    rooms: [],
    structural: [],
  };
  const document = replacing
    ? {
        ...sourceDocument,
        levels: sourceDocument.levels.map((l) => ({ ...l, ...blank })),
      }
    : sourceDocument;
  const cadDraft = replacing
    ? { ...traceOrigin, level: { ...traceOrigin.level, ...blank } }
    : sourceDraft;
  const level = document.levels.find(({ id }) => id === levelId)!;
  const [overlay, setOverlay] = useState(true);
  const [repairActive, setRepairActive] = useState(false);
  const [mode, setMode] = useState<EditorMode>("select");
  const [localSelection, setSelection] = useState<PlanSelection | null>(null);
  const [orthogonal, setOrthogonal] = useState(true);
  const [lengthText, setLengthText] = useState("");
  const [start, setStart] = useState<Point | null>(null);
  const [pointer, setPointer] = useState<{ point: Point; snap: number }>();
  const [error, setError] = useState<string>();
  const [openingDraft, setOpeningDraft] = useState<Opening | null>(null);
  const [preview, setPreview] = useState<Opening | null>(null);
  const [cadPreview, setCadPreview] =
    useState<CadEditableDraft["level"]["openings"][number]>();
  const drawingLevel = useMemo(() => {
    const current = cadDraft?.level;
    if (!current || !cadPreview) return current;
    return {
      ...current,
      openings: current.openings.map((o) =>
        o.id === cadPreview.id ? cadPreview : o,
      ),
    };
  }, [cadDraft, cadPreview]);
  const editable = sourceDraft ?? sourceDocument;
  const [history, setHistory] = useState<{
    undo: EditorSnapshot[];
    redo: EditorSnapshot[];
  }>({ undo: [], redo: [] });
  const expectedDocument = useRef(editable);

  useEffect(() => {
    const expected = expectedDocument.current;
    if (editable === expected) return;
    if (acknowledgedDraft !== expected) {
      // An equivalent echo must keep the emitted object's identity for the eventual acknowledgement.
      if (JSON.stringify(editable) === JSON.stringify(expected)) return;
      setHistory({ undo: [], redo: [] });
      setOpeningDraft(null);
      setPreview(null);
      setStart(null);
      setPointer(undefined);
      setError(undefined);
    }
    expectedDocument.current = editable;
  }, [editable, acknowledgedDraft]);

  const selected =
    controlledSelection === undefined ? localSelection : controlledSelection;
  const selection =
    selected &&
    (selectionExists(level, selected) ||
      (selected.type === "opening" &&
        cadDraft?.level.openings.some(({ id }) => id === selected.id)) ||
      (selected.type === "structural" &&
        cadDraft?.level.structural.some(({ id }) => id === selected.id)))
      ? selected
      : null;
  const activeOpening =
    selection?.type === "opening"
      ? level.openings.find(({ id }) => id === selection.id)
      : undefined;
  const select = useCallback(
    (item: PlanSelection | null) => {
      if (
        item?.id === selected?.id &&
        item?.type === selected?.type &&
        !openingDraft
      )
        return;
      setOpeningDraft(null);
      setPreview(null);
      setSelection(item);
      onSelect?.(item);
    },
    [onSelect, openingDraft, selected?.id, selected?.type],
  );

  const sendCad = useCallback(
    (next: CadEditableDraft) => {
      if (!onCadChange) return false;
      const parsed = cadEditableDraftSchema.safeParse(next);
      if (!parsed.success) {
        setError(
          parsed.error.issues[0]?.message ?? "Check the edited CAD geometry.",
        );
        return false;
      }
      expectedDocument.current = parsed.data;
      onCadChange(parsed.data);
      return true;
    },
    [onCadChange],
  );

  const remember = useCallback(
    () =>
      setHistory(({ undo }) => ({
        undo: [...undo.slice(1 - historyLimit), editable],
        redo: [],
      })),
    [editable],
  );

  const changeCad = useCallback(
    (level: CadEditableDraft["level"]) => {
      if (cadDraft && sendCad({ ...cadDraft, level })) remember();
    },
    [cadDraft, remember, sendCad],
  );

  const emit = useCallback(
    (next: FloorplanDocument): boolean => {
      if (cadDraft && onCadChange) {
        const planar = next.levels[0]!;
        const walls = new Map(planar.walls.map((wall) => [wall.id, wall]));
        const nodes = new Map(planar.nodes.map((node) => [node.id, node]));
        const previousNodes = new Map(
          cadDraft.level.nodes.map((node) => [node.id, node]),
        );
        const moved = (id: string) => {
          const a = nodes.get(id);
          const b = previousNodes.get(id);
          return a?.x !== b?.x || a?.y !== b?.y;
        };
        const openings = cadDraft.level.openings.flatMap((opening) => {
          const wall = walls.get(opening.wallId);
          if (!wall) return [];
          return [
            moved(wall.startNodeId) || moved(wall.endNodeId)
              ? { ...opening, vertical: unknownCadElevation }
              : opening,
          ];
        });
        const draft = {
          ...cadDraft,
          level: {
            ...cadDraft.level,
            nodes: planar.nodes,
            walls: planar.walls,
            ceilingHeightMm: planar.ceilingHeightMm,
            rooms: planar.rooms.map((room) => ({
              ...room,
              holes: room.holes ?? [],
            })),
            openings,
          },
        };
        return sendCad(draft);
      }
      onChange(next);
      expectedDocument.current = next;
      return true;
    },
    [cadDraft, onCadChange, onChange, sendCad],
  );

  const dispatch = useCallback(
    (command: EditorCommand) => {
      const result = applyEditorCommand(document, levelId, command, geometry);
      setError(result.error);
      if (result.error) return false;
      if (result.document !== document) {
        if (!emit(result.document)) return false;
        remember();
      }
      return true;
    },
    [document, emit, geometry, levelId, remember],
  );

  const moveNode = useCallback(
    (id: string, point: Point) => {
      dispatch({ type: "move-node", id, point });
    },
    [dispatch],
  );

  function restore(direction: "undo" | "redo") {
    if (replacing) {
      changeMode("select");
      return;
    }
    const stack = history[direction];
    const next = stack.at(-1);
    if (!next) return;
    if (!("frame" in next ? sendCad(next) : emit(next))) return;
    setHistory(
      direction === "undo"
        ? { undo: stack.slice(0, -1), redo: [...history.redo, editable] }
        : { undo: [...history.undo, editable], redo: stack.slice(0, -1) },
    );
    setOpeningDraft(null);
    setPreview(null);
    setStart(null);
    setPointer(undefined);
    setError(undefined);
  }

  function changeMode(next: EditorMode) {
    if (next !== "wall") setTraceOrigin(undefined);
    setMode(next);
    setStart(null);
    setPointer(undefined);
    setPreview(null);
    setOpeningDraft(null);
    setError(undefined);
  }

  const lengthMm = lengthText.trim() ? numberValue(lengthText) : undefined;
  const lengthValid = lengthMm === undefined || positive(lengthMm);
  const end =
    start && pointer && lengthValid
      ? wallEndpoint(
          level,
          start,
          pointer.point,
          orthogonal,
          lengthMm,
          pointer.snap,
        )
      : null;
  const draftWall = start && end ? { start, end } : null;
  const canDelete =
    selection?.type === "opening" ||
    selection?.type === "node" ||
    selection?.type === "wall";
  function remove() {
    if (cadDraft && onCadChange && selection?.type === "opening") {
      changeCad({
        ...cadDraft.level,
        openings: cadDraft.level.openings.filter(
          ({ id }) => id !== selection.id,
        ),
      });
      select(null);
      return;
    }
    if (canDelete && selection && dispatch({ type: "delete", selection }))
      select(null);
  }

  function draw(point: Point, mmPerPx: number) {
    const snap = snapTolerance(mmPerPx);
    if (!start) {
      setStart(closestNode(level, point, snap) ?? point);
      setError(undefined);
      return;
    }
    if (!lengthValid) {
      setError("Enter a wall length above zero or clear the field.");
      return;
    }
    const b = wallEndpoint(level, start, point, orthogonal, lengthMm, snap);
    if (
      dispatch({
        type: "add-wall",
        a: start,
        b,
        snapMm: 0,
        source: wallSource ?? (level.underlay ? "trace" : "draw"),
        id: `wall_${crypto.randomUUID()}`,
        endIds: [`node_${crypto.randomUUID()}`, `node_${crypto.randomUUID()}`],
      })
    ) {
      setTraceOrigin(undefined);
      setStart(null);
      setPointer(undefined);
    }
  }

  function addOpening(wallId: string) {
    const wall = level.walls.find(({ id }) => id === wallId);
    if (!wall) return;
    const id = `open_${crypto.randomUUID()}`;
    const noSpace = () =>
      setError("There is no space left for an opening on that wall.");
    if (cadDraft && onCadChange) {
      const line = endpoints(level, wall);
      const placement =
        line && openingPlacement(line.length, wall.id, cadDraft.level.openings);
      if (!placement) return noSpace();
      const candidate = {
        id,
        kind: "door" as const,
        wallId,
        ...placement,
        vertical: unknownCadElevation,
      };
      const fit = cadOpeningFit(cadDraft.level, candidate);
      if (!fit?.fix) return noSpace();
      setError(undefined);
      changeCad({
        ...cadDraft.level,
        openings: [
          ...cadDraft.level.openings,
          {
            ...candidate,
            ...fit.fix,
          },
        ],
      });
      select({ type: "opening", id });
      return;
    }
    const opening = newOpening(level, wall, id);
    if (!opening) return noSpace();
    setError(undefined);
    setOpeningDraft(opening);
    setPreview(opening);
  }

  function saveOpening(opening: Opening) {
    if (dispatch({ type: "save-opening", opening })) {
      setOpeningDraft(null);
      setPreview(null);
      select({ type: "opening", id: opening.id });
    }
  }

  function keyboard(event: KeyboardEvent<HTMLElement>) {
    const target = event.target;
    const key = event.key.toLowerCase();
    if (
      key !== "escape" &&
      target instanceof HTMLElement &&
      target.closest("input, select, textarea, [contenteditable=true]")
    )
      return;
    if ((event.ctrlKey || event.metaKey) && (key === "z" || key === "y")) {
      event.preventDefault();
      restore(key === "y" || event.shiftKey ? "redo" : "undo");
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (key === "escape") changeMode("select");
    else if (key === "v") changeMode("select");
    else if (key === "w") changeMode("wall");
    else if (key === "p") changeMode("pan");
    else if (key === "delete" && canDelete) remove();
    else return;
    event.preventDefault();
  }

  const displayLevel = preview
    ? {
        ...level,
        openings: [
          ...level.openings.filter(({ id }) => id !== preview.id),
          preview,
        ],
      }
    : level;
  const visibleSelection = preview
    ? ({ type: "opening", id: preview.id } as const)
    : selection;

  return (
    <section
      className="sd2d-editor"
      aria-label="Floor plan editor"
      onKeyDown={keyboard}
    >
      <div className="sd2d-actions" role="group" aria-label="Edit tools">
        {drawingLayer && cadCamera && !openingDraft && !replacing && (
          <>
            <button
              type="button"
              aria-pressed={overlay}
              onClick={() => setOverlay(!overlay)}
            >
              Overlay CAD
            </button>
            {cadDraft && !repairActive && cadDraft.level.walls.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (
                    !window.confirm(
                      "Start a blank trace? Drawing the first wall replaces the layout in a new version. The original CAD and earlier versions are kept.",
                    )
                  )
                    return;
                  setTraceOrigin(cadDraft);
                  select(null);
                  setOverlay(true);
                  changeMode("wall");
                }}
              >
                Trace from scratch
              </button>
            )}
            <CadRepair
              onActive={setRepairActive}
              issuePoint={issuePoint}
              layer={drawingLayer}
              camera={cadCamera}
              level={level}
              dispatch={dispatch}
            />
          </>
        )}
        <button
          type="button"
          aria-pressed={mode === "select"}
          aria-keyshortcuts="V"
          onClick={() => changeMode("select")}
        >
          Select
        </button>
        <button
          type="button"
          aria-pressed={mode === "pan"}
          aria-keyshortcuts="P"
          onClick={() => changeMode("pan")}
        >
          Pan
        </button>
        <button
          type="button"
          aria-pressed={mode === "wall"}
          aria-keyshortcuts="W"
          onClick={() => changeMode("wall")}
        >
          Add wall
        </button>
        <button
          type="button"
          aria-keyshortcuts="Control+Z Meta+Z"
          disabled={!history.undo.length}
          onClick={() => restore("undo")}
        >
          Undo
        </button>
        <button
          type="button"
          aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
          disabled={!history.redo.length}
          onClick={() => restore("redo")}
        >
          Redo
        </button>
        <button
          type="button"
          aria-keyshortcuts="Delete"
          disabled={!canDelete}
          onClick={remove}
        >
          Delete selected
        </button>
      </div>
      {replacing && (
        <div role="status">
          The first wall will replace the current layout.{" "}
          <button type="button" onClick={() => changeMode("select")}>
            Cancel blank trace
          </button>
        </div>
      )}
      {mode === "wall" && (
        <div className="sd2d-wall-tools">
          <div className="sd2d-actions">
            <label className="sd2d-inline">
              <input
                type="checkbox"
                checked={orthogonal}
                onChange={(event) => setOrthogonal(event.currentTarget.checked)}
              />{" "}
              Orthogonal
            </label>
            <label>
              Wall length (mm){" "}
              <input
                type="number"
                min="0"
                step="any"
                value={lengthText}
                onChange={(event) => setLengthText(event.currentTarget.value)}
              />
            </label>
          </div>
          <div className="sd2d-wall-instructions">
            <p role="status">
              {start
                ? "Choose the second endpoint to set the wall direction."
                : "Choose the first wall endpoint."}
            </p>
            <output aria-label="Preview wall length">
              {draftWall &&
                dimensionLabel(distance(draftWall.start, draftWall.end))}
            </output>
          </div>
        </div>
      )}
      {error && (
        <p className="sd2d-error" role="alert">
          {error}
        </p>
      )}
      <div className="sd2d-editor-layout">
        <PlanCanvas
          level={displayLevel}
          overlay={
            overlay && !repairActive && !openingDraft && cadCamera
              ? drawingLayer
              : null
          }
          cadLevel={drawingLevel}
          mode={mode}
          height={height}
          underlayUrl={underlayUrl}
          selection={visibleSelection}
          onSelect={(item) => {
            if (openingDraft && item?.id === openingDraft.id) return;
            select(item);
          }}
          onPlanClick={draw}
          onPlanHover={(point, mmPerPx) => {
            if (start) setPointer({ point, snap: snapTolerance(mmPerPx) });
          }}
          onMoveNode={moveNode}
          draftWall={draftWall}
          issuePoint={issuePoint}
          cadCamera={cadCamera}
          onCadCameraChange={onCadCameraChange}
        />
        <aside
          hidden={replacing}
          className="sd2d-inspector"
          aria-label="Plan properties"
        >
          {cadDraft && onCadChange && (
            <>
              <CadDimensionSuggestions
                level={cadDraft.level}
                onChange={changeCad}
              />
              <CadStructuralAlerts
                level={cadDraft.level}
                onChange={changeCad}
                onSelect={(item) => {
                  changeMode("select");
                  select(item);
                }}
              />
            </>
          )}
          <EntityPicker
            level={level}
            cadLevel={cadDraft?.level}
            selection={selection}
            onSelect={(item) => {
              changeMode("select");
              select(item);
            }}
          />
          {!(
            openingDraft ||
            activeOpening ||
            (cadDraft && selection?.type === "opening")
          ) && (
            <SelectionInspector
              level={level}
              selection={selection}
              dispatch={dispatch}
              onAddOpening={addOpening}
            />
          )}
          {openingDraft && (
            <OpeningFields
              key={openingDraft.id}
              opening={openingDraft}
              level={level}
              onPreview={setPreview}
              kind="new"
              onApply={saveOpening}
              onCancel={() => {
                setOpeningDraft(null);
                setPreview(null);
              }}
            />
          )}
          {!cadDraft && !openingDraft && activeOpening && (
            <OpeningFields
              key={JSON.stringify(activeOpening)}
              opening={activeOpening}
              level={level}
              onPreview={setPreview}
              onApply={saveOpening}
              kind="existing"
            />
          )}
          <CeilHeightInput
            heightMm={level.ceilingHeightMm}
            onApply={(heightMm) =>
              dispatch({ type: "ceiling-height", heightMm })
            }
          />
          {cadDraft && onCadChange ? (
            <CadDraftFields
              onPreview={setCadPreview}
              level={cadDraft.level}
              selection={selection}
              onChange={changeCad}
            />
          ) : (
            <StructuralAlerts
              items={level.structural}
              showElevations={cadDimensions ?? false}
              selectedId={
                selection?.type === "structural" ? selection.id : undefined
              }
              onSelect={(item) => {
                changeMode("select");
                select(item);
              }}
              dispatch={dispatch}
            />
          )}
        </aside>
      </div>
    </section>
  );
}
