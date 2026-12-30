import { pendingReview, RoomReview } from "./RoomReview";
import { RenderPanel } from "./RenderPanel";
import { NicheFields,NicheInspector } from "./NicheFields";
import { defaultNiche } from "./niche";
import { ViewBar, shortcuts, type View } from "./ViewBar";
import { defaultCamera } from "../viewer3d/navigation";
import { defaultDisplay } from "../viewer3d/display";
import {
  CadDraftFields,
  CadDimensionSuggestions,
  CadStructuralAlerts,
} from "../editor2d/CadDraftFields";
import {
  EntityPicker,
  StructuralAlerts,
  CeilHeightInput,
  OpeningFields,
} from "../editor2d/Inspector";
import { CadRepair } from "../editor2d/CadRepair";
import { repairColumns } from "../editor2d/column-repair";
import {
  openingError,
  newOpening,
  type PlanSelection,
  type EditorCommand,
} from "../editor2d/commands";
import { selectionFor, uid } from "./model";
import {
  projectCadDraft,
  type CadEditableDraft,
  type Opening,
} from "@scan-design/shared";
import { useRef, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  levelSchema,
  type CadPlanCamera,
  type Level,
  type Point,
  type SceneSelection,
} from "@scan-design/shared";
import { detectRooms, validateFloorplan } from "@scan-design/shared/geometry";
import { buildSceneModel, buildCadSceneModel } from "@scan-design/shared/scene";
import { Viewer3D, createViewControl } from "../viewer3d";
import { dashboardPath } from "../pages/routes";
import { type useAutosave } from "../state/useAutosave";
import { type Segment } from "../editor2d/cad-tools";
import { prepareCadPreview, previewDimensions } from "../flow/cad-preview";
import { Catalog, labels, type Tool } from "./Catalog";
import { Inspector, OpeningStyle } from "./Inspector";
import { Plan } from "./Plan";
import { snapReach } from "./PlanItems";
import {
  arcOf,
  reshapeCadStructure,
  shapeOf,
  withShape,
  type Shape,
} from "./structure-edit";
import {
  addOutdoor,
  dragged,
  check,
  dist,
  hosted,
  mergeCad,
  pick,
  place,
  run,
  wallTool,
  type Drawing,
} from "./model";
import "./studio.css";
import "./atelier.css";
import { DesignSummary, QuoteRequest } from "./DesignSummary";
import {useDesign} from "./DesignStudio";
import {insideRoom} from "./dimensions";

