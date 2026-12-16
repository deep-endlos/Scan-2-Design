import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { detectRooms } from "@scan-design/shared/geometry";
import {
  assertFloorplanIntegrity,
  cadEditableDraftSchema,
  projectCadDraft,
  type DxfInfo,
  type FloorplanDocument,
  type LayerPreview,
  type Level,
  type NormalizeSourceRequest,
} from "@scan-design/shared";
import {
  floorplanFixtures,
  type FloorplanFixtureName,
} from "@scan-design/shared/fixtures";
import {
  DxfLayerPicker,
  PlanEditor,
  RasterCalibration,
  type EditorGeometry,
} from "../index";
import { calibrationScale } from "../coordinates";

const fixture = floorplanFixtures["with-columns"];
const fixtureLevel = fixture.levels[0]!;
const markers = new Map(fixtureLevel.nodes.map((node) => [node.id, node]));

// Fixture-only geometry stand-in. Production stories can be run with Agent 5's library after integration.
const fixtureGeometry: EditorGeometry = {
  detectRooms(level) {
    const walls = new Set(level.walls.map(({ id }) => id));
    return level.rooms.filter(({ boundaryWallIds }) =>
      boundaryWallIds.every((id) => walls.has(id)),
    );
  },
};

const dxfInfo: DxfInfo = {
  units: "mm",
  unitSource: "guess",
  bbox: { min: { x: 0, y: 0 }, max: { x: 8000, y: 6500 } },
  layers: [
    {
      name: "A-WALL",
      suggestedRole: "wall",
      entityCounts: { LINE: fixtureLevel.walls.length },
      color: "#385771",
    },
    {
      name: "S-COLS",
      suggestedRole: "column",
      entityCounts: { CIRCLE: 1 },
      color: "#a04422",
    },
  ],
};
const preview: LayerPreview = {
  sourceId: "source_story",
  bbox: dxfInfo.bbox,
  primitives: [
    ...fixtureLevel.walls.map((wall) => {
      const { x: ax, y: ay } = markers.get(wall.startNodeId)!;
      const { x: bx, y: by } = markers.get(wall.endNodeId)!;
      return {
        kind: "segment" as const,
        layer: "A-WALL",
        a: { x: ax, y: ay },
        b: { x: bx, y: by },
      };
    }),
    {
      kind: "circle",
      layer: "S-COLS",
      center: { x: 1000, y: 1000 },
      radius: 500,
    },
  ],
  truncated: false,
};

function makeSixtyWalls(): FloorplanDocument {
  const level: Level = {
    ...fixtureLevel,
    id: "level_60",
    walls: [],
    nodes: [],
    openings: [],
    rooms: [],
    structural: [],
  };
  for (let index = 0; index < 15; index++) {
    const ox = (index % 5) * 1800;
    const oy = Math.floor(index / 5) * 1600;
    const points = [
      { x: ox, y: oy },
      { x: ox + 1400, y: oy },
      { x: ox + 1400, y: oy + 1200 },
      { x: ox, y: oy + 1200 },
    ];
    const nodes = points.map((point, corner) => ({
      ...point,
      id: `node_${index}_${corner}`,
    }));
    level.nodes.push(...nodes);
    level.walls.push(
      ...nodes.map((node, corner) => ({
        id: `wall_${index}_${corner}`,
        startNodeId: node.id,
        endNodeId: nodes[(corner + 1) % 4]!.id,
        source: { kind: "draw" as const },
        thicknessMm: 120,
        loadBearing: null,
      })),
    );
  }
  return { ...fixture, levels: [level] };
}

function makeDoorBeamOverlap(): FloorplanDocument {
  const level: Level = {
    ...fixtureLevel,
    id: "level_door_beam_overlap",
    openings: [
      {
        id: "open_overlap_near_column",
        wallId: "wall_1",
        kind: "door",
        offsetMm: 350,
        widthMm: 950,
        heightMm: 2100,
        sillHeightMm: 0,
      },
      {
        id: "open_overlap_second",
        wallId: "wall_1",
        kind: "door",
        offsetMm: 2700,
        widthMm: 800,
        heightMm: 2100,
        sillHeightMm: 0,
      },
    ],
    structural: fixtureLevel.structural.map((item) =>
      item.kind === "beam"
        ? {
            ...item,
            id: "beam_overlapping_doors",
            geometry: {
              shape: "segment",
              a: { x: 75, y: 0 },
              b: { x: 4525, y: 0 },
              widthMm: 250,
              depthMm: 300,
            },
            elevation: { bottomMm: 2400, topMm: 2700 },
          }
        : {
            ...item,
            geometry: {
              shape: "rect",
              center: { x: 1450, y: 0 },
              widthMm: 300,
              depthMm: 300,
              rotationDeg: 0,
            },
          },
    ),
  };
  return { ...fixture, levels: [level] };
}

