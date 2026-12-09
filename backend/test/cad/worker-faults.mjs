import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkCadRuntime, processCad } from "../../dist/worker/source/cad.js";
import { cadV3ConfigSha256 } from "../../dist/worker/source/cad-v3-config.js";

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

test("CAD V3 validates the actual producer and rejects a legacy or forged response", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "cad-v3-worker-"));
  const real = "/opt/sd-cad/bin/python";
  const stub = join(scratch, "interpreter");
  const runtime = { python: real, scratch, v3: true };
  const signal = new AbortController().signal;
  const request = {
    ...payload,
    engine: "v3",
    overrides: {
      unit: "mm",
      regionWcs: { min: { x: -600.25, y: -750 }, max: { x: 10000, y: 10000 } },
      layerRoles: { Å不: "ignore", "A-WALL": "wall" },
    },
  };
  const run = (selected, job = request, data = bytes) =>
    processCad(
      selected,
      { payload: job, attempt: 1 },
      { bytes: data, artifact },
      signal,
      async () => {},
    );
  try {
    await checkCadRuntime(runtime);
    const { publication } = await run(runtime);
    assert.equal(publication.status, "ok");
    assert.equal(publication.draft.level.walls.length, 4);
    assert.equal(
      publication.trace.configSha256,
      cadV3ConfigSha256(request.overrides),
    );
    assert.deepEqual(publication.trace.overrides, request.overrides);
    assert.equal(publication.trace.selected.unitEvidence, "user");
    assert.equal(publication.trace.selected.regionDecision, "user");
    assert.ok(
      publication.trace.elements.every(
        (row) => row.kind === "room" || row.sourceRefs.length > 0,
      ),
    );

    const review = await run(runtime, {
      ...request,
      overrides: { ...request.overrides, wallMode: "double_line" },
    });
    assert.equal(review.publication.status, "review_required");
    assert.ok(review.publication.reasons.includes("AMBIGUOUS_WALL_MODE"));
    assert.equal(
      review.publication.reviewEvidence.selected.wallModeDecision,
      "user",
    );

    const fixture = join(scratch, "publication.json");
    const inject = (result) => writeFile(fixture, JSON.stringify(result));
    const install = (script) =>
      writeFile(stub, "#!/bin/sh\n" + script, { mode: 0o700 });
    await install(`cp '${fixture}' "$9"\n`);
    await inject({
      ...publication,
      trace: { ...publication.trace, configSha256: "f".repeat(64) },
    });
    await assert.rejects(run({ ...runtime, python: stub }), {
      code: "CAD_V3_LINEAGE_MISMATCH",
    });
    const envelope = { ...publication };
    delete envelope.draft;
    delete envelope.trace;
    await inject({
      ...envelope,
      document: {
        schemaVersion: 1,
        units: "mm",
        levels: [publication.draft.level],
      },
    });
    await assert.rejects(run({ ...runtime, python: stub }), {
      code: "CAD_V3_INVALID_PUBLICATION",
    });
    await install('truncate -s 8388609 "$9"\n');
    await assert.rejects(run({ ...runtime, python: stub }), {
      code: "CAD_V3_INVALID_PUBLICATION",
    });
    await install("exit 1\n");
    await assert.rejects(run({ ...runtime, python: stub }), {
      code: "JOB_FAILED",
    });
    const changed = Buffer.from(bytes);
    changed[0] ^= 1;
    await assert.rejects(run(runtime, request, changed), {
      code: "UPLOAD_FAILED",
    });
    assert.deepEqual((await readdir(scratch)).sort(), [
      "interpreter",
      "publication.json",
    ]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
