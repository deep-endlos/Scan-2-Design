import type { AssetContainer } from "@babylonjs/core/assetContainer.js";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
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
import { itemSize } from "@scan-design/shared/geometry";
import { fetchWithNestlikeSession } from "../api/nestlike";

interface Entry {
  key: string;
  asset: CatalogueAsset;
  holder: TransformNode;
  /** Shown at the real size until the model loads, and if it cannot. */
  block: AbstractMesh;
  frame: AbstractMesh;
  model: AbstractMesh[];
  home: PlacedItem;
  /** Height of the level's floor in millimetres. */
  floor: number;
}
/** Stands in for the catalogue item that is about to be placed. */
const GHOST = "ghost";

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
  const container = await LoadAssetContainerAsync(bytes, scene, {
    pluginExtension: ".glb",
  });
  // The viewer has no surroundings to reflect, so a mirror would be black.
  for (const material of container.materials)
    if (
      material instanceof PBRMaterial &&
      (material.metallic ?? 0) > 0.9 &&
      (material.roughness ?? 1) < 0.1
    ) {
      material.metallic = 0;
      material.roughness = 0.25;
      material.albedoColor = new Color3(0.62, 0.74, 0.8);
    }
  return container;
}

/** Placed GLB furniture. Kept apart from the generated architecture meshes. */
export function furniture(scene: Scene) {
  const entries = new Map<string, Entry>();
  const models = new Map<string, Promise<AssetContainer>>();
  const owners = new WeakMap<AbstractMesh, string>();
  let opacity = 1;
  let blockMaterial: StandardMaterial | undefined;

  const baseOf = ({ asset }: Entry, item: PlacedItem) =>
    asset.mount === "wall" ? (item.elevationMm ?? asset.mountHeightMm ?? 0) : 0;
  function stand(entry: Entry, item: PlacedItem) {
    const { holder, asset } = entry;
    holder.position.set(
      item.x / 1000,
      (entry.floor + baseOf(entry, item)) / 1000,
      item.y / 1000,
    );
    // Plan angles run counter-clockwise, Babylon's run clockwise from above.
    holder.rotation.y = (-item.rotationDeg * Math.PI) / 180;
    const size = itemSize(item, asset),
      usual = itemSize({}, asset);
    holder.scaling.set(
      size.widthMm / usual.widthMm,
      size.heightMm / usual.heightMm,
      size.depthMm / usual.depthMm,
    );
  }
  function own(mesh: AbstractMesh, id: string) {
    if (id === GHOST) {
      mesh.isPickable = false;
      mesh.visibility = 0.65;
      return;
    }
    owners.set(mesh, id);
    mesh.visibility = opacity;
  }
  async function fill(id: string, entry: Entry) {
    let pending = models.get(entry.key);
    if (!pending) {
      const url = API_BASE_PATH + "/catalogue/" + entry.key + "/model";
      pending = load(url, scene);
      models.set(entry.key, pending);
      // A later placement of the same item tries again.
      pending.catch(() => models.delete(entry.key));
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
    const { widthMm, heightMm, depthMm } = itemSize({}, asset);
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
      key: asset.assetId + "/" + asset.revision,
      asset,
      holder,
      block,
      frame,
      model: [],
      home: item,
      floor: 0,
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
      for (const [id, entry] of entries)
        if (!present.has(id) && id !== GHOST) drop(id, entry);
      for (const item of items) {
        const asset = assets.find(
          (a) => a.assetId === item.assetId && a.revision === item.revision,
        );
        const elevation = elevations.get(item.levelId);
        if (!asset || elevation === undefined) continue;
        let entry = entries.get(item.id);
        if (entry && entry.key !== asset.assetId + "/" + asset.revision) {
          drop(item.id, entry);
          entry = undefined;
        }
        entry ??= create(item, asset);
        entry.home = item;
        entry.floor = elevation;
        stand(entry, item);
        entry.holder.setEnabled(!view.hidden);
        entry.frame.setEnabled(item.id === view.selected);
        for (const mesh of [entry.block, ...entry.model])
          mesh.visibility = opacity;
      }
    },
    /** The saved state of an item, with the height of its lower edge. */
    find(id: string | undefined) {
      const entry = id === undefined ? undefined : entries.get(id);
      return (
        entry && {
          item: entry.home,
          asset: entry.asset,
          floor: entry.floor,
          heightOf: (item: PlacedItem) =>
            (entry.floor + baseOf(entry, item)) / 1000,
        }
      );
    },
    /** Shows an item somewhere else for now. Without a place it goes back. */
    preview(id: string, item?: PlacedItem) {
      const entry = entries.get(id);
      if (entry) stand(entry, item ?? entry.home);
    },
    /** Shows a catalogue item where it would land. */
    ghost(item?: PlacedItem, asset?: CatalogueAsset, floor = 0) {
      let entry = entries.get(GHOST);
      if (entry && (!item || entry.asset !== asset)) {
        drop(GHOST, entry);
        entry = undefined;
      }
      if (!item || !asset) return;
      entry ??= create({ ...item, id: GHOST }, asset);
      entry.floor = floor;
      stand(entry, item);
    },
  };
}
