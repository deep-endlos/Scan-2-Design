import type { AssetContainer } from "@babylonjs/core/assetContainer.js";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { CreateLineSystem } from "@babylonjs/core/Meshes/Builders/linesBuilder.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import type { Scene } from "@babylonjs/core/scene.js";
import {
  API_BASE_PATH,
  type CatalogueAsset,
  type PlacedItem,
} from "@scan-design/shared";
import { fetchWithNestlikeSession } from "../api/nestlike";

interface Entry {
  asset: string;
  holder: TransformNode;
  /** Shown at the real size until the model loads, and if it cannot. */
  block: AbstractMesh;
  frame: AbstractMesh;
  model: AbstractMesh[];
  home: { x: number; y: number };
}

async function load(url: string, scene: Scene): Promise<AssetContainer> {
  const [response] = await Promise.all([
    fetchWithNestlikeSession(url),
    // Only fetched once a design contains furniture. Material extensions stay
    // out so the viewer reads the same core PBR values as Cycles.
    import("@babylonjs/loaders/glTF/2.0/glTFLoader.js"),
    import("@babylonjs/loaders/glTF/glTFFileLoader.js"),
    import("@babylonjs/loaders/glTF/2.0/Extensions/KHR_texture_transform.js"),
  ]);
  if (!response.ok) throw new Error("Model unavailable");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (scene.isDisposed) throw new Error("Viewer closed");
  return LoadAssetContainerAsync(bytes, scene, { pluginExtension: ".glb" });
}

