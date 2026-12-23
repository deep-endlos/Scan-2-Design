import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { PBRMetallicRoughnessMaterial } from "@babylonjs/core/Materials/PBR/pbrMetallicRoughnessMaterial.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { OperationConfig } from "./config";

/** Marks anything that belongs to the effect and never to the design. */
export const TRANSIENT = Object.freeze({ transient: "renovation" });

const MODES = { strokes: 0, strips: 1, rows: 2, tiles: 3, sweep: 4 };
type Mode = keyof typeof MODES;
interface Mask {
  mode: Mode;
  /** World axes; they match the UV axes in applySceneModel. */
  u: [number, number, number];
  v: [number, number, number];
  origin: [number, number];
  cell: [number, number];
  /** Bottom and height for walls, or start and length of a sweep. */
  span: [number, number];
  cols: number;
  /** Order value at which everything is covered. */
  total: number;
  /** Units already covered; the shader compares each pixel with this. */
  done: number;
}

/** Both sides use one mask with opposite tests, so every pixel is drawn exactly once. */
class RevealPlugin extends MaterialPluginBase {
  constructor(
    material: Material,
    private mask: Mask,
    private after: boolean,
  ) {
    super(material, "Renovation", 200, { RENOVATION: false }, true, true);
  }
  override getClassName() {
    return "RenovationReveal";
  }
  override isCompatible() {
    return true;
  }
  override prepareDefines(defines: Record<string, unknown>) {
    defines.RENOVATION = true;
  }
  override getUniforms() {
    return {
      ubo: ["renoU", "renoV", "renoA", "renoB"].map((name) => ({
        name,
        size: 4,
        type: "vec4",
      })),
      fragment: "uniform vec4 renoU,renoV,renoA,renoB;",
    };
  }
  override bindForSubMesh(ubo: UniformBuffer) {
    const { u, v, origin, cell, span, mode, cols, done } = this.mask;
    ubo.updateFloat4("renoU", ...u, origin[0]);
    ubo.updateFloat4("renoV", ...v, origin[1]);
    ubo.updateFloat4("renoA", ...cell, ...span);
    ubo.updateFloat4("renoB", MODES[mode], cols, done, this.after ? 1 : 0);
  }
  override getCustomCode(shader: string) {
    return shader === "fragment"
      ? {
          CUSTOM_FRAGMENT_DEFINITIONS: `
float renoOrder(vec3 w){
  vec2 p=vec2(dot(w,renoU.xyz),dot(w,renoV.xyz));
  vec2 o=vec2(renoU.w,renoV.w);
  if(renoB.x<1.5){
    float h=clamp((p.y-renoA.z)/renoA.w,0.,1.);
    float wave=renoB.x<.5?.012*sin(p.y*11.)+.006*sin(p.y*37.):0.;
    float k=floor((p.x-o.x+wave)/renoA.x+.5);
    float n=k>=0.?2.*k:-2.*k-1.;
    return n+(renoB.x<.5&&mod(n,2.)<.5?h:1.-h);
  }
  vec2 c=floor(p/renoA.xy),c0=floor(o/renoA.xy);
  if(renoB.x<2.5) return abs(c.y-c0.y)+(abs(c.x-c0.x)+1.)/renoB.y;
  if(renoB.x<3.5) return length((c+.5)*renoA.xy-o)
    +renoA.x*fract(sin(dot(c,vec2(12.9898,78.233)))*43758.5453);
  return p.x-renoA.z+.02*sin(p.y*9.);
}`,
          CUSTOM_FRAGMENT_MAIN_BEGIN: `
if((renoOrder(vPositionW)<renoB.z)!=(renoB.w>.5)) discard;`,
        }
      : null;
  }
}

/** A private copy, so shared finishes are never touched. Textures reuse the loaded image. */
function copy(source: Material, scene: Scene) {
  if (!(source instanceof PBRMetallicRoughnessMaterial)) return;
  const m = new PBRMetallicRoughnessMaterial(
    "renovation:" + source.name,
    scene,
  );
  m.baseColor = source.baseColor.clone();
  m.metallic = source.metallic;
  m.roughness = source.roughness;
  m.allowShaderHotSwapping = false;
  m.backFaceCulling = source.backFaceCulling;
  m.zOffset = source.zOffset;
  for (const key of [
    "baseTexture",
    "normalTexture",
    "metallicRoughnessTexture",
  ] as const) {
    const texture = source[key];
    const next = texture?.clone();
    if (!texture || !next) continue;
    next.gammaSpace = texture.gammaSpace;
    m[key] = next;
  }
  return m;
}

/** Checks textures and shader without disturbing how the mesh is drawn now. */
function compiled(material: PBRMetallicRoughnessMaterial, mesh: Mesh) {
  return material.isReadyForSubMesh(
    mesh,
    new SubMesh(0, 0, 0, 0, 0, mesh, undefined, false, false),
  );
}

export type Before = Map<
  Mesh,
  { was: Material; copy: PBRMetallicRoughnessMaterial }
>;
/** Remembers how the surface looked, before the new finish replaces it. */
export function remember(meshes: Mesh[], scene: Scene): Before {
  const before: Before = new Map();
  for (const mesh of meshes) {
    const old = mesh.material && copy(mesh.material, scene);
    if (old) before.set(mesh, { was: mesh.material!, copy: old });
  }
  return before;
}
export function forget(before: Before) {
  for (const { copy } of before.values()) copy.dispose(false, true);
  before.clear();
}

/**
 * Shows old and new finish on the same faces, split by a moving mask. The old
 * finish is drawn by a temporary mesh that shares the wall or floor geometry.
 */
