import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  DEFAULT_SNAP_TOLERANCE_MM,
  type FloorplanDocument,
  type Opening,
  type Point,
  type Wall,
} from "@scan-design/shared";
import {
  applyEditorCommand,
  closestNode,
  newOpening,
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
import { dimensionLabel, distance, positive } from "./coordinates";
import { PlanCanvas, type PlanCanvasProps } from "./PlanCanvas";
import "./editor.css";

export interface PlanEditorProps {
  document: FloorplanDocument;
  onChange: (document: FloorplanDocument) => void;
  /** Pass the exact draft emitted to onChange when replacing it with its accepted server response. */
  acknowledgedDraft?: FloorplanDocument;
  geometry: EditorGeometry;
  levelId?: string;
  underlayUrl?: string;
  wallSource?: Wall["source"]["kind"];
  selection?: PlanSelection | null;
  onSelect?: (selection: PlanSelection | null) => void;
  issuePoint?: Point;
  height?: number;
  cadCamera?: PlanCanvasProps["cadCamera"];
  onCadCameraChange?: PlanCanvasProps["onCadCameraChange"];
  cadDimensions?: boolean;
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
  document,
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
  cadCamera,
  onCadCameraChange,
  cadDimensions,
}: PlanEditorProps & { levelId: string }) {
  const level = document.levels.find(({ id }) => id === levelId)!;
  const [mode, setMode] = useState<EditorMode>("select");
  const [localSelection, setSelection] = useState<PlanSelection | null>(null);
  const [orthogonal, setOrthogonal] = useState(true);
  const [lengthText, setLengthText] = useState("");
  const [start, setStart] = useState<Point | null>(null);
  const [pointer, setPointer] = useState<{ point: Point; snap: number }>();
  const [error, setError] = useState<string>();
  const [openingDraft, setOpeningDraft] = useState<Opening | null>(null);
  const [preview, setPreview] = useState<Opening | null>(null);
  const [history, setHistory] = useState<{
    undo: FloorplanDocument[];
    redo: FloorplanDocument[];
  }>({ undo: [], redo: [] });
  const expectedDocument = useRef(document);

  useEffect(() => {
    const expected = expectedDocument.current;
    if (document === expected) return;
    if (acknowledgedDraft !== expected) {
      // An equivalent echo must keep the emitted object's identity for the eventual acknowledgement.
      if (JSON.stringify(document) === JSON.stringify(expected)) return;
      setHistory({ undo: [], redo: [] });
      setOpeningDraft(null);
      setPreview(null);
      setStart(null);
      setPointer(undefined);
      setError(undefined);
    }
    expectedDocument.current = document;
  }, [document, acknowledgedDraft]);

  const selected =
    controlledSelection === undefined ? localSelection : controlledSelection;
  const selection =
    selected && selectionExists(level, selected) ? selected : null;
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

  const emit = useCallback(
    (next: FloorplanDocument) => {
      expectedDocument.current = next;
      onChange(next);
    },
    [onChange],
  );

  const dispatch = useCallback(
    (command: EditorCommand) => {
      const result = applyEditorCommand(document, levelId, command, geometry);
      setError(result.error);
      if (result.error) return false;
      if (result.document !== document) {
        setHistory(({ undo }) => ({
          undo: [...undo.slice(1 - historyLimit), document],
          redo: [],
        }));
        emit(result.document);
      }
      return true;
    },
    [document, emit, geometry, levelId],
  );

  const moveNode = useCallback(
    (id: string, point: Point) => {
      dispatch({ type: "move-node", id, point });
    },
    [dispatch],
  );

  function restore(direction: "undo" | "redo") {
    const stack = history[direction];
    const next = stack.at(-1);
    if (!next) return;
    setHistory(
      direction === "undo"
        ? { undo: stack.slice(0, -1), redo: [...history.redo, document] }
        : { undo: [...history.undo, document], redo: stack.slice(0, -1) },
    );
    setOpeningDraft(null);
    setPreview(null);
    setStart(null);
    setPointer(undefined);
    setError(undefined);
    emit(next);
  }

  function changeMode(next: EditorMode) {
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
      setStart(null);
      setPointer(undefined);
    }
  }

  function addOpening(wallId: string) {
    const wall = level.walls.find(({ id }) => id === wallId);
    const opening =
      wall && newOpening(level, wall, `open_${crypto.randomUUID()}`);
    if (!opening) {
      setError("There is no space left for an opening on that wall.");
      return;
    }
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
        <aside className="sd2d-inspector" aria-label="Plan properties">
          <EntityPicker
            level={level}
            selection={selection}
            onSelect={(item) => {
              changeMode("select");
              select(item);
            }}
          />
          {!(openingDraft || activeOpening) && (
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
          {!openingDraft && activeOpening && (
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
        </aside>
      </div>
    </section>
  );
}
