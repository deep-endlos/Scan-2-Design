import { useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  DxfInfo,
  FloorplanDocument,
  LayerPreview,
} from "@scan-design/shared";
import { detectRooms } from "@scan-design/shared/geometry";
import { buildSceneModel } from "@scan-design/shared/scene";
import { DxfLayerPicker, PlanEditor } from "../src/editor2d";
import { Viewer3D } from "../src/viewer3d";

interface Evidence {
  source: {
    layers: DxfInfo["layers"];
    units: DxfInfo["units"];
    unitSource: DxfInfo["unitSource"];
    boundsInDrawingUnits: DxfInfo["bbox"];
    layerPreview: LayerPreview;
  };
  architecture: { level?: FloorplanDocument["levels"][number] };
}

function Benchmark({ source, architecture }: Evidence) {
  const [document, setDocument] = useState<FloorplanDocument | undefined>(
    architecture.level && {
      schemaVersion: 1,
      units: "mm",
      levels: [architecture.level],
    },
  );
  const initial =
    architecture.level &&
    ({ schemaVersion: 1, units: "mm", levels: [architecture.level] } as const);
  return (
    <>
      <section data-capture="source">
        <DxfLayerPicker
          info={{
            layers: source.layers,
            units: source.units,
            unitSource: source.unitSource,
            bbox: source.boundsInDrawingUnits,
          }}
          preview={source.layerPreview}
          onNormalize={() => {}}
        />
      </section>
      {document && (
        <section data-capture="editor">
          <PlanEditor
            document={document}
            onChange={setDocument}
            geometry={{ detectRooms }}
          />
        </section>
      )}
      {initial && new URLSearchParams(location.search).has("model") && (
        <section data-capture="model">
          <Viewer3D
            scene={buildSceneModel({ ...initial, levels: [...initial.levels] })}
            onReady={() => {
              window.document.body.dataset.modelReady = "true";
            }}
          />
        </section>
      )}
    </>
  );
}

const response = await fetch("/cad-benchmark-evidence");
if (!response.ok)
  throw new Error("The local CAD benchmark export is unavailable.");
const evidence = (await response.json()) as Evidence;
createRoot(document.getElementById("root")!).render(
  <Benchmark {...evidence} />,
);