export function makeReveal(
  scene: Scene,
  before: Before,
  config: OperationConfig,
  origin: { x: number; y: number; z: number },
  facing: readonly [number, number],
  cell: [number, number],
) {
  const parts = [...before].flatMap(([mesh, b]) => {
    if (mesh.isDisposed() || !mesh.material || mesh.material === b.was)
      return [];
    const next = copy(mesh.material, scene),
      old = copy(b.copy, scene);
    return next && old
      ? [{ mesh, final: mesh.material, next, old, plain: b.copy }]
      : [];
  });
  if (!parts.length) return;

  const wall = config.surface === "wall";
  // The surface may have several faces. Strokes run across the one being worked.
  let n = [-facing[0], 0, -facing[1]];
  let best = 0.4;
  for (const { mesh } of parts) {
    const world = mesh.computeWorldMatrix(true);
    const normals = mesh.getVerticesData("normal")!;
    for (let i = 0; i < normals.length; i += 3) {
      const at = Vector3.TransformNormal(
        Vector3.FromArray(normals, i),
        world,
      );
      const match = -at.x * facing[0] - at.z * facing[1];
      if (match > best + 1e-6) [n, best] = [[at.x, 0, at.z], match];
    }
  }
  const mode = config.reveal;
  const mask: Mask = {
    mode,
    u: wall
      ? [n[2]!, 0, -n[0]!]
      : mode === "sweep"
        ? [facing[0], 0, facing[1]]
        : [1, 0, 0],
    v: wall
      ? [0, 1, 0]
      : mode === "sweep"
        ? [-facing[1], 0, facing[0]]
        : [0, 0, 1],
    origin: [0, 0],
    cell: mode === "strokes" ? [0.32, 1] : mode === "strips" ? [0.53, 1] : cell,
    span: [0, 1],
    cols: 1,
    total: 1,
    done: 0,
  };
  const project = (x: number, y: number, z: number): [number, number] => [
    x * mask.u[0] + y * mask.u[1] + z * mask.u[2],
    x * mask.v[0] + y * mask.v[1] + z * mask.v[2],
  ];
  const points = parts.flatMap(({ mesh }) => {
    const p = mesh.getVerticesData("position")!;
    const world = mesh.computeWorldMatrix(true);
    return Array.from({ length: p.length / 3 }, (_, i) => {
      const at = Vector3.TransformCoordinates(
        Vector3.FromArray(p, i * 3),
        world,
      );
      return project(at.x, at.y, at.z);
    });
  });
  const us = points.map((p) => p[0]),
    vs = points.map((p) => p[1]);
  const u0 = Math.min(...us),
    u1 = Math.max(...us),
    v0 = Math.min(...vs),
    v1 = Math.max(...vs);
  const at = project(origin.x, origin.y, origin.z);
  mask.origin = [
    Math.max(u0, Math.min(u1, at[0])),
    // Wall tiles start at the bottom row.
    wall ? v0 + 1e-4 : Math.max(v0, Math.min(v1, at[1])),
  ];
  const farU = Math.max(u1 - mask.origin[0], mask.origin[0] - u0),
    farV = Math.max(v1 - mask.origin[1], mask.origin[1] - v0);
  if (mode === "strokes" || mode === "strips") {
    mask.span = [v0, Math.max(0.01, v1 - v0)];
    mask.total = 2 * Math.ceil(farU / mask.cell[0] + 0.55) + 1;
  } else if (mode === "rows") {
    mask.cols = Math.ceil(farU / mask.cell[0]) + 2;
    mask.total = Math.ceil(farV / mask.cell[1]) + 2;
  } else if (mode === "tiles")
    mask.total = Math.hypot(farU, farV) + 2.5 * Math.max(...mask.cell);
  else {
    mask.span = [u0, 1];
    mask.total = u1 - u0 + 0.05;
  }

  const ghosts = parts.map(({ mesh, next, old, plain }, i) => {
    new RevealPlugin(next, mask, true);
    new RevealPlugin(old, mask, false);
    const ghost = mesh.clone("renovation:ghost", null, true)!;
    ghost.id = "renovation:ghost:" + i;
    ghost.metadata = TRANSIENT;
    ghost.isPickable = false;
    ghost.doNotSerialize = true;
    // The plain copy uses an already compiled shader, so the surface never blinks.
    ghost.material = plain;
    ghost.freezeWorldMatrix();
    mesh.material = next;
    return ghost;
  });
  return {
    ready() {
      if (
        !parts.every(
          ({ mesh, final, next, old }, i) =>
            // The shared finish too, or the surface blinks when it takes over.
            (!(final instanceof PBRMetallicRoughnessMaterial) ||
              compiled(final, mesh)) &&
            compiled(next, mesh) &&
            compiled(old, ghosts[i]!),
        )
      )
        return false;
      ghosts.forEach((ghost, i) => (ghost.material = parts[i]!.old));
      return true;
    },
    /** @param amount 0 shows the old finish, 1 the new one. */
    set(amount: number) {
      mask.done = amount * mask.total;
      ghosts.forEach((ghost, i) => {
        const { mesh } = parts[i]!;
        ghost.visibility = mesh.visibility;
        ghost.setEnabled(mesh.isEnabled());
      });
    },
    /** Puts the normal shared finish back and removes everything temporary. */
    dispose() {
      ghosts.forEach((ghost) => ghost.dispose());
      for (const { mesh, final, next, old } of parts) {
        if (!mesh.isDisposed() && mesh.material === next) mesh.material = final;
        next.dispose(false, true);
        old.dispose(false, true);
      }
      parts.length = ghosts.length = 0;
    },
  };
}
export type Reveal = NonNullable<ReturnType<typeof makeReveal>>;
