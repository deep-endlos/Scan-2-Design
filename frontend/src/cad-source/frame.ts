import {
  AcApDocManager,
  AcApOpenViewMode,
  AcApSettingManager,
  AcEdOpenMode,
  AcEdViewMode,
  acapAnalyzeUnsupportedDrawing,
  eventBus,
} from "@mlightcad/cad-simple-viewer";
import {
  AcDbLayout,
  AcDbLine,
  AcDbPolyline,
  AcGeBox2d,
  acdbHostApplicationServices,
} from "@mlightcad/data-model";
import type {
  AcDbDatabase,
  AcDbProgressdEventArgs,
} from "@mlightcad/data-model";
import { FontManager } from "@mlightcad/mtext-renderer";
import type { CadSourceCamera, CadSourceViewport } from "@scan-design/shared";
import { isFinitePoint } from "./viewport";
import type {
  CadFidelity,
  CadFrameWindow,
  CadLayout,
  CadSourceView,
} from "./viewport";

const frameWindow: CadFrameWindow = window;
const container = document.getElementById("drawing")!;
const fontsUrl = new URL("../../cad-fonts/", location.href).href;
const frameBudgetMs = 45_000;

function sameCamera(
  previous: CadSourceCamera | undefined,
  current: CadSourceCamera,
): boolean {
  if (!previous) return false;
  const tolerance = current.drawingUnitsPerCssPixel * 1e-6;
  return (
    Math.abs(
      current.drawingUnitsPerCssPixel - previous.drawingUnitsPerCssPixel,
    ) <= tolerance &&
    Math.abs(current.centerWcs.x - previous.centerWcs.x) <= tolerance &&
    Math.abs(current.centerWcs.y - previous.centerWcs.y) <= tolerance
  );
}

function registerLegacyPaperLayouts(db: AcDbDatabase) {
  const dictionary = db.objects.layout;
  for (const block of db.tables.blockTable.newIterator()) {
    if (!block.isPaperSapce || dictionary.getBtrIdAt(block.objectId)) continue;
    // R14 can have a populated paper-space BTR but predates LAYOUT objects.
    // Register its existing BTR in memory so MLightCAD can render the sheet.
    if (block.newIterator().next().done) continue;
    const layout = new AcDbLayout();
    layout.tabOrder = dictionary.maxTabOrder + 1;
    layout.layoutName = `Paper space ${layout.tabOrder}`;
    while (dictionary.has(layout.layoutName)) {
      layout.tabOrder += 1;
      layout.layoutName = `Paper space ${layout.tabOrder}`;
    }
    layout.blockTableRecordId = block.objectId;
    dictionary.setAt(layout.layoutName, layout);
    block.layoutId = layout.objectId;
  }
}

