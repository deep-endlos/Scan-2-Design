import type { AssetContainer } from "@babylonjs/core/assetContainer.js";
import type { AnimationGroup } from "@babylonjs/core/Animations/animationGroup.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { BUCKET, TOOLS, WORKER, toolUrl, type ToolId } from "./config";
import { holdTool, makeRig } from "./motion";
import { TRANSIENT } from "./reveal";

// One download per page, however often the viewer or project changes.
const files = new Map<string, Promise<ArrayBuffer>>();
function download(url: string) {
  let file = files.get(url);
  if (!file) {
    file = fetch(url).then(async (response) => {
      const bytes = await response.arrayBuffer();
      // A missing file can come back as the app's own HTML page.
      if (
        !response.ok ||
        new TextDecoder().decode(bytes.slice(0, 4)) !== "glTF"
      )
        throw Error("Not a GLB: " + url);
      return bytes;
    });
    file.catch(() => files.delete(url));
    files.set(url, file);
  }
  return file;
}

/** Loads the worker and tools into the scene, hidden, below one transient root. */
export async function loadWorker(scene: Scene) {
  const [{ LoadAssetContainerAsync }] = await Promise.all([
    import("@babylonjs/core/Loading/sceneLoader.js"),
    import("@babylonjs/loaders/glTF/2.0/glTFLoader.js"),
    import("@babylonjs/loaders/glTF/glTFFileLoader.js"),
    import("@babylonjs/loaders/glTF/2.0/Extensions/EXT_texture_webp.js"),
  ]);
  const loaded: AssetContainer[] = [];
  const root = new TransformNode("renovation", scene);
  root.metadata = TRANSIENT;
  root.doNotSerialize = true;
  root.setEnabled(false);
  function dispose() {
    loaded.forEach((c) => c.dispose());
    root.dispose();
  }
  async function add(url: string) {
    const bytes = new Uint8Array(await download(url));
    if (scene.isDisposed) throw Error("Viewer closed");
    const container = await LoadAssetContainerAsync(bytes, scene, {
      pluginExtension: ".glb",
    });
    if (scene.isDisposed) {
      container.dispose();
      throw Error("Viewer closed");
    }
    loaded.push(container);
    for (const node of [...container.meshes, ...container.transformNodes]) {
      node.metadata = TRANSIENT;
      node.doNotSerialize = true;
    }
    for (const mesh of container.meshes) mesh.isPickable = false;
    for (const material of container.materials) {
      material.doNotSerialize = true;
      // The viewer has no environment map, so real metal would render black.
      if (material instanceof PBRMaterial) {
        material.metallic = 0.15;
      }
    }
    container.animationGroups.forEach((g) => g.stop());
    container.addAllToScene();
    return container;
  }
  try {
    const names = Object.keys(TOOLS) as ToolId[];
    const [body, bucket, ...rest] = await Promise.all(
      [WORKER.url, BUCKET.url, ...names.map(toolUrl)].map(add),
    );
    const person = new TransformNode("renovation:worker", scene);
    person.parent = root;
    body!.rootNodes[0]!.parent = person;
    const find = (name: string) =>
      body!.transformNodes.find((n) => n.name === name);
    const rig = makeRig(find);
    const hand = find(WORKER.hand)!;
    const idle = body!.animationGroups.find((g) => g.name === WORKER.clip);
    // Skinned bounds come from the rest pose; do not cull a kneeling worker by them.
    for (const mesh of body!.meshes) mesh.alwaysSelectAsActiveMesh = true;
    // Bones carry the armature's 100x scale.
    const unit = 0.01;
    const tools = Object.fromEntries(
      names.map((name, i) => {
        const holder = new TransformNode("renovation:" + name, scene);
        const hold = holdTool(TOOLS[name]);
        holder.parent = hand;
        holder.position = hold.position.scale(unit);
        holder.rotationQuaternion = hold.rotation;
        holder.scaling.setAll(TOOLS[name].scale * unit);
        const model = rest[i]!.rootNodes[0] as TransformNode;
        // The worker's own root already converts handedness.
        model.rotationQuaternion = null;
        model.rotation.setAll(0);
        model.scaling.setAll(1);
        model.parent = holder;
        return [name, { holder, hold }];
      }),
    ) as Record<
      ToolId,
      { holder: TransformNode; hold: ReturnType<typeof holdTool> }
    >;
    const pail = new TransformNode("renovation:bucket", scene);
    pail.parent = root;
    bucket!.rootNodes[0]!.parent = pail;
    const meshes: AbstractMesh[] = loaded.flatMap((c) => c.meshes);
    // Compile the shaders now, so nobody pops in later.
    await Promise.all(
      meshes.map((mesh) => mesh.material?.forceCompilationAsync(mesh)),
    );
    if (scene.isDisposed) throw Error("Viewer closed");
    return {
      root,
      person,
      rig,
      idle: idle as AnimationGroup | undefined,
      tools,
      pail,
      meshes,
      dispose,
    };
  } catch (error) {
    if (!scene.isDisposed) dispose();
    throw error;
  }
}
export type Worker = Awaited<ReturnType<typeof loadWorker>>;
