import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { processCad } from "../../dist/worker/source/cad.js";

const bytes = await readFile(
  new URL(
    "../../../datasets/cad/sample_rectangle_centerline_mm.dxf",
    import.meta.url,
  ),
);
const artifact = {
  sourceKind: "dxf",
  sha256: createHash("sha256").update(bytes).digest("hex"),
  sizeBytes: bytes.length,
  dxfRevision: "AC1024",
};
assert.equal(
  artifact.sha256,
  "4379b022a0dd9ce3a61e68d5d832f510b381a0c67ddbbd84e04192a3c47b4484",
);
const payload = {
  kind: "cad-process",
  projectId: "fixture-project",
  sourceId: "fixture-source",
  jobId: "fixture-job",
  baseVersion: null,
  overrides: {},
};

test("CAD subprocess rejects invalid and empty success, cancels, times out and retries", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "cad-worker-faults-"));
  const python = join(scratch, "interpreter");
  try {
    const run = (interpreter, attempt, signal, timing) =>
      processCad(
        { python: interpreter, scratch },
        { payload, attempt },
        { bytes, artifact },
        signal,
        async () => {},
        undefined,
        timing,
      );
    const install = (script) =>
      writeFile(python, "#!/bin/sh\n" + script, { mode: 0o700 });
    const active = new AbortController().signal;
    await install(`printf invalid > "$9"\n`);
    await assert.rejects(run(python, 1, active), {
      code: "JOB_FAILED",
      message: "The CAD engine returned unreadable output.",
    });
    await install(`exec /usr/local/bin/node -e '
      const fs = require("node:fs");
      const { context } = JSON.parse(fs.readFileSync(process.argv[1]));
      fs.writeFileSync(process.argv[2], JSON.stringify({
        schemaVersion: 1, operation: "extract", engineVersion: "test", context,
        status: "ok", diagnostics: [],
        registration: {
          sourceId: context.sourceId, dxfSha256: context.artifact.sha256,
          space: "model", measurement: { unit: "mm", mmPerDrawingUnit: 1 },
        },
        document: {
          schemaVersion: 1, units: "mm", levels: [{
            id: "level_test", name: "Floor", index: 0, elevationMm: 0,
            ceilingHeightMm: null, nodes: [], walls: [], openings: [], rooms: [], structural: [],
          }],
        },
      }));
    ' "$7" "$9"\n`);
    await assert.rejects(run(python, 2, active), {
      code: "JOB_FAILED",
      message: "CAD extraction returned no editable walls.",
    });
    await install("exec /usr/bin/sleep 60\n");
    const cancelled = new AbortController();
    await assert.rejects(
      run(python, 3, cancelled.signal, (stage) => {
        if (stage === "subprocess_spawn") cancelled.abort();
      }),
      { code: "JOB_FAILED", message: "CAD processing was interrupted." },
    );
    await assert.rejects(run(python, 4, active), { code: "JOB_TIMEOUT" });

    const timings = [];
    const result = await run(
      "/opt/sd-cad/bin/python",
      5,
      active,
      (stage, elapsedMs) => timings.push([stage, elapsedMs]),
    );
    assert.equal(result.floorplan.document.levels[0].walls.length, 4);
    assert.deepEqual(
      timings.map(([stage]) => stage),
      ["subprocess_spawn", "extract"],
    );
    assert.ok(
      timings.every(
        ([, elapsedMs]) => Number.isInteger(elapsedMs) && elapsedMs >= 0,
      ),
    );
    assert.deepEqual(await readdir(scratch), ["interpreter"]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