async function open(
  manager: AcApDocManager,
  bytes: ArrayBuffer,
  onFidelity: (fidelity: CadFidelity) => void,
): Promise<{ view: CadSourceView; detach: () => void }> {
  const draw = manager.curView;
  const fonts = FontManager.instance;
  const layoutManager = acdbHostApplicationServices().layoutManager;
  let unknownEntityCount = 0;
  const onProgress = (progress: AcDbProgressdEventArgs) => {
    if (
      progress.stage === "CONVERSION" &&
      progress.subStage === "PARSE" &&
      progress.subStageStatus === "END"
    ) {
      const stats = progress.data as
        { unknownEntityCount?: number } | undefined;
      unknownEntityCount = stats?.unknownEntityCount ?? 0;
    }
  };
  eventBus.on("open-file-progress", onProgress);
  let opened: boolean;
  try {
    opened = await manager.openDocument("source.dxf", bytes, {
      mode: AcEdOpenMode.Read,
      openViewMode: AcApOpenViewMode.Extents,
      // Plot flags control printing. On-screen visibility still follows layer on/frozen state.
      drawNoPlotLayers: true,
      convertInvisibleLayers: true,
      progressiveRendering: false,
      sysVars: { ucsicon: 0 },
    });
  } finally {
    eventBus.off("open-file-progress", onProgress);
  }
  if (!opened || !(await draw.waitUntilIdle(frameBudgetMs)))
    throw new Error("DXF render failed.");

  const db = manager.curDocument.database;
  registerLegacyPaperLayouts(db);
  const unsupported = acapAnalyzeUnsupportedDrawing(db, unknownEntityCount);
  const layers = manager.curDocument.layerStore;
  const layouts = [...db.objects.layout.entries()]
    .map(([, layout]) => ({
      name: layout.layoutName,
      order: layout.tabOrder,
      space:
        layout.blockTableRecordId === db.tables.blockTable.modelSpace.objectId
          ? ("model" as const)
          : ("paper" as const),
    }))
    .sort((left, right) => left.order - right.order)
    .map(({ name, space }) => ({ name, space }));
  const layoutListeners = new Set<(layout: CadLayout) => void>();
  const modelListeners = new Set<(camera: CadSourceCamera) => void>();
  let lastCamera: CadSourceCamera | undefined;
  let emission = 0;
  let contrast = false;
  let active = true;

  const assertActive = () => {
    if (!active) throw new Error("The CAD view has been disposed.");
  };
  const getLayout = (): CadLayout => {
    const name = layoutManager.findActiveLayout();
    return (
      layouts.find((layout) => layout.name === name) ?? { name, space: "model" }
    );
  };
  const readCamera = (): CadSourceCamera => {
    const center = { x: draw.width / 2, y: draw.height / 2 };
    const { x, y } = draw.screenToWorld(center);
    const right = draw.screenToWorld({ x: draw.width, y: center.y });
    return {
      centerWcs: { x, y },
      drawingUnitsPerCssPixel: Math.hypot(right.x - x, right.y - y) / center.x,
    };
  };
  const writeCamera = (camera: CadSourceCamera) => {
    assertActive();
    const { centerWcs, drawingUnitsPerCssPixel: scale } = camera;
    if (!isFinitePoint(centerWcs) || !Number.isFinite(scale) || scale <= 0)
      return;
    if (sameCamera(readCamera(), camera)) return;
    const halfWidth = (draw.width * scale) / 2;
    const halfHeight = (draw.height * scale) / 2;
    const min = { x: centerWcs.x - halfWidth, y: centerWcs.y - halfHeight };
    const max = { x: centerWcs.x + halfWidth, y: centerWcs.y + halfHeight };
    if (
      !isFinitePoint(min) ||
      !isFinitePoint(max) ||
      min.x >= max.x ||
      min.y >= max.y
    )
      return;
    draw.zoomTo(new AcGeBox2d(min, max), 1);
    scheduleCamera();
  };
  const scheduleCamera = () => {
    if (emission) return;
    emission = requestAnimationFrame(() => {
      emission = 0;
      if (!active || draw.width < 1 || draw.height < 1) return;
      const camera = readCamera();
      if (sameCamera(lastCamera, camera)) return;
      lastCamera = camera;
      if (getLayout().space === "model") {
        for (const listener of modelListeners) listener(readCamera());
      }
    });
  };
  const assertModel = () => {
    assertActive();
    if (getLayout().space !== "model")
      throw new Error("Select Model to use the WCS camera.");
  };
  const viewport: CadSourceViewport = {
    getCamera: () => {
      assertModel();
      return readCamera();
    },
    setCamera: (camera) => {
      assertModel();
      writeCamera(camera);
    },
    onCameraChange(listener) {
      assertModel();
      modelListeners.add(listener);
      return () => {
        modelListeners.delete(listener);
      };
    },
  };
  const reportFidelity = () => {
    if (!active) return;
    const { fonts: missingFonts, xrefs } = draw.missedData;
    onFidelity({
      missingFonts: Object.keys(missingFonts).sort(),
      missingGlyphCount: Object.keys(fonts.getUnsupportedChar()).length,
      unresolvedXrefs: xrefs.length,
      unsupportedEntities:
        unsupported.unknownEntityCount + unsupported.emptyProxyEntityCount,
    });
  };
  const setContrast = () => {
    const paper = getLayout().space === "paper";
    draw.backgroundColor = contrast ? 0x000000 : paper ? 0xffffff : 0x202830;
    draw.setCompareDisplay({ enabled: contrast, baseColor: 0xffffff });
  };
  const configureLayout = () => {
    draw.mode = AcEdViewMode.PAN;
    draw.setFreeOrbitEnabled(false);
    const layoutView = draw.activeLayoutView;
    if (layoutView && getLayout().space === "model") {
      const { directionFromTarget, up } = layoutView.getViewOrientation();
      layoutView.setViewOrientation({
        directionFromTarget: directionFromTarget.set(0, 0, 1),
        up: up.set(0, 1, 0),
      });
    }
    setContrast();
    lastCamera = undefined;
    scheduleCamera();
  };
  const onLayout = () =>
    queueMicrotask(() => {
      if (!active) return;
      configureLayout();
      for (const listener of layoutListeners) listener(getLayout());
      void draw.waitUntilIdle(frameBudgetMs).then(reportFidelity);
    });
  const onResize = () => {
    if (lastCamera && draw.width > 0 && draw.height > 0)
      writeCamera(lastCamera);
  };
  const view: CadSourceView = {
    get modelViewport() {
      return active && getLayout().space === "model" ? viewport : null;
    },
    getLayout,
    getLayouts: () => layouts.map((layout) => ({ ...layout })),
    setLayout(name) {
      assertActive();
      return layoutManager.setCurrentLayout(name, db);
    },
    onLayoutChange(listener) {
      assertActive();
      layoutListeners.add(listener);
      return () => {
        layoutListeners.delete(listener);
      };
    },
    getLayers: () =>
      layers.getLayers().map(({ name, isOn, isFrozen }) => ({
        name,
        visible: isOn && !isFrozen,
      })),
    onLayersChange(listener) {
      assertActive();
      const changed = () => listener(view.getLayers());
      layers.events.changed.addEventListener(changed);
      return () => {
        layers.events.changed.removeEventListener(changed);
      };
    },
    setLayerVisible(name, visible) {
      assertActive();
      const layer = layers.getLayers().find((row) => row.name === name);
      if (!layer) return false;
      if (visible && layer.isFrozen) layers.setLayerFrozen(name, false);
      layers.setLayerOn(name, visible);
      return (
        view.getLayers().find((row) => row.name === name)?.visible === visible
      );
    },
    getSnapLines() {
      assertModel();
      const visible = new Set(
        view
          .getLayers()
          .filter((l) => l.visible)
          .map((l) => l.name),
      );
      const lines: {
        a: { x: number; y: number };
        b: { x: number; y: number };
      }[] = [];
      const add = (
        a: { x: number; y: number } | undefined,
        b: { x: number; y: number } | undefined,
      ) => {
        if (
          a &&
          b &&
          isFinitePoint(a) &&
          isFinitePoint(b) &&
          (a.x !== b.x || a.y !== b.y)
        )
          lines.push({ a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } });
      };
      let remaining = 50000;
      for (const entity of db.tables.blockTable.modelSpace.newIterator()) {
        if (--remaining < 0) break;
        if (
          !visible.has(entity.layer) ||
          /(?:^|[-_ ])(?:dim|dims|dimensions|text|furn|furniture|hatch|anno)(?:$|[-_ ])/i.test(
            entity.layer,
          )
        )
          continue;
        if (entity instanceof AcDbLine) add(entity.startPoint, entity.endPoint);
        if (entity instanceof AcDbPolyline) {
          const count = entity.numberOfVertices;
          for (
            let i = 0;
            i < count - (entity.closed ? 0 : 1) && --remaining >= 0;
            i++
          )
            if (!entity.getBulgeAt(i))
              add(
                entity.getPointAtParam(i),
                entity.getPointAtParam((i + 1) % count),
              );
        }
      }
      return lines;
    },
    fitDrawing() {
      assertActive();
      const extents = draw.getDrawingExtents();
      if (extents && !extents.isEmpty()) {
        draw.zoomTo(extents);
        scheduleCamera();
      }
    },
    fitRegion({ min, max }) {
      assertActive();
      if (
        !isFinitePoint(min) ||
        !isFinitePoint(max) ||
        min.x >= max.x ||
        min.y >= max.y
      )
        return;
      draw.zoomTo(new AcGeBox2d(min, max));
      scheduleCamera();
    },
    zoom(factor) {
      if (!Number.isFinite(factor) || factor <= 0) return;
      const camera = readCamera();
      writeCamera({
        ...camera,
        drawingUnitsPerCssPixel: camera.drawingUnitsPerCssPixel / factor,
      });
    },
    pan(deltaCss) {
      if (!isFinitePoint(deltaCss)) return;
      const camera = readCamera();
      const point = view.cssToDrawing({
        x: draw.width / 2 - deltaCss.x,
        y: draw.height / 2 - deltaCss.y,
      });
      writeCamera({ ...camera, centerWcs: point });
    },
    drawingToCss(point) {
      assertActive();
      const { x, y } = draw.worldToScreen(point);
      return { x, y };
    },
    cssToDrawing(point) {
      assertActive();
      const { x, y } = draw.screenToWorld(point);
      return { x, y };
    },
    setHighContrast(enabled) {
      assertActive();
      contrast = enabled;
      setContrast();
    },
  };

  const keyActions = new Map<string, () => void>([
    ["+", () => view.zoom(1.25)],
    ["-", () => view.zoom(0.8)],
    ["0", view.fitDrawing],
    ["ArrowLeft", () => view.pan({ x: 48, y: 0 })],
    ["ArrowRight", () => view.pan({ x: -48, y: 0 })],
    ["ArrowUp", () => view.pan({ x: 0, y: 48 })],
    ["ArrowDown", () => view.pan({ x: 0, y: -48 })],
  ]);
  const canvas = draw.canvas;
  const onKey = (event: KeyboardEvent) => {
    const action = keyActions.get(event.key);
    if (!action || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  };
  canvas.tabIndex = 0;
  canvas.setAttribute(
    "aria-label",
    "Drawing canvas. Use arrow keys to pan, plus or minus to zoom, and zero to fit.",
  );
  canvas.addEventListener("keydown", onKey);
  draw.entitySelectionEnabled = false;
  layoutManager.events.layoutSwitched.addEventListener(onLayout);
  draw.events.viewChanged.addEventListener(scheduleCamera);
  draw.events.viewResize.addEventListener(onResize);
  eventBus.on("missed-data-changed", reportFidelity);
  configureLayout();
  view.fitDrawing();
  reportFidelity();
  return {
    view,
    detach: () => {
      active = false;
      cancelAnimationFrame(emission);
      canvas.removeEventListener("keydown", onKey);
      layoutManager.events.layoutSwitched.removeEventListener(onLayout);
      draw.events.viewChanged.removeEventListener(scheduleCamera);
      draw.events.viewResize.removeEventListener(onResize);
      eventBus.off("missed-data-changed", reportFidelity);
      layoutListeners.clear();
      modelListeners.clear();
    },
  };
}

