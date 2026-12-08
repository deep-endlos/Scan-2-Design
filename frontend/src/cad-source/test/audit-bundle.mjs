import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { gzipSync } from "node:zlib";

const frontend = new URL("../../../", import.meta.url);
const output = new URL("node_modules/.cache/cad-source-prod/", frontend);
const audited = new Set([
  "@lukeed/csprng",
  "@mlightcad/cad-simple-viewer",
  "@mlightcad/common",
  "@mlightcad/data-model",
  "@mlightcad/emf-converter",
  "@mlightcad/geometry-engine",
  "@mlightcad/graphic-interface",
  "@mlightcad/mtext-parser",
  "@mlightcad/mtext-renderer",
  "@mlightcad/shx-parser",
  "@mlightcad/three-renderer",
  "@velipso/polybool",
  "iconv-lite",
  "idb",
  "lodash-es",
  "loglevel",
  "opentype.js",
  "safer-buffer",
  "three",
  "tslib",
  "uid",
]);
const allowedLicenses = new Set(["MIT", "Apache-2.0", "ISC", "0BSD"]);
const read = (base, file) => readFile(new URL(file, base), "utf8");
const { packages } = JSON.parse(await read(frontend, "package-lock.json"));
const notices = await read(output, "cad-fonts/THIRD-PARTY-NOTICES.txt");

const visited = new Set();
function inspectLocked(name) {
  if (visited.has(name)) return;
  visited.add(name);
  const pkg = packages[`node_modules/${name}`];
  assert(
    audited.has(name) && pkg && allowedLicenses.has(pkg.license),
    `Unaudited CAD dependency ${name}`,
  );
  assert(
    notices.includes(`${name} ${pkg.version}`) ||
      notices.includes(`${pkg.version} (npm resolution)`),
    `Missing notice for ${name}`,
  );
  for (const dependency of Object.keys({
    ...pkg.dependencies,
    ...pkg.peerDependencies,
  }))
    inspectLocked(dependency);
}
inspectLocked("@mlightcad/cad-simple-viewer");
assert.deepEqual(
  visited,
  audited,
  "Update the notice and audit inventory when the runtime graph changes.",
);

const files = await readdir(output, { recursive: true, withFileTypes: true });
const forbiddenAsset =
  /(?:libredwg|dwg[-_.]?(?:parser|converter)|\.(?:wasm|dwg|dxf)$|worker.*\.(?:c?m?js)$)/iu;
const forbiddenJavaScript =
  /(?:@mlightcad\/libredwg-converter|GNU (?:LESSER |AFFERO )?GENERAL PUBLIC LICENSE|AGFzbQEAAA|\bdwg_read_file\b)/u;
const emittedPackages = new Set();
const report = [];
let frameFound = false;
for (const file of files) {
  if (!file.isFile()) continue;
  assert(
    !forbiddenAsset.test(file.name),
    `Forbidden production asset ${file.name}`,
  );
  if (!file.name.endsWith(".js")) continue;
  const script = await read(output, `assets/${file.name}`);
  assert(
    !forbiddenJavaScript.test(script),
    `Converter code or binary in ${file.name}`,
  );
  report.push({
    asset: file.name,
    bytes: Buffer.byteLength(script),
    gzipBytes: gzipSync(script).byteLength,
  });
  if (
    !file.name.startsWith("frame-") &&
    !file.name.startsWith("cad-simple-viewer-")
  )
    continue;
  frameFound ||= file.name.startsWith("frame-");
  const map = JSON.parse(await read(output, `assets/${file.name}.map`));
  for (const source of map.sources) {
    // The Vite output is three directories below node_modules.
    const match = /^\.\.\/\.\.\/\.\.\/((?:@[^/]+\/)?[^./][^/]*)\//u.exec(
      source,
    );
    if (!match) continue;
    assert(
      audited.has(match[1]),
      `Unexpected package ${match[1]} emitted in ${file.name}`,
    );
    emittedPackages.add(match[1]);
  }
}
assert(frameFound, "The independent CAD frame was not built.");
assert(
  emittedPackages.has("@mlightcad/cad-simple-viewer") &&
    emittedPackages.has("@mlightcad/mtext-renderer"),
);
const font = await readFile(new URL("cad-fonts/NotoSans-Regular.ttf", output));
assert.equal(
  createHash("sha256").update(font).digest("hex"),
  "b85c38ecea8a7cfb39c24e395a4007474fa5a4fc864f6ee33309eb4948d232d5",
);
assert(
  (await read(output, "cad-fonts/OFL-NotoSans.txt")).includes(
    "SIL OPEN FONT LICENSE",
  ),
);
console.log(
  JSON.stringify(
    { emittedPackages: [...emittedPackages].sort(), assets: report },
    null,
    2,
  ),
);