type Props = {
  projectId:string;
  approvedVersion:string|undefined;
  designing:boolean;
  switchMode:(design:boolean)=>void;
  name: string;
  save: ReturnType<typeof useAutosave>;
  review: ReactNode;
  modelReview: boolean;
  focus: PlanSelection | null;
  issue: Point | undefined;
  layer: HTMLElement | null;
  underlayUrl: string | undefined;
  source: ReactNode;
  camera: CadPlanCamera | undefined;
  sync: (cam: CadPlanCamera) => void;
  lines: Segment[];
};
function PipToggle({ open, set, label }: { open: boolean; set: (open: boolean) => void; label: string }) {
  return (
    <button
      className="fp-pip-toggle"
      aria-expanded={open}
      aria-label={(open ? "Hide " : "Show ") + label + " preview"}
      onClick={() => set(!open)}
    >
      {open ? "–" : label}
    </button>
  );
}
export default function Studio({
  projectId,
  approvedVersion,
  designing,
  switchMode,
  name,
  save,
  review,
  modelReview,
  focus,
  issue,
  layer,
  underlayUrl,
  source,
  camera,
  sync,
  lines,
}: Props) {
  const current = save.draft ?? save.base!.cadV3?.draft ?? save.base!.document;

  const original = "frame" in current ? current : undefined;
  const repair = useMemo(
    () => original && repairColumns(original, true),
    [original],
  );
  const [repairPreview, setRepairPreview] = useState<Drawing>();
  const correction =
    original && repairPreview === original ? repair?.next : undefined;
  const cad = correction ?? original;
  const [reviewing, setReviewing] = useState(false);
  const [blank, setBlank] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [grid, setGrid] = useState(true),
    [ortho, setOrtho] = useState(false),
    [snap, setSnap] = useState(true),
    [jambs, setJambs] = useState(true);
  const [walls, setWalls] = useState(90),
    [floors, setFloors] = useState<number>(),
    [opacity, setOpacity] = useState(35);
  const [length, setLength] = useState(""),
    [width, setWidth] = useState("");
  const [marker, mark] = useState<Point>();
  const [openingPreview, showOpening] =
    useState<CadEditableDraft["level"]["openings"][number]>();
  const [niche,setNiche]=useState(defaultNiche);
  const [draftOpening, setDraftOpening] = useState<Opening>();
  const [draftPreview, setDraftPreview] = useState<Opening>();

  const preview = useMemo(
    () =>
      cad &&
      prepareCadPreview(cad, previewDimensions(cad), undefined, true, true),
    [cad],
  );
  const doc = useMemo(() => {
    const base = preview?.ok
      ? preview.document
      : "levels" in current
        ? current
        : projectCadDraft(current);
    if (!preview?.ok) return base;
    const level = base.levels[0]!;
    return {
      ...base,
      levels: [
        {
          ...level,
          structural: preview.draft.level.structural.flatMap(
            ({ vertical, ...s }) =>
              s.geometry.shape !== "polygon" &&
              vertical.status !== "unknown" &&
              s.status !== "dismissed"
                ? [
                    {
                      ...s,
                      geometry: s.geometry,
                      confidence: s.confidence ?? 1,
                      elevation: {
                        bottomMm: vertical.bottomMm,
                        topMm: vertical.topMm,
                      },
                    },
                  ]
                : [],
          ),
        },
      ],
    };
  }, [current, preview, save.base]);

  const l: Level = blank
    ? {
        ...doc.levels[0]!,
        nodes: [],
        walls: [],
        rooms: [],
        openings: [],
        structural: [],
        fixtures: [],
      }
    : doc.levels[0]!;
  const pending = useMemo(() => pendingReview(original, l), [original, l]);
  const [prompt, setPrompt] = useState(() => pending.total > 0);
  const showPrompt = !designing && prompt && pending.total > 0;
  useEffect(() => {
    if (!pending.total) setPrompt(false);
  }, [pending.total]);
  const planCad = blank ? undefined : cad?.level;
  const displayed =
    openingPreview && planCad
      ? {
          ...planCad,
          openings: planCad.openings.map((o) =>
            o.id === openingPreview.id ? openingPreview : o,
          ),
        }
      : planCad;

  const [three, setThree] = useState(false);
  /** The second view floats over the stage and can fold into a small button. */
  const [pip, setPip] = useState(true);
  const [quoting, setQuoting] = useState(false);
  const [rendering,setRendering]=useState(false);
  const [sourceOnly, setSourceOnly] = useState(false);
  const [overlay, setTrace] = useState(!!source && !approvedVersion);
  const trace=overlay&&!designing;
  const [dimensions, setDimensions] = useState(true);
  const [names, setNames] = useState(true);
  const [ceilingPlan, setCeilingPlan] = useState(false);
  const planLevel = useMemo(
    () =>
      ceilingPlan && !three ? { ...l, fixtures: [], outdoorAreas: [] } : l,
    [ceilingPlan, three, l],
  );
  const [cameraSettings, configure] = useState(defaultCamera);
  const [display, setDisplay] = useState(defaultDisplay);
  const exterior = useMemo(() => {
    const counts = new Map<string, number>();
    for (const room of l.rooms)
      for (const wall of new Set(room.boundaryWallIds))
        counts.set(wall, (counts.get(wall) ?? 0) + 1);
    const ids = new Set(
      l.walls.filter((w) => counts.get(w.id) === 1).map((w) => w.id),
    );
    for (const opening of l.openings)
      if (ids.has(opening.wallId)) ids.add(opening.id);
    return ids;
  }, [l]);
  const [preset, setPreset] = useState<{ mode: "orbit" | "top" | "walk" }>({
    mode: "orbit",
  });
  // Overviews look into the rooms from above. Inside a room, and while framing
  // a render, the ceiling shows as it will in the image.
  const [ceilings, setCeilings] = useState({ overview: false, inside: true });
  const inside = rendering || preset.mode === "walk";
  const ceiling = inside ? ceilings.inside : ceilings.overview;
  const setCeiling = (value: boolean) =>
    setCeilings({ ...ceilings, [inside ? "inside" : "overview"]: value });
  // The 3D camera as seen from the small plan: it shows the camera and can move it.
  const viewControl = useMemo(createViewControl, []);
  const [tool, setTool] = useState<Tool>("select");
  const [points, setPoints] = useState<Point[]>([]);
  const [id, select] = useState<string>();
  const [face, setFace] = useState<{ id: string; side: "A" | "B" }>();
  const side = face?.id === id ? face?.side : undefined;
  const design = useDesign(
    projectId,
    approvedVersion,
    l,
    id,
    side,
    select,
    planCad?.structural ?? l.structural,
    three && preset.mode === "walk",
  );
  // Furniture is for arranging, except while framing a render.
  const furnish = designing && !rendering && !design.editing;
  function mode(next: boolean) {
    if (design.locked || next === designing) return;
    const item = design.furniture.selected;
    choose("select");
    select(item ? undefined : id);
    setReviewing(false);
    setSourceOnly(false);
    setCeilingPlan(false);
    setTrace(false);
    setPrompt(false);
    switchMode(next);
    setRendering(false);
  }
  const itemEvents = {
    interactive: furnish && tool === "select",
    placing: design.furniture.placing,
    selected: designing ? design.furniture.selected : undefined,
    onSelect: (key: string) => {
      setFace(undefined);
      select(key);
    },
    fit: design.furniture.fit,
    turn: design.furniture.turn,
    resize: design.furniture.resize,
    land: design.furniture.land,
    onChange: design.furniture.change,
    onPlace: design.place,
  };
  const [error, warn] = useState("");
  const [undo, past] = useState<Drawing[]>([]),
    [redo, future] = useState<Drawing[]>([]);
  const previousReview = useRef(modelReview);
  useEffect(() => {
    if (modelReview && !previousReview.current) swap(true);
    previousReview.current = modelReview;
  }, [modelReview]);
  useEffect(() => {
    if (!three && preset.mode === "walk") setPreset({ mode: "orbit" });
  }, [three, preset]);
  const active = selectionFor(l, id, planCad);
  useEffect(() => {
    if (focus || issue) {
      setThree(false);
      setSourceOnly(false);
      setReviewing(false);
      select(focus?.id);
      mark(issue);
      setTool("select");
      setPoints([]);
    }
  }, [focus, issue]);
  useEffect(() => {
    showOpening(undefined);
    setDraftOpening(undefined);
    setDraftPreview(undefined);
  }, [id, current]);
  const model = useMemo(() => {
    try {
      if (preview && !preview.ok) return { message: preview.message };
      if (!l.walls.length && !l.fixtures?.length && !l.structural.length)
        return { message: "Draw a wall to start the 3D preview." };
      return {
        scene: preview?.ok
          ? buildCadSceneModel(preview.draft)
          : buildSceneModel(doc),
      };
    } catch {
      return { message: "Check the plan geometry before previewing in 3D." };
    }
  }, [doc, l, preview]);
  const selection = useMemo<SceneSelection | undefined>(() => {
    const hit = model.scene?.meshes.find((m) => m.metadata.id === id)?.metadata;
    if(designing&&hit&&(hit.kind==="floor"||hit.kind==="ceiling"))return {kind:"floor",id:hit.id,levelId:hit.levelId};
    if (hit?.kind === "wall")
      return { kind: "wall", id: hit.id, levelId: hit.levelId,...(designing&&side?{side}:{}) };
    return hit;
  }, [id, model, designing,side]);
  function choose(t: Tool) {
    design.cancelPlacing();
    setTool(t);
    mark(undefined);
    setWidth("");
    setLength("");
    setDraftOpening(undefined);
    setDraftPreview(undefined);
    if (t !== "select") setReviewing(false);
    if (t === "select") setBlank(false);

    select(undefined);
    setPoints([]);
    warn("");
    if (t !== "select") {
      setCeilingPlan(false);
      setThree(false);
      setSourceOnly(false);
    }
  }
  function attempt(fn: () => void) {
    try {
      warn("");
      fn();
    } catch (e) {
      warn(e instanceof Error ? e.message : "Could not make that change.");
    }
  }
  function commit(next: Level, key = id) {
    if (correction) throw Error("Apply or cancel the column preview first.");
    const parsed = levelSchema.safeParse(next);
    if (!parsed.success)
      throw Error(parsed.error.issues[0]?.message ?? "Check dimensions.");
    if (next.walls.some((w) => w.startNodeId === w.endNodeId))
      throw Error("Choose distinct wall endpoints.");
    if (!cad) {
      next = { ...next, rooms: detectRooms(next) };
      check(next);
      const issue = validateFloorplan(
        { ...doc, levels: [next] },
        { stage: "review" },
      ).issues.find(
        (i) => i.code === "OVERLAPPING_WALLS" || i.code === "ZERO_LENGTH_WALL",
      );
      if (issue) throw Error(issue.message);
    }
    if(cad) for(const o of next.openings){
      if(!o.niche) continue;
      const invalid=openingError(next,o);
      if(invalid) throw Error(invalid);
    }
    const baseCad =
      blank && cad
        ? {
            ...cad,
            level: { ...cad.level, openings: [], structural: [], rooms: [] },
          }
        : cad;
    const updated = baseCad
      ? mergeCad(baseCad, l, next)
      : { ...doc, levels: [next] };
    publish(updated, key);
  }
  function changeCad(level: CadEditableDraft["level"]) {
    if (!original) return;
    const next = { ...original, level };
    const rooms = detectRooms(projectCadDraft(next).levels[0]!, {
      cadStructures: level.structural,
    }).map((r) => ({ ...r, holes: r.holes ?? [] }));
    publish({ ...next, level: { ...level, rooms } }, id);
  }
  function dispatch(command: EditorCommand) {
    let ok = false;
    attempt(() => {
      commit(run(l, command));
      ok = true;
    });
    return ok;
  }
  function publish(updated: Drawing, key: string | undefined) {
    setRepairPreview(undefined);
    setBlank(false);
    past([...undo.slice(-49), current]);
    future([]);
    save.edit(updated);
    choose("select");
    select(key);
  }
  function history(back: boolean) {
    if(designing)return design.history(back);
    const next = (back ? undo : redo).at(-1);
    if (!next) return;
    setRepairPreview(undefined);
    past(back ? undo.slice(0, -1) : [...undo, current]);
    future(back ? [...redo, current] : redo.slice(0, -1));
    save.edit(next);
    choose("select");
  }
  function click(p: Point, r: number) {
    if (designing) {
      if (tool !== "select") return;
      if (furnish && design.furniture.placing) design.place(p, snapReach(r / 9));
      else
        select(
          (furnish ? design.itemAt(p) : undefined) ??
            l.rooms.find((room) => insideRoom(room, p))?.id,
        );
      return;
    }
    attempt(() => {
      if (tool === "select") {
        select(pick(planLevel, p, r, planCad));
        mark(undefined);
        setReviewing(false);
        return;
      }
      if (tool === "outdoor") {
        const first = points[0];
        if (points.length >= 3 && first && dist(p, first) <= r)
          finishOutdoor(points);
        else setPoints([...points, p]);
        return;
      }
      if (wallTool(tool) && points.length < (tool === "arc" ? 2 : 1)) {
        setPoints([...points, p]);
        return;
      }
      if (blank && !wallTool(tool) && tool !== "pair")
        throw Error("Trace a wall first.");
      if (
        (width && !(+width > 0 && +width <= 10000)) ||
        (length && !(+length > 0))
      )
        throw Error("Use positive lengths and a width up to 10,000 mm.");
      const [next, key] = place(l, tool, points, p, r * 2, {
        cad:planCad,
        niche,
        width: width ? Number(width) : undefined,
        lines,
        jambs: trace && jambs && snap,
      });
      if ((trace || l.underlay) && wallTool(tool))
        for (const wall of next.walls)
          if (!l.walls.includes(wall)) wall.source = { kind: "trace" };
      commit(next, key);
    });
  }
  function finishOutdoor(corners: Point[]) {
    const [next, key] = addOutdoor(l, corners);
    commit(next, key);
  }
  /** Quarter-turn the selected stair, column, beam or fixture. */
  function rotateSelected() {
    const shape = shapeOf(l, id, planCad);
    if (!id || !shape || !("box" in shape) || shape.box.round) return;
    const turned = {
      box: { ...shape.box, rotationDeg: (shape.box.rotationDeg + 90) % 360 },
    };
    reshape(id, turned);
  }
  function move(key: string, p: Point) {
    attempt(() => commit(dragged(l, key, p), key));
  }
  function reshape(key: string, shape: Shape) {
    attempt(() => {
      if (cad?.level.structural.some((s) => s.id === key)) {
        changeCad(reshapeCadStructure(cad.level, key, shape));
        return;
      }
      commit(withShape(l, undefined, key, shape).level, key);
    });
  }
  function remove() {
    if (!id) return;
    attempt(() => {
      const arc = arcOf(l, id);
      if (arc) {
        let next = l;
        for (const wallId of arc.wallIds)
          if (next.walls.some((w) => w.id === wallId))
            next = run(next, {
              type: "delete",
              selection: { type: "wall", id: wallId },
            });
        commit(next, "");
        return;
      }
      if (l.outdoorAreas?.some((z) => z.id === id)) {
        commit(
          { ...l, outdoorAreas: l.outdoorAreas.filter((z) => z.id !== id) },
          "",
        );
        return;
      }
      if (cad && active?.type === "structural") {
        changeCad({
          ...cad.level,
          structural: cad.level.structural.filter((s) => s.id !== id),
        });
        select(undefined);
        return;
      }
      if (cad && active?.type === "opening") {
        changeCad({
          ...cad.level,
          openings: cad.level.openings.filter((o) => o.id !== id),
        });
        select(undefined);
        return;
      }
      const type = l.walls.some((w) => w.id === id)
        ? "wall"
        : l.nodes.some((n) => n.id === id)
          ? "node"
          : l.openings.some((o) => o.id === id)
            ? "opening"
            : undefined;
      if (type) commit(run(l, { type: "delete", selection: { type, id } }), "");
      else if (l.fixtures?.some((f) => f.id === id))
        commit({ ...l, fixtures: l.fixtures.filter((f) => f.id !== id) }, "");
      else if (l.structural.some((s) => s.id === id))
        commit(
          { ...l, structural: l.structural.filter((s) => s.id !== id) },
          "",
        );
    });
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        design.editing || showPrompt ||
        e.defaultPrevented ||
        e.isComposing ||
        (e.target instanceof Element &&
          e.target.closest(
            "input:not([type=checkbox]):not([type=radio]):not([type=range]),textarea,select,[contenteditable],[role=dialog]",
          ))
      )
        return;
      const view = shortcuts[e.key];
      if (view && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        if (!e.repeat) switchView(view);
        e.preventDefault();
        return;
      }
      if (three && e.altKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        setDisplay({ ...display, hidden: {}, walls: 100, floors: 100 });
        setCeiling(true);
        return;
      }
      // In every 3D view WASD moves the camera instead of picking a drawing tool.
      if (
        three &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        ["w", "a", "s", "d"].includes(e.key.toLowerCase())
      )
        return;
      if (designing) {
        const key = e.key.toLowerCase();
        if ((e.ctrlKey || e.metaKey) && ["z", "y"].includes(key)) {
          e.preventDefault();
          history(key === "z" && !e.shiftKey);
        }
        if (e.key === "Escape") choose("select");
        if (
          furnish &&
          design.furniture.selected &&
          !e.repeat &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey
        ) {
          if (e.key === "Delete") design.remove();
          if (key === "r") design.turn();
        }
        return;
      }
      if (e.key === "Escape") {
        setReviewing(false);
        setRepairPreview(undefined);
        choose("select");
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === "v") choose("select");
        if (e.key === "w") choose("line");
        if (e.key === "p") choose("pan");
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        history(false);
      }

      if (e.key === "Delete") remove();
      if (e.key === "Backspace" && tool === "outdoor" && points.length) {
        e.preventDefault();
        setPoints(points.slice(0, -1));
      }
      if (e.key === "Enter" && tool === "outdoor" && points.length >= 3) {
        e.preventDefault();
        attempt(() => finishOutdoor(points));
      }
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.toLowerCase() === "r" &&
        tool === "select"
      )
        attempt(rotateSelected);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        history(!e.shiftKey);
      }
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        ["b", "f", "h"].includes(e.key)
      )
        choose(e.key === "b" ? "line" : e.key === "f" ? "rect" : "arc");
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function switchView(view: View) {
    setSourceOnly(false);
    if (view === "floor" || view === "ceiling") {
      swap(false);
      setCeilingPlan(view === "ceiling");
    } else {
      swap(true);
      if (view !== preset.mode || three) setPreset({ mode: view });
    }
  }
  function swap(value: boolean) {
    choose("select");
    setThree(value);
    setCeilingPlan(false);
    select(id);
  }
  const chooseEntity = (item: PlanSelection | null) => {
    choose("select");
    select(item?.id);
    setReviewing(false);
    setThree(false);
  };
  function inspectPending(item: PlanSelection) {
    setPrompt(false);
    chooseEntity(item);
    if (!cad && item.type === "structural") setReviewing(true);
  }
  const heightControls = (
    <>
            <CeilHeightInput
              heightMm={cad ? cad.level.ceilingHeightMm : l.ceilingHeightMm}
              onApply={(ceilingHeightMm) =>
                cad
                  ? changeCad({ ...cad.level, ceilingHeightMm })
                  : dispatch({
                      type: "ceiling-height",
                      heightMm: ceilingHeightMm,
                    })
              }
            />

      {cad && (!showPrompt || !pending.ceiling) && (
        <CadDimensionSuggestions level={cad.level} onChange={changeCad} />
      )}
    </>
  );
  const structureControls = cad ? (
    <CadStructuralAlerts level={cad.level} onChange={changeCad} onSelect={inspectPending}/>
  ) : (
    <StructuralAlerts items={l.structural} selectedId={id} onSelect={inspectPending}
      dispatch={dispatch} showElevations />
  );
  const currentWall = l.walls.find((w) => w.id === id);
  const cadOpening=cad?.level.openings.find(o=>o.id===id);
  const currentOpening = l.openings.find((o) => o.id === id);
  const hint =
    tool === "select"
      ? ""
      : tool === "outdoor"
        ? points.length < 3
          ? "Click each corner of the outdoor area"
          : "Click the first corner or press Enter to finish"
        : tool==="niche" ? "Click a wall face"
        : hosted(tool)
        ? "Click a wall"
        : !wallTool(tool)
          ? "Click to place"
          : !points.length
            ? "Choose the start point"
            : points.length === 2
              ? "Set the arc curvature"
              : "Choose the end point";
  return (
    <div className={"fp-studio"+(designing?" finish-studio":"")}>
      {showPrompt && (
        <RoomReview pending={pending} close={()=>setPrompt(false)} inspect={inspectPending}>
          {(pending.ceiling || pending.missing.length > 0) && heightControls}
          {!pending.ceiling && pending.alerts > 0 && structureControls}
        </RoomReview>
      )}
      {quoting && <QuoteRequest design={design.display} rooms={l.rooms} projectName={name} close={() => setQuoting(false)} />}
      <header>
        <a href={dashboardPath} title="All projects">
          ‹ &nbsp; Nest<span>LIKE</span>
        </a>
        <strong>{name}</strong>
        <nav aria-label="Workspace">
          <button aria-pressed={!designing} disabled={design.locked} onClick={()=>mode(false)}>Floor Plan</button>
          <button aria-pressed={designing} title={approvedVersion?"Design Studio":"Complete final validation first"} disabled={!approvedVersion||!!correction||blank||repairing||design.locked} onClick={()=>mode(true)}>Design Studio</button>
        </nav>
        <ol className="atelier-steps" aria-label="Project journey">
          <li data-n="1" data-state="done">Layout</li>
          <li role="separator" data-done="" aria-hidden="true" />
          <li data-n="2" data-state={designing ? "done" : "now"}>Floor plan</li>
          <li role="separator" data-done={designing ? "" : undefined} aria-hidden="true" />
          <li data-n="3" data-state={designing ? "now" : undefined} aria-current={designing ? "step" : undefined}>Design</li>
          <li role="separator" aria-hidden="true" />
          <li data-n="4">{designing ? <button className="atelier-link" onClick={() => setQuoting(true)}>Quote</button> : "Quote"}</li>
        </ol>
        <div>
          <button disabled={designing?!design.undo:!undo.length} onClick={() => history(true)}>
            ↶ Undo
          </button>
          <button disabled={designing?!design.redo:!redo.length} onClick={() => history(false)}>
            ↷ Redo
          </button>
          {!designing&&<button
            onClick={() => void save.save()}
            disabled={
              !save.draft ||
              save.phase === "saving" ||
              save.phase === "conflict"
            }
          >
            Save
          </button>}
          <small role="status">
            {designing?design.status:save.phase === "saved"
              ? "Saved · v" + save.base?.version
              : save.phase}
          </small>
        </div>
        {designing && <button className="fp-review" aria-pressed={rendering} disabled={design.locked} onClick={()=>{
          design.cancelPlacing();
          if(!rendering && !three){swap(true);setPreset({mode:"walk"});}
          // Cycles always includes ceilings, so start with them shown.
          if(!rendering)setCeilings({...ceilings,inside:true});
          setRendering(!rendering);
        }}>{rendering?"Back to finishes":"Render"}</button>}
        {!designing&&<button
          className="fp-review"
          aria-expanded={reviewing}
          onClick={() => {
            setReviewing(!reviewing);
            setSourceOnly(false);
            setThree(false);
            choose("select");
          }}
        >
          Review &amp; validate →
        </button>}
      </header>
      {designing?(rendering?null:design.catalogue):<Catalog tool={tool} choose={choose} />}
      <div className="fp-center" inert={design.editing}>
        <div className="fp-controls">
          <button
            aria-pressed={tool === "select"}
            onClick={() => choose("select")}
          >
            ↖ Select
          </button>
          <button aria-pressed={tool === "pan"} onClick={() => choose("pan")}>
            Pan
          </button>
          {!designing && source && (
            <button
              aria-pressed={trace && !three}
              onClick={() => {
                setThree(false);
                setSourceOnly(false);
                setTrace(three || !trace);
              }}
            >
              Trace over CAD
            </button>
          )}
          {trace && source && !three && (
            <button
              aria-pressed={sourceOnly}
              onClick={() => setSourceOnly(!sourceOnly)}
            >
              {sourceOnly ? "Resume overlay" : "Source & layers"}
            </button>
          )}
          {trace && source && !three && (
            <button
              aria-pressed={tool === "pair"}
              disabled={!lines.length}
              onClick={() => choose("pair")}
            >
              CAD wall
            </button>
          )}
          {tool !== "select" && tool !== "pan" && (
            <span>
              {labels[tool]} · {hint} &nbsp; Esc
            </span>
          )}
        </div>
        <ViewBar
          view={three ? preset.mode : ceilingPlan ? "ceiling" : "floor"}
          choose={switchView}
          camera={cameraSettings}
          configure={configure}
          display={display}
          update={setDisplay}
          ceiling={ceiling}
          showCeiling={setCeiling}
        >
          <label>
            <input
              type="checkbox"
              checked={names}
              onChange={() => setNames(!names)}
            />
            Room names
          </label>
          <label>
            <input
              type="checkbox"
              checked={dimensions}
              onChange={() => setDimensions(!dimensions)}
            />
            Dimensions
          </label>
        </ViewBar>
        {(error || save.error || save.phase === "conflict") && (
          <div className="fp-error" role="alert">
            {error || save.error || "This plan changed elsewhere."}{" "}
            {save.draft && (
              <button onClick={save.downloadDraft}>Download draft</button>
            )}
            {save.phase === "conflict" && (
              <button
                onClick={() => {
                  if (
                    confirm(
                      "Discard unsaved edits and load the server version?",
                    )
                  ) {
                    save.useServerVersion();
                    past([]);
                    future([]);
                  }
                }}
              >
                Reload
              </button>
            )}
          </div>
        )}
      </div>
      <div inert={design.editing}
        className={
          "fp-view " +
          (three ? "fp-mini" : "fp-main") +
          (three && !pip ? " fp-pip-closed" : "") +
          (repairing ? " fp-repairing" : "") +
          (sourceOnly && !three ? " fp-source-only" : "") +
          (dimensions ? "" : " fp-no-dims") +
          (names ? "" : " fp-no-names")
        }
      >
        {three && <PipToggle open={pip} set={setPip} label="2D" />}
        {trace && !three && (
          <div
            className="fp-source"
          >
            {source}
          </div>
        )}
        <Plan
          design={design.display}
          readOnly={designing}
          furniture={design.furniture}
          furnish={furnish}
          onPlace={design.place}
          level={
            draftPreview
              ? {
                  ...planLevel,
                  openings: [
                    ...l.openings.filter((o) => o.id !== draftPreview.id),
                    draftPreview,
                  ],
                }
              : planLevel
          }
          cadLevel={displayed}
          issue={marker}
          underlayUrl={underlayUrl}
          settings={{
            niche,
            ceilingPlan: ceilingPlan && !three,
            placementWidth: +width > 0 ? +width : undefined,
            jambs: trace && jambs && snap,
            grid,
            ortho,
            length: +length > 0 ? +length : undefined,
            walls,
            floors: floors ?? (trace ? 74 : l.underlay ? 24 : 91),
          }}
          mini={three}
          viewer={three ? viewControl : undefined}
          tool={tool}
          points={points}
          selected={id}
          click={click}
          move={designing?()=>{}:move}
          reshape={designing?undefined:reshape}
          moveLabel={designing?undefined:(roomId, point) =>
            attempt(() =>
              commit(
                {
                  ...l,
                  rooms: l.rooms.map(({ labelPoint, ...room }) => {
                    // Undefined resets the name to automatic placement.
                    const at = room.id === roomId ? point : labelPoint;
                    return at ? { ...room, labelPoint: at } : room;
                  }),
                },
                roomId,
              ),
            )
          }
          wash={
            trace && !three && !sourceOnly && !repairing
              ? 1 - opacity / 100
              : 0
          }
          trace={trace && !three && !sourceOnly}
          lines={snap || tool === "pair" ? lines : []}
          camera={camera}
          sync={sync}
        />
        {three && (
          <button className="fp-expand" onClick={() => swap(false)}>
            2D ↗
          </button>
        )}
      </div>
      <div inert={design.editing} className={"fp-view " + (!three ? "fp-mini" : "fp-main") + (!three && !pip ? " fp-pip-closed" : "")}>
        {!three && <PipToggle open={pip} set={setPip} label="3D" />}
        {model.scene ? (
          <Viewer3D
            studio
            design={design.display}
            renovation={designing?design.renovation:null}
            furniture={itemEvents}
            isolate={design.editing}
            preset={preset}
            control={viewControl}
            camera={cameraSettings}
            display={display}
            exterior={exterior}
            onTopDown={() => switchView("top")}
            sectionMode={{ hideCeilings: !ceiling }}
            onSectionModeChange={(value) => setCeiling(!value.hideCeilings)}
            scene={model.scene}
            selection={selection ?? null}
            onPick={(p) => {
              const face: {id: string; side: "A" | "B"} | undefined = p.kind === "wall" && (p.side === "A" || p.side === "B")
                ? { id: p.id, side: p.side }
                : p.kind === "wall" && p.side === "end" && designing
                  ? // A wall tip continues face A, or the face already picked.
                    { id: p.id, side: id === p.id && side ? side : "A" }
                  : undefined;
              setFace(face);
              select(
                designing &&
                  !face &&
                  p.kind !== "floor" &&
                  !design.isColumn(p.id)
                  ? undefined
                  : p.id,
              );
            }}
          />
        ) : (
          <p>{model.message}</p>
        )}
        {!three && (
          <button className="fp-expand" onClick={() => swap(true)}>
            3D ↗
          </button>
        )}
      </div>
      <div className="fp-side" key={designing?"design":reviewing ? "review" : "properties"}>
        {designing&&rendering?<RenderPanel projectId={projectId} control={viewControl} design={design.display} ready={three&&!design.locked}/>:designing?<>{design.properties}<DesignSummary design={design.display} rooms={l.rooms} onQuote={() => setQuoting(true)} /></>:<>
        {!showPrompt && !reviewing && pending.total>0 && !correction && (
          <button className="fp-pending" onClick={()=>setPrompt(true)}>
            <strong>Review heights &amp; alerts ({pending.total})</strong>
            {pending.columns ? "Pending columns can leave rooms open." : "Finish checking the plan before validation."}
          </button>
        )}
        {reviewing ? (
          <section className="fp-checks">
            <h2>
              Review &amp; validate
              <button
                aria-label="Close review"
                onClick={() => setReviewing(false)}
              >
                &times;
              </button>
            </h2>
            {heightControls}
            {structureControls}
            {review}
          </section>
        ) : (
          <>
            {tool !== "select" && tool !== "pan" && (
              <section className="fp-tool">
                <h3>{labels[tool]}</h3>
                {tool === "outdoor" && (
                  <div className="fp-steps">
                    <svg viewBox="0 0 120 64" aria-hidden="true">
                      <polygon
                        points="12,52 18,12 78,8 108,40 70,56"
                        fill="#9fd37c"
                        fillOpacity=".45"
                      />
                      <polyline
                        points="12,52 18,12 78,8 108,40 70,56"
                        fill="none"
                        stroke="#3f7d22"
                        strokeWidth="2"
                      />
                      <line
                        x1="70"
                        y1="56"
                        x2="12"
                        y2="52"
                        stroke="#3f7d22"
                        strokeWidth="1.5"
                        strokeDasharray="4 3"
                      />
                      <circle cx="12" cy="52" r="6" fill="white" stroke="#3f7d22" strokeWidth="2" />
                      <circle cx="12" cy="52" r="2" fill="#3f7d22" />
                    </svg>
                    <ol>
                      <li>Click each corner of the lawn, in order around it.</li>
                      <li>
                        The <b>green shading</b> is exactly what becomes the
                        outdoor area. The dashed edge closes it.
                      </li>
                      <li>
                        Click the <b>ringed first corner</b> or press Enter to
                        finish.
                      </li>
                    </ol>
                    <p>
                      {points.length} corner{points.length === 1 ? "" : "s"}
                      {points.length < 3 ? " · at least 3 needed" : ""}.
                      Backspace removes the last corner, Esc cancels. No walls
                      are added.
                    </p>
                    <div>
                      <button
                        disabled={!points.length}
                        onClick={() => setPoints(points.slice(0, -1))}
                      >
                        Undo corner
                      </button>
                      <button
                        disabled={points.length < 3}
                        onClick={() => attempt(() => finishOutdoor(points))}
                      >
                        Finish area
                      </button>
                    </div>
                  </div>
                )}
                {tool==="niche" && <>
                  <p>Point at either face of a straight wall. The blue outline marks the recess.</p>
                  <NicheFields value={niche} change={setNiche}/>
                </>}
                {(wallTool(tool) ||
                  (hosted(tool) && tool!=="niche") ||
                  tool === "square" ||
                  tool === "round") && (
                  <label>
                    {tool === "square" || tool === "round"
                      ? "Size (mm)"
                      : "Width (mm)"}
                    <input
                      type="number"
                      placeholder="Default"
                      min="1"
                      value={width}
                      onChange={(e) => setWidth(e.target.value)}
                    />
                  </label>
                )}
                {(tool === "line" || tool === "partition") && (
                  <>
                    <label>
                      Length (mm)
                      <input
                        type="number"
                        min="1"
                        placeholder="Free"
                        value={length}
                        onChange={(e) => setLength(e.target.value)}
                      />
                    </label>
                    <label>
                      Orthogonal
                      <input
                        type="checkbox"
                        checked={ortho}
                        onChange={(e) => setOrtho(e.target.checked)}
                      />
                    </label>
                  </>
                )}
                {trace && hosted(tool) && tool!=="niche" && (
                  <label>
                    Match jambs
                    <input
                      type="checkbox"
                      checked={jambs}
                      onChange={(e) => setJambs(e.target.checked)}
                    />
                  </label>
                )}
                <button onClick={() => choose("select")}>Cancel</button>
              </section>
            )}

            {preview?.ok && preview.changed && (
              <p>3D uses suggested heights. Confirm dimensions in review.</p>
            )}
            {currentOpening?.niche ? (
              <NicheInspector key={JSON.stringify(currentOpening)} opening={currentOpening}
                save={opening=>attempt(()=>commit(run(l,{type:"save-opening",opening}),opening.id))}
                remove={remove}/>
            ) : cad &&
            (active?.type === "opening" || active?.type === "structural") ? (
              <div className="fp-checks">
                {cadOpening&&<OpeningStyle item={cadOpening} onChange={patch=>changeCad({...cad.level,openings:cad.level.openings.map(o=>o===cadOpening?{...o,...patch}:o)})}/>}
                <CadDraftFields
                  level={cad.level}
                  selection={active}
                  onChange={changeCad}
                  onPreview={showOpening}
                />
                <button onClick={remove}>Delete selection</button>
              </div>
            ) : (
              <Inspector
                level={l}
                id={id}
                change={(next) => attempt(() => commit(next))}
                remove={remove}
                deselect={() => select(undefined)}
              />
            )}
            {currentWall && (
              <div className="fp-tool">
                <span>Source &middot; {currentWall.source.kind}</span>
                <button
                  onClick={() =>
                    attempt(() => {
                      const o = newOpening(l, currentWall, uid("open"));
                      if (!o) throw Error("No clear opening space.");
                      setDraftOpening(o);
                      setDraftPreview(o);
                    })
                  }
                >
                  Add opening
                </button>
              </div>
            )}
            {(draftOpening || (!cad && currentOpening && !currentOpening.niche)) && (
              <details className="fp-checks" open={!!draftOpening}>
                <summary>Opening details</summary>
                <OpeningFields
                  key={id}
                  level={l}
                  opening={draftOpening ?? currentOpening!}
                  kind={draftOpening ? "new" : "existing"}
                  onApply={(opening) =>
                    attempt(() =>
                      commit(
                        run(l, { type: "save-opening", opening }),
                        opening.id,
                      ),
                    )
                  }
                  onPreview={(o) => setDraftPreview(o ?? undefined)}
                  onCancel={() => {
                    setDraftOpening(undefined);
                    setDraftPreview(undefined);
                  }}
                />
              </details>
            )}
            <div className="fp-tool">
              <EntityPicker
                level={l}
                cadLevel={planCad}
                selection={active}
                onSelect={chooseEntity}
              />
            </div>
          </>
        )}
        {repair && original && (
          <div className="fp-tool">
            <strong>Column junctions &middot; {repair.count}</strong>
            <p>
              {original.level.rooms.length} &rarr;{" "}
              {repair.next.level.rooms.length} rooms
            </p>
            {repair.changes.map((c) => (
              <p key={c.id}>
                {c.from} &rarr; {c.to} mm
              </p>
            ))}
            <button
              onClick={() =>
                setRepairPreview(correction ? undefined : original)
              }
            >
              {correction ? "Cancel preview" : "Preview fix"}
            </button>
            {correction && (
              <button onClick={() => publish(correction, undefined)}>
                Apply fix
              </button>
            )}
          </div>
        )}
        {trace && source && !three && (
          <div className="fp-tool">
            <label>
              Snap to CAD
              <input
                type="checkbox"
                checked={snap}
                onChange={(e) => setSnap(e.target.checked)}
              />
            </label>
            <label>
              CAD opacity
              <input
                type="range"
                value={opacity}
                onChange={(e) => setOpacity(+e.target.value)}
              />
            </label>
            {camera && layer && (
              <CadRepair
                layer={layer}
                camera={camera}
                issuePoint={marker}
                level={l}
                dispatch={dispatch}
                onActive={setRepairing}
              />
            )}
            {cad && !repairing && (
              <button
                onClick={() => {
                  if (blank) {
                    choose("select");
                    return;
                  }
                  if (
                    confirm(
                      "Replace this layout after the first wall is drawn? The original drawing and saved versions will be kept.",
                    )
                  ) {
                    setBlank(true);
                    choose("line");
                  }
                }}
              >
                {blank ? "Cancel blank trace" : "Trace from scratch"}
              </button>
            )}
          </div>
        )}
        </>}
        <div className="fp-tool" inert={design.editing}>
          <h3>Display</h3>
          <label>
            Grid
            <input
              type="checkbox"
              checked={three ? !display.hidden.grid : grid}
              onChange={(e) =>
                three
                  ? setDisplay({
                      ...display,
                      hidden: { ...display.hidden, grid: !e.target.checked },
                    })
                  : setGrid(e.target.checked)
              }
            />
          </label>
          <label>
            Wall opacity
            <input
              type="range"
              value={three ? display.walls : walls}
              onChange={(e) =>
                three
                  ? setDisplay({ ...display, walls: +e.target.value })
                  : setWalls(+e.target.value)
              }
            />
          </label>
          <label>
            Floor opacity
            <input
              type="range"
              value={
                three
                  ? display.floors
                  : (floors ?? (trace ? 74 : l.underlay ? 24 : 91))
              }
              onChange={(e) =>
                three
                  ? setDisplay({ ...display, floors: +e.target.value })
                  : setFloors(+e.target.value)
              }
            />
          </label>
        </div>
      </div>
    </div>
  );
}
