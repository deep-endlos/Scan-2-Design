// Shrinks the supplied renovation GLBs for the browser and turns the smoother STL into a GLB.
// Geometry, skeleton and animation bytes are copied unchanged; only tool textures are resized.
// node scripts/prepare-renovation-assets.mjs <source folder> <smoother.stl>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const { createCanvas, loadImage } = createRequire(
  new URL("../backend/package.json", import.meta.url),
)("@napi-rs/canvas");
const [folder, stl] = process.argv.slice(2);
const out = new URL("../frontend/public/renovation/", import.meta.url);
const SIZE = 512;
const tools = {
  "paint-roller": "paint_roller_lowpoly.glb",
  "tiling-trowel":
    "Meshy_AI_Notched_Trowel_10k_20261222_texture_remesh_tri.glb",
  "rubber-mallet": "Meshy_AI_Rubber_Mallet_10k_20261222_texture_remesh_tri.glb",
  "paint-bucket": "Meshy_AI_Paint_Bucket_10k_20261222_texture_remesh_tri.glb",
};

function glb(json, views) {
  let offset = 0;
  json.bufferViews = json.bufferViews.map((v, i) => {
    const next = {
      ...v,
      buffer: 0,
      byteOffset: offset,
      byteLength: views[i].length,
    };
    offset += Math.ceil(views[i].length / 4) * 4;
    return next;
  });
  json.buffers = [{ byteLength: offset }];
  const bin = Buffer.alloc(offset);
  json.bufferViews.forEach((v, i) => views[i].copy(bin, v.byteOffset));
  const raw = Buffer.from(JSON.stringify(json));
  const text = Buffer.concat([
    raw,
    Buffer.alloc((4 - (raw.length % 4)) % 4, 32),
  ]);
  const head = Buffer.alloc(20);
  head.write("glTF");
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(28 + text.length + bin.length, 8);
  head.writeUInt32LE(text.length, 12);
  head.write("JSON", 16);
  const chunk = Buffer.alloc(8);
  chunk.writeUInt32LE(bin.length, 0);
  chunk.write("BIN\0", 4);
  return Buffer.concat([head, text, chunk, bin]);
}

async function shrink(bytes) {
  const length = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + length));
  const views = json.bufferViews.map((v) => {
    const start = 28 + length + (v.byteOffset ?? 0);
    return bytes.subarray(start, start + v.byteLength);
  });
  for (const image of json.images ?? []) {
    const canvas = createCanvas(SIZE, SIZE);
    canvas
      .getContext("2d")
      .drawImage(await loadImage(views[image.bufferView]), 0, 0, SIZE, SIZE);
    views[image.bufferView] = canvas.toBuffer("image/jpeg", 85);
    image.mimeType = "image/jpeg";
  }
  return glb(json, views);
}

function fromStl(bytes) {
  const positions = [],
    indices = [],
    seen = new Map();
  for (let i = 0; i < bytes.readUInt32LE(80); i++)
    for (let k = 0; k < 3; k++) {
      const at = 96 + i * 50 + k * 12;
      const p = [0, 4, 8].map((d) => bytes.readFloatLE(at + d));
      const key = p.join();
      if (!seen.has(key)) {
        seen.set(key, positions.length / 3);
        positions.push(...p);
      }
      indices.push(seen.get(key));
    }
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const at = indices.slice(i, i + 3);
    const [a, b, c] = at.map((v) => positions.slice(v * 3, v * 3 + 3));
    const u = b.map((x, j) => x - a[j]),
      w = c.map((x, j) => x - a[j]);
    const n = [
      u[1] * w[2] - u[2] * w[1],
      u[2] * w[0] - u[0] * w[2],
      u[0] * w[1] - u[1] * w[0],
    ];
    for (const v of at) for (let j = 0; j < 3; j++) normals[v * 3 + j] += n[j];
  }
  for (let i = 0; i < normals.length; i += 3) {
    const l = Math.hypot(...normals.subarray(i, i + 3)) || 1;
    for (let j = 0; j < 3; j++) normals[i + j] /= l;
  }
  const count = positions.length / 3;
  const axis = (j) => positions.filter((_, i) => i % 3 === j);
  const range = (pick) =>
    [0, 1, 2].map((j) => axis(j).reduce((a, b) => pick(a, b)));
  return glb(
    {
      asset: { version: "2.0", generator: "prepare-renovation-assets" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, name: "wallpaper-smoother" }],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 },
          ],
        },
      ],
      // The STL has no colours, so use the orange of the other tools.
      materials: [
        {
          pbrMetallicRoughness: {
            baseColorFactor: [0.85, 0.2, 0.04, 1],
            metallicFactor: 0,
            roughnessFactor: 0.6,
          },
        },
      ],
      bufferViews: [{}, {}, {}],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count,
          type: "VEC3",
          min: range(Math.min),
          max: range(Math.max),
        },
        { bufferView: 1, componentType: 5126, count, type: "VEC3" },
        {
          bufferView: 2,
          componentType: 5125,
          count: indices.length,
          type: "SCALAR",
        },
      ],
    },
    [new Float32Array(positions), normals, new Uint32Array(indices)].map((a) =>
      Buffer.from(a.buffer),
    ),
  );
}

mkdirSync(out, { recursive: true });
const save = (name, bytes) => {
  writeFileSync(new URL(name + ".glb", out), bytes);
  console.log(name, Math.round(bytes.length / 1024) + " KiB");
};
save("worker", readFileSync(folder + "/nestlike_worker_idle.glb"));
for (const [name, file] of Object.entries(tools))
  save(name, await shrink(readFileSync(folder + "/" + file)));
save("wallpaper-smoother", fromStl(readFileSync(stl)));
