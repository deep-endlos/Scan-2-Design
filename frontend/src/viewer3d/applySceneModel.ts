import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import {
  API_BASE_PATH,
  type DesignState,
  type CatalogueAsset,
} from "@scan-design/shared";

import {
  finishFor,
  isColumnSurface,
  wallContinuations,
} from "@scan-design/shared/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Material } from "@babylonjs/core/Materials/material.js";
import { PBRMetallicRoughnessMaterial } from "@babylonjs/core/Materials/PBR/pbrMetallicRoughnessMaterial.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type {
  SceneMaterialRole,
  SceneMesh,
  SceneModel,
  ScenePick,
  ScenePoint,
} from "@scan-design/shared/contracts";

function finishMaterial(scene: Scene, asset: CatalogueAsset, offline: boolean) {
  const path =
    API_BASE_PATH + "/catalogue/" + asset.assetId + "/" + asset.revision + "/";
  const material = new PBRMetallicRoughnessMaterial(path, scene);
  function map(name: "color" | "normalGL" | "roughness") {
    const texture = new Texture(path + name, scene, false, true);
    texture.gammaSpace = name === "color";
    texture.uScale = 1000 / asset.dimensions.widthMm;
    texture.vScale = 1000 / asset.dimensions.heightMm;
    return texture;
  }
  material.metallic = 0;
  material.roughness = 1;
  if (asset.color) {
    material.baseColor = Color3.FromHexString(asset.color).toLinearSpace();
    return material;
  }
  // Cycles resolves the pinned revision from RustFS without a browser texture readback.
  if (offline) return material;
  material.baseTexture = map("color");
  if (asset.maps.normalGL) material.normalTexture = map("normalGL");
  if (asset.maps.roughness)
    material.metallicRoughnessTexture = map("roughness");
  return material;
}

/** Fine vertical oak grain, drawn once and shared by every door in a scene. */
function woodGrain(scene: Scene): DynamicTexture | undefined {
  if (typeof document === "undefined") return undefined;
  const texture = new DynamicTexture(
    "scan-design:door-grain",
    { width: 256, height: 512 },
    scene,
    true,
  );
  const context = texture.getContext();
  context.fillStyle = "#6a5d4c";
  context.fillRect(0, 0, 256, 512);
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let i = 0; i < 520; i++) {
    const x = random() * 256;
    const dark = random() < 0.55;
    context.strokeStyle = dark
      ? `rgba(38, 30, 22, ${0.05 + random() * 0.13})`
      : `rgba(150, 134, 112, ${0.04 + random() * 0.1})`;
    context.lineWidth = 0.6 + random() * 1.6;
    context.beginPath();
    context.moveTo(x, 0);
    const drift = (random() - 0.5) * 8;
    context.lineTo(x + drift, 170);
    context.lineTo(x - drift, 340);
    context.lineTo(x + drift / 2, 512);
    context.stroke();
  }
  texture.update();
  texture.anisotropicFilteringLevel = 8;
  return texture;
}

/** Venetian-blind slats: a light panel with a fine shaded line per slat. */
function blindMaterial(scene: Scene, state: ModelState, offline: boolean) {
  if (state.blind) return state.blind;
  const material = new PBRMetallicRoughnessMaterial("scan-design:blind", scene);
  material.metallic = 0;
  material.roughness = 0.8;
  material.baseColor = Color3.FromHexString("#f4f4f2").toLinearSpace();
  if (!offline && typeof document !== "undefined") {
    const texture = new DynamicTexture(
      "scan-design:blind-slats",
      { width: 64, height: 64 },
      scene,
      true,
    );
    const context = texture.getContext();
    context.fillStyle = "#f6f6f4";
    context.fillRect(0, 0, 64, 64);
    context.fillStyle = "#c9c9c6";
    context.fillRect(0, 50, 64, 14);
    context.fillStyle = "#9a9a97";
    context.fillRect(0, 60, 64, 4);
    texture.update(true);
    texture.wrapU = Texture.WRAP_ADDRESSMODE;
    texture.wrapV = Texture.WRAP_ADDRESSMODE;
    texture.anisotropicFilteringLevel = 8;
    material.baseTexture = texture;
    material.baseColor = Color3.White();
  }
  material.freeze();
  state.blind = material;
  return material;
}

export type MaterialByRole = Partial<Record<SceneMaterialRole, Material>>;

