import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const frontend = new URL("../frontend/", import.meta.url);
const output = fileURLToPath(new URL("dist/", frontend));
const { packages } = JSON.parse(
  await readFile(new URL("package-lock.json", frontend), "utf8"),
);
const converterName =
  /libredwg|acadsharp|dwg[-_.]?(?:parser|converter|worker)/i;
const converterCode =
  /@mlightcad\/libredwg-converter|\bdwg_read_file\b|AGFzbQEAAA|GNU (?:LESSER |AFFERO )?GENERAL PUBLIC LICENSE/;
assert(
  !Object.keys(packages).some((name) => converterName.test(name)),
  "DWG converter dependency in the frontend lockfile",
);

const frame = await readFile(join(output, "src/cad-source/frame.html"), "utf8");
const frameEntry = frame.match(/src="\/assets\/(cadFrame-[^"]+\.js)"/)?.[1];
assert(frameEntry, "Missing real CAD frame entry");
const files = await readdir(output, { recursive: true, withFileTypes: true });
let javascript = 0;
for (const file of files) {
  if (!file.isFile()) continue;
  assert(
    !converterName.test(file.name) && !/\.(?:wasm|dwg|dxf)$/i.test(file.name),
    `Forbidden product asset ${file.name}`,
  );
  if (!/\.(?:m|c)?js$/i.test(file.name)) continue;
  assert(
    !/worker.*\.(?:m|c)?js$/i.test(file.name),
    `Unexpected worker asset ${file.name}`,
  );
  const content = await readFile(join(file.parentPath, file.name), "utf8");
  assert(
    !converterCode.test(content),
    `Converter payload in product asset ${file.name}`,
  );
  javascript++;
}
const compiled = await readFile(join(output, "assets", frameEntry));
await Promise.all(
  ["THIRD-PARTY-NOTICES.txt", "OFL-NotoSans.txt", "fonts.json"].map((file) =>
    readFile(join(output, "cad-fonts", file)),
  ),
);
console.log(
  JSON.stringify({
    javascript,
    frame: frameEntry,
    bytes: compiled.length,
    gzipBytes: gzipSync(compiled).length,
  }),
);