let manager: AcApDocManager | undefined;
let detach: (() => void) | undefined;
let disposed = false;
frameWindow.cadSourceFrame = {
  async open(bytes, onFidelity) {
    if (disposed || manager)
      throw new Error("This CAD frame has already been used.");
    manager = AcApDocManager.createInstance({
      container,
      baseUrl: fontsUrl,
      autoResize: true,
      useMainThreadDraw: true,
      simpleUi: false,
      builtinOpenFileDialog: false,
      disableExport: true,
      notificationCenter: false,
    });
    if (!manager) throw new Error("WebGL is unavailable.");
    AcApSettingManager.instance.apply(
      { isShowViewCubeCompass: false, isShowCommandLine: false },
      { persist: false },
    );
    FontManager.instance.baseUrl = fontsUrl;
    FontManager.instance.enableFontCache = false;
    FontManager.instance.setDefaultFonts(["Noto Sans"]);
    FontManager.instance.setSymbolFonts([]);
    await FontManager.instance.loadFontsByNames(["Noto Sans"]);
    if (disposed) throw new Error("The CAD frame was disposed.");
    // MLightCAD performs an instanceof check in the frame's realm.
    const session = await open(
      manager,
      new Uint8Array(bytes).slice().buffer,
      onFidelity,
    );
    if (disposed) {
      session.detach();
      throw new Error("The CAD frame was disposed.");
    }
    detach = session.detach;
    return session.view;
  },
  dispose() {
    if (disposed) return;
    disposed = true;
    detach?.();
    manager?.mainView.stopAnimationLoop();
    // A pending upstream open owns the renderer until the frame is removed.
    if (detach) void manager?.destroy();
    detach = undefined;
  },
};
