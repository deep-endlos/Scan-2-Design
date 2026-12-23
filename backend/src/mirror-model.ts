/**
 * A plain framed mirror as a glTF binary, so the catalogue has a wall item
 * without a source file. Metres, Y up, glass facing +Z.
 */
export function mirrorModel(
  widthMm: number,
  heightMm: number,
  depthMm: number,
) {
  const w = widthMm / 2000,
    h = heightMm / 2000,
    d = depthMm / 2000,
    bar = 0.02;
  type Mesh = { position: number[]; normal: number[]; index: number[] };
  const quad = (
    { position, normal, index }: Mesh,
    n: number[],
    points: number[][],
  ) => {
    const at = position.length / 3;
    for (const p of points) {
      position.push(...p);
      normal.push(...n);
    }
    index.push(at, at + 1, at + 2, at, at + 2, at + 3);
  };
  const box = (mesh: Mesh, x0: number, x1: number, y0: number, y1: number) => {
    const z0 = -d,
      z1 = d;
    quad(
      mesh,
      [0, 0, 1],
      [
        [x0, y0, z1],
        [x1, y0, z1],
        [x1, y1, z1],
        [x0, y1, z1],
      ],
    );
    quad(
      mesh,
      [0, 0, -1],
      [
        [x1, y0, z0],
        [x0, y0, z0],
        [x0, y1, z0],
        [x1, y1, z0],
      ],
    );
    quad(
      mesh,
      [1, 0, 0],
      [
        [x1, y0, z1],
        [x1, y0, z0],
        [x1, y1, z0],
        [x1, y1, z1],
      ],
    );
    quad(
      mesh,
      [-1, 0, 0],
      [
        [x0, y0, z0],
        [x0, y0, z1],
        [x0, y1, z1],
        [x0, y1, z0],
      ],
    );
    quad(
      mesh,
      [0, 1, 0],
      [
        [x0, y1, z1],
        [x1, y1, z1],
        [x1, y1, z0],
        [x0, y1, z0],
      ],
    );
    quad(
      mesh,
      [0, -1, 0],
      [
        [x0, y0, z0],
        [x1, y0, z0],
        [x1, y0, z1],
        [x0, y0, z1],
      ],
    );
  };
  const empty = (): Mesh => ({ position: [], normal: [], index: [] });
  const frame = empty(),
    glass = empty();
  box(frame, -w, w, h - bar, h);
  box(frame, -w, w, -h, -h + bar);
  box(frame, -w, -w + bar, -h + bar, h - bar);
  box(frame, w - bar, w, -h + bar, h - bar);
  const x = w - bar,
    y = h - bar,
    z = d * 0.6;
  quad(
    glass,
    [0, 0, 1],
    [
      [-x, -y, z],
      [x, -y, z],
      [x, y, z],
      [-x, y, z],
    ],
  );

  const chunks: Buffer[] = [];
  const bufferViews: object[] = [],
    accessors: object[] = [];
  let offset = 0;
  const add = (data: Float32Array | Uint16Array, accessor: object) => {
    const bytes = Buffer.from(data.buffer);
    const padded = Buffer.concat([bytes, Buffer.alloc(-bytes.length & 3)]);
    bufferViews.push({
      buffer: 0,
      byteOffset: offset,
      byteLength: bytes.length,
    });
    accessors.push({ bufferView: bufferViews.length - 1, ...accessor });
    chunks.push(padded);
    offset += padded.length;
    return accessors.length - 1;
  };
  const primitives = [frame, glass].map(
    ({ position, normal, index }, material) => {
      const axis = (i: number) => position.filter((_, k) => k % 3 === i);
      const count = position.length / 3;
      return {
        material,
        attributes: {
          POSITION: add(new Float32Array(position), {
            componentType: 5126,
            type: "VEC3",
            count,
            min: [0, 1, 2].map((i) => Math.fround(Math.min(...axis(i)))),
            max: [0, 1, 2].map((i) => Math.fround(Math.max(...axis(i)))),
          }),
          NORMAL: add(new Float32Array(normal), {
            componentType: 5126,
            type: "VEC3",
            count,
          }),
        },
        indices: add(new Uint16Array(index), {
          componentType: 5123,
          type: "SCALAR",
          count: index.length,
        }),
      };
    },
  );
  const material = (
    name: string,
    colour: number[],
    metal: number,
    rough: number,
  ) => ({
    name,
    pbrMetallicRoughness: {
      baseColorFactor: [...colour, 1],
      metallicFactor: metal,
      roughnessFactor: rough,
    },
  });
  const json = Buffer.from(
    JSON.stringify({
      asset: { version: "2.0", generator: "Scan To Design" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, name: "Mirror" }],
      meshes: [{ primitives }],
      materials: [
        material("Frame", [0.045, 0.045, 0.05], 0, 0.45),
        material("Glass", [0.9, 0.92, 0.93], 1, 0.02),
      ],
      buffers: [{ byteLength: offset }],
      bufferViews,
      accessors,
    }),
  );
  const text = Buffer.concat([json, Buffer.alloc(-json.length & 3, 0x20)]);
  const header = (...values: number[]) => {
    const out = Buffer.alloc(values.length * 4);
    values.forEach((v, i) => out.writeUInt32LE(v, i * 4));
    return out;
  };
  return Buffer.concat([
    header(0x46546c67, 2, 28 + text.length + offset, text.length, 0x4e4f534a),
    text,
    header(offset, 0x004e4942),
    ...chunks,
  ]);
}