/** Placed GLB furniture. Kept apart from the generated architecture meshes. */
export function furniture(scene: Scene) {
  const entries = new Map<string, Entry>();
  const models = new Map<string, Promise<AssetContainer>>();
  const owners = new WeakMap<AbstractMesh, string>();
  let opacity = 1;
  let blockMaterial: StandardMaterial | undefined;

  function stand(entry: Entry, { x, y }: { x: number; y: number }) {
    entry.holder.position.x = x / 1000;
    entry.holder.position.z = y / 1000;
  }
  function own(mesh: AbstractMesh, id: string) {
    owners.set(mesh, id);
    mesh.visibility = opacity;
  }
  async function fill(id: string, entry: Entry) {
    let pending = models.get(entry.asset);
    if (!pending) {
      const url = API_BASE_PATH + "/catalogue/" + entry.asset + "/model";
      pending = load(url, scene);
      models.set(entry.asset, pending);
      // A later placement of the same item tries again.
      pending.catch(() => models.delete(entry.asset));
    }
    const container = await pending;
    if (scene.isDisposed || entries.get(id) !== entry) return;
    const { rootNodes } = container.instantiateModelsToScene(
      (name) => name,
      false,
      { doNotInstantiate: true },
    );
    // Babylon mirrors glTF into its left-handed space facing up the plan. A
    // half turn makes the front face down the plan at zero rotation.
    const pivot = new TransformNode("furniture:" + id, scene);
    pivot.rotation.y = Math.PI;
    for (const node of rootNodes) node.parent = pivot;
    const { min, max } = pivot.getHierarchyBoundingVectors(true);
    pivot.position.set(-(min.x + max.x) / 2, -min.y, -(min.z + max.z) / 2);
    pivot.parent = entry.holder;
    entry.model = pivot.getChildMeshes(false);
    for (const mesh of entry.model) own(mesh, id);
    entry.block.setEnabled(false);
  }
  function create(item: PlacedItem, asset: CatalogueAsset): Entry {
    const { widthMm, heightMm, depthMm = widthMm } = asset.dimensions;
    const w = widthMm / 1000,
      h = heightMm / 1000,
      d = depthMm / 1000;
    const holder = new TransformNode("item:" + item.id, scene);
    const block = CreateBox(
      "item-block:" + item.id,
      { width: w, height: h, depth: d },
      scene,
    );
    if (!blockMaterial) {
      blockMaterial = new StandardMaterial("item-block", scene);
      blockMaterial.diffuseColor = new Color3(0.72, 0.78, 0.86);
      blockMaterial.alpha = 0.6;
    }
    block.material = blockMaterial;
    block.position.y = h / 2;
    block.parent = holder;
    const corner = (i: number, y: number) =>
      new Vector3(
        i === 0 || i === 3 ? -w / 2 : w / 2,
        y,
        i < 2 ? -d / 2 : d / 2,
      );
    const ring = (y: number) => [0, 1, 2, 3, 0].map((i) => corner(i, y));
    const frame = CreateLineSystem(
      "item-frame:" + item.id,
      {
        lines: [
          ring(0.004),
          ring(h),
          ...[0, 1, 2, 3].map((i) => [corner(i, 0.004), corner(i, h)]),
        ],
      },
      scene,
    );
    frame.color = new Color3(0.08, 0.4, 0.98);
    frame.isPickable = false;
    frame.parent = holder;
    const entry: Entry = {
      asset: asset.assetId + "/" + asset.revision,
      holder,
      block,
      frame,
      model: [],
      home: item,
    };
    own(block, item.id);
    entries.set(item.id, entry);
    void fill(item.id, entry).catch(() => {
      // The sized block stays as the stand-in.
    });
    return entry;
  }
  function drop(id: string, entry: Entry) {
    entries.delete(id);
    // Materials belong to the shared model, so keep them for other copies.
    entry.holder.dispose(false, false);
  }
  return {
    idOf: (mesh: AbstractMesh | null | undefined) =>
      mesh ? owners.get(mesh) : undefined,
    sync(
      items: PlacedItem[],
      assets: CatalogueAsset[],
      elevations: ReadonlyMap<string, number>,
      view: { selected: string | undefined; hidden: boolean; faded: boolean },
    ) {
      opacity = view.faded ? 0.18 : 1;
      const present = new Set(items.map((i) => i.id));
      for (const [id, entry] of entries) if (!present.has(id)) drop(id, entry);
      for (const item of items) {
        const asset = assets.find(
          (a) => a.assetId === item.assetId && a.revision === item.revision,
        );
        const elevation = elevations.get(item.levelId);
        if (!asset || elevation === undefined) continue;
        let entry = entries.get(item.id);
        if (entry && entry.asset !== asset.assetId + "/" + asset.revision) {
          drop(item.id, entry);
          entry = undefined;
        }
        entry ??= create(item, asset);
        entry.home = item;
        stand(entry, item);
        entry.holder.position.y = elevation / 1000;
        // Plan angles run counter-clockwise, Babylon's run clockwise from above.
        entry.holder.rotation.y = (-item.rotationDeg * Math.PI) / 180;
        entry.holder.setEnabled(!view.hidden);
        entry.frame.setEnabled(item.id === view.selected);
        for (const mesh of [entry.block, ...entry.model])
          mesh.visibility = opacity;
      }
    },
    /**
     * Follows the pointer across the horizontal plane through the grabbed
     * point. Returns undefined when the pointer is above the horizon.
     */
    grab(id: string, at: Vector3) {
      const entry = entries.get(id);
      if (!entry) return undefined;
      const offset = entry.holder.position.subtract(at);
      let to: { x: number; y: number } | undefined;
      return {
        move() {
          const ray = scene.createPickingRay(
            scene.pointerX,
            scene.pointerY,
            Matrix.Identity(),
            scene.activeCamera,
          );
          const reach = (at.y - ray.origin.y) / ray.direction.y;
          if (!(reach > 0 && reach < 60)) return;
          const p = ray.origin.add(ray.direction.scale(reach)).add(offset);
          to = { x: Math.round(p.x * 1000), y: Math.round(p.z * 1000) };
          stand(entry, to);
        },
        moved: () => to,
        cancel: () => stand(entry, entry.home),
      };
    },
  };
}