const raster = { widthPx: 640, heightPx: 480 };
function makeRaster() {
  const canvas = window.document.createElement("canvas");
  canvas.width = raster.widthPx;
  canvas.height = raster.heightPx;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = "#516575";
  context.lineWidth = 4;
  context.strokeRect(120, 90, 400, 290);
  context.beginPath();
  context.moveTo(120, 320);
  context.lineTo(230, 320);
  context.lineTo(230, 380);
  context.stroke();
  return canvas.toDataURL();
}

function DocumentStory({
  initial,
  underlayUrl,
  acknowledgeSaves = false,
}: {
  initial: FloorplanDocument;
  underlayUrl?: string;
  acknowledgeSaves?: boolean;
}) {
  const [{ document, acknowledgedDraft }, setDraft] = useState<{
    document: FloorplanDocument;
    acknowledgedDraft?: FloorplanDocument;
  }>({ document: initial });
  return (
    <>
      <PlanEditor
        document={document}
        {...(acknowledgedDraft ? { acknowledgedDraft } : {})}
        geometry={fixtureGeometry}
        {...(underlayUrl ? { underlayUrl } : {})}
        onChange={(next) => {
          assertFloorplanIntegrity(next);
          if (!acknowledgeSaves) {
            setDraft({ document: next });
            return;
          }
          const echo = structuredClone(next);
          setDraft({ document: echo });
          window.setTimeout(() => {
            setDraft((current) =>
              current.document === echo
                ? {
                    acknowledgedDraft: next,
                    document: {
                      ...next,
                      levels: next.levels.map((level) => ({
                        ...level,
                        rooms: detectRooms(level),
                      })),
                    },
                  }
                : current,
            );
          }, 50);
        }}
      />
      <details>
        <summary>Current document</summary>
        <pre data-testid="document">{JSON.stringify(document, null, 2)}</pre>
      </details>
    </>
  );
}

function RasterStory() {
  const [url] = useState(makeRaster);
  const [plan, setPlan] = useState<FloorplanDocument>();
  if (plan) return <DocumentStory initial={plan} underlayUrl={url} />;
  return (
    <RasterCalibration
      raster={raster}
      underlayUrl={url}
      onCalibrate={({ pointA, pointB, realDistanceMm }) => {
        const scale = calibrationScale(pointA, pointB, realDistanceMm);
        if (!scale) return;
        setPlan({
          ...fixture,
          levels: [
            {
              ...fixtureLevel,
              id: "level_raster",
              walls: [],
              nodes: [],
              openings: [],
              rooms: [],
              structural: [],
              ceilingHeightMm: null,
              underlay: {
                assetKey: "story",
                scale,
                origin: { x: 0, y: 0 },
                opacity: 0.62,
                rotationDeg: 0,
              },
            },
          ],
        });
      }}
    />
  );
}

function DxfStory() {
  const [request, setRequest] = useState<NormalizeSourceRequest>();
  return (
    <>
      <DxfLayerPicker
        info={dxfInfo}
        preview={preview}
        onNormalize={setRequest}
      />
      {request && (
        <pre data-testid="normalize-request">{JSON.stringify(request)}</pre>
      )}
    </>
  );
}

