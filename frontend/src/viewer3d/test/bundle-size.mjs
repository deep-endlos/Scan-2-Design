import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));
const viewer = fileURLToPath(
  new URL("../index.ts", import.meta.url),
).replaceAll("\\", "/");
const scene = fileURLToPath(
  new URL("../../../../shared/src/scene/index.ts", import.meta.url),
).replaceAll("\\", "/");
const baseline = `
  import { createElement } from "react";
  import { createRoot } from "react-dom/client";
  createRoot(document.querySelector("#root")).render(createElement("main"));
`;
const withViewer = `
  import { createElement } from "react";
  import { createRoot } from "react-dom/client";
  import { Viewer3D } from ${JSON.stringify(viewer)};
  import { buildSceneModel } from ${JSON.stringify(scene)};
  const model = buildSceneModel(window.floorplan ?? { schemaVersion: 1, units: "mm", levels: [] });
  createRoot(document.querySelector("#root")).render(createElement(Viewer3D, { scene: model }));
`;

async function measure(source) {
  const entry = `${root.replaceAll("\\", "/")}viewer-size-entry.js`;
  const buildResult = await build({
    configFile: false,
    root,
    logLevel: "error",
    oxc: { jsx: { runtime: "automatic" } },
    plugins: [
      {
        name: "viewer-size-entry",
        resolveId: (id) => (id === entry ? entry : null),
        load: (id) => (id === entry ? source : null),
      },
    ],
    build: { write: false, rolldownOptions: { input: entry } },
  });
  const buildOutputs = Array.isArray(buildResult) ? buildResult : [buildResult];
  const entries = buildOutputs.flatMap(({ output }) => output);
  return Object.fromEntries(
    ["js", "css"].map((extension) => {
      const contents = entries
        .filter(({ fileName }) => fileName.endsWith(`.${extension}`))
        .map((entry) => (entry.type === "chunk" ? entry.code : entry.source));
      return [
        extension,
        {
          bytes: contents.reduce(
            (sum, content) => sum + Buffer.byteLength(content),
            0,
          ),
          gzipBytes: contents.reduce(
            (sum, content) => sum + gzipSync(content).byteLength,
            0,
          ),
        },
      ];
    }),
  );
}

console.log(
  JSON.stringify(
    {
      reactOnly: await measure(baseline),
      withViewer: await measure(withViewer),
    },
    null,
    2,
  ),
);
