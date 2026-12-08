import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import {
  createLibreDwgConverter,
  LIBREDWG_RELEASE_REVISIONS,
} from "./dist/cad/dwg/index.js";
import { checkCadRuntime, processCad } from "./dist/worker/source/cad.js";

const { SD_CAD_QUAL_REPO: repo, SD_CAD_QUAL_SCRATCH: scratch } = process.env;
const publishedControls = process.env.SD_CAD_QUAL_RESULT_DIR;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const runtime = { python: join(scratch, "python/bin/python"), scratch };
const converter = createLibreDwgConverter({ mode: "qualification" });
const payload = {
  kind: "cad-process",
  projectId: "qual-project",
  sourceId: "qual-source",
  jobId: "qual-job",
  baseVersion: null,
};
const signal = new AbortController().signal;
const fixtures = [
  [
    "sample_rectangle_centerline_mm",
    "4379b022a0dd9ce3a61e68d5d832f510b381a0c67ddbbd84e04192a3c47b4484",
  ],
  [
    "sample_house_mm",
    "593dcd633a85fab38684d77cb5be550410a42c213bbbd615637a433d2c5acf7b",
  ],
];

function comparable(document) {
  const copy = structuredClone(document);
  const level = copy.levels[0];
  for (const wall of level.walls) delete wall.source.ref;
  for (const element of level.structural) delete element.reason;
  level.openings.sort((left, right) => left.id.localeCompare(right.id));
  return copy;
}

test("worker qualification consumes and retains one exact verified derivative", async () => {
  assert.deepEqual(LIBREDWG_RELEASE_REVISIONS, []);
  await checkCadRuntime(runtime);
  for (const [name, sha256] of fixtures) {
    const reference = join(repo, "datasets/cad", name + ".dxf");
    const bytes = await readFile(reference);
    assert.equal(digest(bytes), sha256);
    const native = await processCad(
      runtime,
      { payload, attempt: 1 },
      {
        bytes,
        artifact: {
          sourceKind: "dxf",
          sha256,
          sizeBytes: bytes.length,
          dxfRevision: "AC1024",
        },
      },
      signal,
      async () => {},
    );
    assert(native.floorplan, "Native control did not produce geometry");
    for (const [exportVersion, revision] of [
      ["r2007", "AC1021"],
      ["r2018", "AC1032"],
    ]) {
      const sourceDwg = join(scratch, `${name}-${revision}.dwg`);
      execFileSync(
        "/opt/sd-dwg/bin/dxf2dwg",
        ["--as", exportVersion, "-o", sourceDwg, reference],
        { stdio: "pipe" },
      );
      const dwg = await readFile(sourceDwg);
      const original = { sha256: digest(dwg), revision, sizeBytes: dwg.length };
      const identities = [];
      let verified;
      for (const attempt of [1, 2]) {
        const converted = await processCad(
          runtime,
          { payload, attempt },
          {
            bytes: dwg,
            qualification: { converter, original },
          },
          signal,
          async () => {},
          async (artifact, path) => {
            const retained = join(
              scratch,
              `${name}-${revision}-${attempt}.dxf`,
            );
            await copyFile(path, retained);
            const published = await readFile(retained);
            assert.equal(digest(published), artifact.sha256);
            assert.equal(published.length, artifact.sizeBytes);
            assert.equal(artifact.conversion.originalSha256, original.sha256);
            assert.equal(artifact.conversion.originalRevision, revision);
            identities.push(artifact.sha256);
            verified = artifact;
          },
        );
        assert(converted.floorplan, "Derived control did not produce geometry");
        assert.equal(converted.registration.dxfSha256, identities.at(-1));
        assert(
          isDeepStrictEqual(
            comparable(converted.floorplan.document),
            comparable(native.floorplan.document),
          ),
          `Architecture differed for ${name} ${revision}`,
        );
      }
      assert.equal(
        identities[0],
        identities[1],
        "Derivative identity changed on retry",
      );
      assert.equal(digest(await readFile(sourceDwg)), original.sha256);
      if (publishedControls) {
        const stem = `${name}-${revision}`;
        await copyFile(
          join(scratch, `${stem}-2.dxf`),
          join(publishedControls, stem + ".dxf"),
        );
        await writeFile(
          join(publishedControls, stem + ".json"),
          JSON.stringify(verified) + "\n",
        );
      }
    }
  }
});

test("legacy and dense generated controls stop before derivative retention", async () => {
  const controls = [
    ["sample_rectangle_centerline_mm", "r14", "AC1014"],
    ["sample_rectangle_centerline_mm", "r2000", "AC1015"],
    ["704", "r2018", "AC1032"],
  ];
  for (const [name, exportVersion, revision] of controls) {
    const reference = join(repo, "datasets/cad", name + ".dxf");
    const sourceDwg = join(scratch, `rejection-${revision}.dwg`);
    try {
      execFileSync(
        "/opt/sd-dwg/bin/dxf2dwg",
        ["--as", exportVersion, "-o", sourceDwg, reference],
        { stdio: "pipe" },
      );
    } catch {
      throw new Error(`Could not generate the ${revision} rejection control.`);
    }
    const bytes = await readFile(sourceDwg);
    const original = {
      sha256: digest(bytes),
      sizeBytes: bytes.length,
      revision,
    };
    let retained = false;
    await assert.rejects(
      processCad(
        runtime,
        { payload, attempt: 1 },
        {
          bytes,
          qualification: { converter, original },
        },
        signal,
        async () => {},
        async () => {
          retained = true;
        },
      ),
      {
        message:
          name === "704"
            ? /^DWG_(?:CONVERSION_FAILED|INVALID_DXF|LIMIT_EXCEEDED)$/
            : /^DWG_(?:CONVERSION_FAILED|INVALID_DXF)$/,
      },
      `${revision} ${name} must fail closed`,
    );
    assert.equal(retained, false);
  }
});

test("cancels a running Python extraction and removes its attempt directory", async () => {
  const bytes = await readFile(join(repo, "datasets/cad/704.dxf"));
  const sha256 = digest(bytes);
  assert.equal(
    sha256,
    "ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759",
  );
  const controller = new AbortController();
  const attempt = { payload: { ...payload, overrides: {} }, attempt: 1 };
  let cancellationStarted;
  const pending = processCad(
    runtime,
    attempt,
    {
      bytes,
      artifact: {
        sourceKind: "dxf",
        sha256,
        sizeBytes: bytes.length,
        dxfRevision: "AC1014",
      },
    },
    controller.signal,
    async () => {
      setTimeout(() => {
        cancellationStarted = performance.now();
        controller.abort();
      }, 50);
    },
  );
  await assert.rejects(pending, {
    code: "JOB_FAILED",
    message: "CAD processing was interrupted.",
  });
  const cancellationMs = Math.round(performance.now() - cancellationStarted);
  assert(cancellationMs < 3_000);
  assert.deepEqual(
    (await readdir(scratch)).filter((entry) => entry.startsWith("sd-cad-")),
    [],
  );
  console.log(JSON.stringify({ cancellationMs }));
});