function CadDraftStory() {
  // ?linked mirrors the project page: the plan overlays a drawing layer and
  // the parent owns the camera shared with the CAD source view.
  const linked = new URLSearchParams(location.search).has("linked");
  const [layer, setLayer] = useState<HTMLElement | null>(null);
  const [camera, setCamera] = useState({
    centerMm: { x: 2000, y: 0 },
    mmPerCssPixel: 10,
  });
  const overlap = makeDoorBeamOverlap().levels[0]!;
  const [draft, setDraft] = useState(() => {
    const vertical = {
      status: "unknown",
      reason: "source_is_planar",
      sourceRefs: [],
    };
    const openings = overlap.openings.map(
      ({ id, kind, offsetMm, wallId, widthMm }) => ({
        id,
        kind,
        offsetMm,
        wallId,
        widthMm,
        vertical,
      }),
    );
    return cadEditableDraftSchema.parse({
      schemaVersion: 1,
      units: "mm",
      frame: "absolute_wcs_mm",
      level: {
        ...overlap,
        index: 0,
        elevationMm: 0,
        ceilingHeightMm: null,
        rooms: [],
        walls: overlap.walls.filter(({ id }) => id === "wall_1"),
        openings: [
          openings[0],
          {
            ...openings[0],
            id: "open_window",
            kind: "window",
            offsetMm: 1500,
            widthMm: 700,
          },
          openings[1],
        ],
        structural: [
          ...(new URLSearchParams(location.search).has("column")
            ? [
                {
                  id: "column_test",
                  kind: "column",
                  detectedBy: "heuristic",
                  status: "confirmed",
                  vertical,
                  geometry: {
                    shape: "rect",
                    center: { x: 150, y: 0 },
                    widthMm: 300,
                    depthMm: 300,
                    rotationDeg: 0,
                  },
                },
              ]
            : []),
          {
            id: "beam_polygon",
            kind: "beam",
            detectedBy: "heuristic",
            status: "suggested",
            vertical,
            geometry: {
              shape: "polygon",
              holes: [],
              outline: [
                { x: 75, y: -125 },
                { x: 4000, y: -125 },
                { x: 4400, y: 125 },
                { x: 75, y: 125 },
              ],
            },
          },
        ],
      },
    });
  });
  return (
    <>
      <PlanEditor
        document={projectCadDraft(draft)}
        cadDraft={draft}
        snapLines={[
          { a: { x: 1000, y: 3100 }, b: { x: 7000, y: 3100 } },
          { a: { x: 7000, y: 3300 }, b: { x: 1000, y: 3300 } },
        ]}
        geometry={{ detectRooms }}
        {...(linked
          ? {
              drawingLayer: layer,
              cadCamera: camera,
              onCadCameraChange: setCamera,
            }
          : {})}
        onCadChange={setDraft}
        onChange={() => {
          throw new Error("Expected CAD draft edit");
        }}
      />
      {linked && (
        <div
          ref={setLayer}
          className="cad-source__drawing"
          style={{ position: "relative", height: 480 }}
        />
      )}
      {linked && <pre data-testid="cad-camera">{JSON.stringify(camera)}</pre>}
      <pre data-testid="cad-draft">{JSON.stringify(draft)}</pre>
    </>
  );
}

const names = [
  ...Object.keys(floorplanFixtures),
  "raster",
  "dxf-layers",
  "60-walls",
  "door-beam-overlap",
  "save-acknowledgement",
  "cad-draft",
];
const story =
  new URLSearchParams(window.location.search).get("story") ?? "with-columns";
const selected = Object.hasOwn(floorplanFixtures, story)
  ? floorplanFixtures[story as FloorplanFixtureName]
  : fixture;
const root = window.document.getElementById("root")!;
root.style.cssText =
  "max-width: 1140px; margin: 20px auto; padding: 0 16px; font: 15px system-ui";
createRoot(root).render(
  <StrictMode>
    <nav
      aria-label="Stories"
      style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}
    >
      {names.map((name) => (
        <a
          key={name}
          href={`?story=${name}`}
          aria-current={name === story ? "page" : undefined}
        >
          {name}
        </a>
      ))}
    </nav>
    <h1>2D editor stories</h1>
    {story === "raster" ? (
      <RasterStory />
    ) : story === "dxf-layers" ? (
      <DxfStory />
    ) : story === "cad-draft" ? (
      <CadDraftStory />
    ) : (
      <DocumentStory
        initial={
          story === "60-walls"
            ? makeSixtyWalls()
            : story === "door-beam-overlap"
              ? makeDoorBeamOverlap()
              : selected
        }
        acknowledgeSaves={story === "save-acknowledgement"}
      />
    )}
  </StrictMode>,
);