const COLORS: Record<SceneMaterialRole, string> = {
  wall: "#E5DED2",
  skirting: "#e9e5dc",
  floor: "#C1B29D",
  ceiling: "#F5EFE4",
  column: "#A4A29E",
  beam: "#9E9B96",
  door: "#93775C",
  window: "#8499A3",
  glass: "#78B7CC",
  opening: "#C4B9AA",
  lawn: "#7FA65A",
  paving: "#CFC8BC",
};

// Measured against the average wall. Less blue, as light from below is cool.
const CEILING_LIFT = new Color3(0.28, 0.275, 0.26);

interface ModelState {
  finishes: Map<string, PBRMetallicRoughnessMaterial>;
  meshes: Map<string, { mesh: Mesh; descriptor: SceneMesh; signature: string }>;
  defaults: Map<SceneMaterialRole, Material>;
  blind?: Material;
}

const states = new WeakMap<Scene, ModelState>();

function metres({ x, y, z }: ScenePoint): Vector3 {
  return new Vector3(x / 1000, y / 1000, z / 1000);
}

function materialFor(
  scene: Scene,
  state: ModelState,
  role: SceneMaterialRole,
  offline: boolean,
): Material {
  const existing = state.defaults.get(role);
  if (existing) return existing;
  const material = new PBRMetallicRoughnessMaterial(
    `scan-design:${role}`,
    scene,
  );
  const studio = offline || scene.getMeshByName("studio-grid") !== null;
  // One studio theme, as in Coohom: structure blends with the white walls,
  // and doors and window frames share a single charcoal joinery finish.
  const palette: Partial<Record<SceneMaterialRole, string>> = studio
    ? {
        wall: "#f2f2f1",
        ceiling: "#f2f2f1",
        column: "#efefed",
        beam: "#ededeb",
        floor: "#d7c6af",
        door: "#6a5d4c",
        window: "#1b1c1e",
        glass: "#d3e6ee",
      }
    : {};
  material.baseColor = Color3.FromHexString(
    palette[role] ?? COLORS[role],
  ).toLinearSpace();
  material.metallic = 0;
  material.roughness = role === "window" ? 0.66 : role === "door" ? 0.62 : 0.86;
  // Studio lights a downward face less than a wall. Make up the difference so
  // the same paint looks the same. Cycles lights the room itself.
  if (role === "ceiling" && studio && !offline) {
    material.emissiveColor = material.baseColor.multiply(CEILING_LIFT);
  }
  if (role === "door" && studio && !offline) {
    const grain = woodGrain(scene);
    if (grain) {
      material.baseTexture = grain;
      material.baseColor = Color3.White();
    }
  }
  // Seen from above when enabled. Wall sides stay single-sided for picking.
  material.backFaceCulling = role !== "ceiling";
  if (role === "glass") {
    material.alpha = studio ? 0.42 : 0.38;
    material.roughness = 0.18;
    material.transparencyMode = Material.MATERIAL_ALPHABLEND;
    material.doubleSided = true;
  }
  // Structural boxes can be flush with adjacent wall caps in canonical plans.
  // A small depth bias gives those coplanar surfaces a consistent draw order.
  if (role === "column" || role === "beam")
    material.zOffset = role === "column" ? -2 : -1;
  material.freeze();
  state.defaults.set(role, material);
  return material;
}

