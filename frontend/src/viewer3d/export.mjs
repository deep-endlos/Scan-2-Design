// Node 24 entry point. Only accepts a server-resolved immutable snapshot.
import { readFile, writeFile } from "node:fs/promises";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { GLTF2Export } from "@babylonjs/serializers/glTF/2.0/glTFSerializer.js";
import { buildCadSceneModel, buildSceneModel } from "@scan-design/shared/scene";
import { renderSettingsSchema } from "@scan-design/shared";
import { applySceneModel } from "./applySceneModel.ts";

const { document, cadDraft, design, settings } = JSON.parse(
  await readFile("snapshot.json", "utf8"),
);
renderSettingsSchema.parse(settings);
const engine = new NullEngine();
try {
  const scene = new Scene(engine);
  const model = cadDraft
    ? buildCadSceneModel(cadDraft)
    : buildSceneModel(document);
  const meshes = applySceneModel(scene, model, {}, design, true);
  const allowed = new Set(meshes.values());
  for (const d of model.meshes) {
    const mesh = meshes.get(d.meshId);
    const material = mesh.material;
    const index = design.assets.findIndex((a) =>
      material.name.endsWith("/" + a.assetId + "/" + a.revision + "/"),
    );
    const asset = design.assets[index];
    const uv = mesh.getVerticesData("uv");
    if (uv && asset) {
      for (let i = 0; i < uv.length; i += 2) {
        uv[i] *= 1000 / asset.dimensions.widthMm;
        uv[i + 1] = 1 - (uv[i + 1] * 1000) / asset.dimensions.heightMm;
      }
      mesh.setVerticesData("uv", uv);
    }
    mesh.metadata = {
      ...d.metadata,
      meshId: d.meshId,
      role: d.material,
      finish: index,
    };
  }
  const gltf = await GLTF2Export.GLBAsync(scene, "scene", {
    shouldExportNode: (n) => allowed.has(n),
    metadataSelector: (m) => m,
    exportUnusedUVs: true,
  });
  await writeFile(
    "scene.glb",
    new Uint8Array(await gltf.glTFFiles["scene.glb"].arrayBuffer()),
  );
  await writeFile("settings.json", JSON.stringify(settings));
} finally {
  engine.dispose();
}
