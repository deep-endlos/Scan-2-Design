import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFloorplanDocument } from "../../../../shared/dist/src/contracts/index.js";
import { validateFloorplan } from "../../../../shared/dist/src/geometry/index.js";
import { buildSceneModel } from "../../../../shared/dist/src/scene/index.js";

const directory = process.argv[2];
assert.ok(directory, "Pass the local qualification preview directory.");
const files = readdirSync(directory).filter(
  (file) => file.endsWith(".json") && !file.endsWith(".audit.json"),
);
assert.ok(files.length > 0, "The preview directory has no documents.");
for (const file of files.sort()) {
  const parsed = parseFloorplanDocument(
    JSON.parse(readFileSync(join(directory, file), "utf8")),
  );
  assert.ok(parsed.success, `Invalid canonical document in ${file}`);
  const [level] = parsed.data.levels;
  assert.equal(level.ceilingHeightMm, null);
  level.ceilingHeightMm = 2700;
  const { passed, issues } = validateFloorplan(parsed.data, {
    stage: "review",
    requireRoomAgreement: true,
  });
  const meshes = passed ? buildSceneModel(parsed.data).meshes : [];
  if (file === "rectangle.json" || file === "house.json") assert.ok(passed);
  console.log(
    JSON.stringify({
      fixture: file.slice(0, -5),
      passed,
      openLoopCount: issues.filter(({ code }) => code === "OPEN_ROOM_LOOP")
        .length,
      blockers: [
        ...new Set(
          issues
            .filter((issue) => issue.severity === "error")
            .map((issue) => issue.code),
        ),
      ],
      warnings: [
        ...new Set(
          issues
            .filter((issue) => issue.severity === "warning")
            .map((issue) => issue.code),
        ),
      ],
      meshes: meshes.length,
    }),
  );
}