function createMesh(scene: Scene, descriptor: SceneMesh): Mesh {
  let mesh: Mesh;
  if (descriptor.geometry === "box") {
    const size = metres(descriptor.size);
    mesh = CreateBox(
      descriptor.name,
      { width: size.x, height: size.y, depth: size.z },
      scene,
    );
    mesh.position.copyFrom(metres(descriptor.center));
    mesh.rotation.y = (descriptor.yawDeg * Math.PI) / 180;
    if (descriptor.meshId.endsWith('"blind"]')) {
      // One texture repeat per 38 mm slat along the panel height.
      const uvs = mesh.getVerticesData(VertexBuffer.UVKind);
      if (uvs) {
        const repeats = Math.max(1, Math.round(descriptor.size.y / 38));
        for (let i = 1; i < uvs.length; i += 2) uvs[i] = uvs[i]! * repeats;
        mesh.setVerticesData(VertexBuffer.UVKind, uvs);
      }
    }
    if (isColumnSurface(descriptor)) {
      // Texture scales expect metres, as on walls, measured from the floor.
      const p = mesh.getVerticesData("position")!;
      const n = mesh.getVerticesData("normal")!;
      const uvs: number[] = [];
      for (let i = 0; i < p.length; i += 3)
        uvs.push(
          ...(Math.abs(n[i + 1]!) > 0.5
            ? [p[i]!, p[i + 2]!]
            : [
                n[i + 2]! * p[i]! - n[i]! * p[i + 2]!,
                p[i + 1]! + mesh.position.y,
              ]),
        );
      mesh.setVerticesData("uv", uvs);
    }
  } else {
    mesh = new Mesh(descriptor.name, scene);
    const points = descriptor.outer
      .concat(...(descriptor.holes ?? []))
      .map(metres);
    const positions = points.flatMap(({ x, y, z }) => [x, y, z]);
    const indices = [...descriptor.triangles];
    // The contract uses outward right-handed cross products. Babylon's default
    // left-handed front faces use the opposite order.
    if (!scene.useRightHandedSystem) {
      for (let i = 0; i < indices.length; i += 3) {
        [indices[i + 1], indices[i + 2]] = [indices[i + 2]!, indices[i + 1]!];
      }
    }
    const normals: number[] = [];
    VertexData.ComputeNormals(positions, indices, normals, {
      useRightHandedSystem: scene.useRightHandedSystem,
    });
    const vertexData = new VertexData();
    vertexData.positions = positions;
    vertexData.indices = indices;
    vertexData.normals = normals;
    const firstNormal = indices[0]! * 3;
    const nx = normals[firstNormal]!;
    const ny = normals[firstNormal + 1]!;
    const nz = normals[firstNormal + 2]!;
    vertexData.uvs = points.flatMap(({ x, y, z }) =>
      Math.abs(ny) > 0.5 ? [x, z] : [nz * x - nx * z, y],
    );
    vertexData.applyToMesh(mesh);
  }
  mesh.id = descriptor.meshId;
  mesh.freezeWorldMatrix();
  return mesh;
}

function signatureOf(descriptor: SceneMesh): string {
  return JSON.stringify(
    descriptor.geometry === "surface"
      ? [descriptor.outer, descriptor.holes, descriptor.triangles]
      : [descriptor.center, descriptor.size, descriptor.yawDeg],
  );
}

export function applySceneModel(
  scene: Scene,
  model: SceneModel,
  materials: MaterialByRole = {},
  design?: DesignState,
  offline = false,
): ReadonlyMap<string, Mesh> {
  let state = states.get(scene);
  if (!state) {
    state = { finishes: new Map(), meshes: new Map(), defaults: new Map() };
    states.set(scene, state);
  }

  const current = new Map<string, Mesh>();
  const used = new Set<string>();
  const continuations = design && wallContinuations(model);
  for (const descriptor of model.meshes) {
    const previous = state.meshes.get(descriptor.meshId);
    const signature =
      previous?.descriptor === descriptor
        ? previous.signature
        : signatureOf(descriptor);
    let mesh = previous?.mesh;
    if (!mesh || previous?.signature !== signature || mesh.isDisposed()) {
      mesh?.dispose();
      mesh = createMesh(scene, descriptor);
    }
    mesh.name = descriptor.name;
    mesh.metadata = { ...descriptor.metadata } satisfies ScenePick;
    mesh.material = descriptor.meshId.endsWith('"blind"]')
      ? blindMaterial(scene, state, offline)
      : (materials[descriptor.material] ??
        materialFor(scene, state, descriptor.material, offline));
    const f = design && finishFor(descriptor, design.finishes, continuations);
    const asset =
      f &&
      design?.assets.find(
        (a) => a.assetId === f.assetId && a.revision === f.revision,
      );
    if (asset) {
      const column = isColumnSurface(descriptor);
      const key =
        asset.assetId + "/" + asset.revision + (column ? "/column" : "");
      used.add(key);
      if (!state.finishes.has(key)) {
        const material = finishMaterial(scene, asset, offline);
        // Same bias as plain columns, which can be flush with a wall.
        if (column) material.zOffset = -2;
        state.finishes.set(key, material);
      }
      mesh.material = state.finishes.get(key)!;
    }
    state.meshes.set(descriptor.meshId, { mesh, descriptor, signature });
    current.set(descriptor.meshId, mesh);
  }
  for (const [id, { mesh }] of state.meshes) {
    if (current.has(id)) continue;
    mesh.dispose();
    state.meshes.delete(id);
  }
  for (const [key, m] of state.finishes)
    if (!used.has(key)) {
      m.dispose(false, true);
      state.finishes.delete(key);
    }
  return current;
}
