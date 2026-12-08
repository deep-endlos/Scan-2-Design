import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createLibreDwgConverter } from "../../../dist/cad/dwg/index.js";
import { runSandbox } from "../../../dist/cad/dwg/sandbox.js";

const probePath = "/opt/sd-dwg/bin/probe-sandbox";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function fixtureDxf(xref = false) {
  return execFileSync("python", [
    "-c",
    [
      "import sys, ezdxf",
      "doc = ezdxf.new('R2018')",
      "doc.units = 4",
      "model = doc.modelspace()",
      "model.add_line((0, 0), (6000, 4000))",
      ...(xref
        ? [
            "doc.blocks.new('LINK', dxfattribs={'flags': 4, 'xref_path': 'https://example.invalid/link.dwg'})",
            "model.add_blockref('LINK', (0, 0))",
          ]
        : []),
      "doc.write(sys.stdout)",
    ].join("\n"),
  ]);
}

async function workspace(t, contents, revision = "AC1032") {
  const dir = await mkdtemp("/tmp/sd-dwg-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inputPath = join(dir, "input.dwg");
  await writeFile(inputPath, contents);
  return {
    dir,
    contents,
    input: {
      inputPath,
      outputPath: join(dir, "output.dxf"),
      original: {
        sha256: sha256(contents),
        sizeBytes: contents.length,
        revision,
      },
      signal: new AbortController().signal,
    },
  };
}

const probe = (options = {}) =>
  createLibreDwgConverter({
    mode: "qualification",
    sandboxPath: probePath,
    ...options,
  });

async function expectFailure(converter, work, code) {
  const result = await converter.convert(work.input);
  assert.equal(result.status, "error", JSON.stringify(result));
  assert.equal(result.code, code, JSON.stringify(result));
  assert.deepEqual(await readdir(work.dir), ["input.dwg"]);
  assert.deepEqual(
    await readFile(work.input.inputPath),
    Buffer.from(work.contents),
  );
  return result;
}

test("disabled release, missing runtime, and unsupported revisions are distinct", async (t) => {
  const work = await workspace(t, Buffer.from("AC1032P"));
  await expectFailure(
    createLibreDwgConverter(),
    work,
    "DWG_PROVIDER_UNAVAILABLE",
  );
  await expectFailure(
    probe({ sandboxPath: "/missing/sandbox" }),
    work,
    "DWG_PROVIDER_UNAVAILABLE",
  );
  await expectFailure(
    probe(),
    await workspace(t, "AC1018P", "AC1018"),
    "DWG_UNSUPPORTED_REVISION",
  );
  await expectFailure(
    probe(),
    {
      ...work,
      input: {
        ...work.input,
        original: { ...work.input.original, sha256: "0".repeat(64) },
      },
    },
    "DWG_CONVERSION_FAILED",
  );
  await expectFailure(
    probe(),
    await workspace(t, "notDWG"),
    "DWG_CONVERSION_FAILED",
  );
  await expectFailure(
    createLibreDwgConverter({ mode: "qualification" }),
    await workspace(t, "AC1032broken"),
    "DWG_CONVERSION_FAILED",
  );
});

test("exit-zero partial and binary derivatives never publish, and retries start fresh", async (t) => {
  const partial = await workspace(t, "AC1032P");
  for (const attempt of [1, 2]) {
    const result = await expectFailure(probe(), partial, "DWG_INVALID_DXF");
    assert.equal(
      result.diagnostics.stage,
      "verification",
      `attempt ${attempt}`,
    );
  }
  await expectFailure(
    probe(),
    await workspace(t, "AC1032B"),
    "DWG_INVALID_DXF",
  );
  const warning = await expectFailure(
    probe(),
    await workspace(t, "AC1032W"),
    "DWG_INVALID_DXF",
  );
  assert.equal(warning.diagnostics.converterDiagnosticLines, 1);
  assert.doesNotMatch(JSON.stringify(warning), /drawing data/);
});

test("Linux sandbox denies filesystem escapes, credentials, network, descendants and excess address space", async (t) => {
  const work = await workspace(t, "AC1032S");
  process.env.DWG_TEST_SECRET = "worker-only";
  await writeFile(join(work.dir, "original.dwg"), work.contents);
  await writeFile(join(work.dir, "derived.dxf"), "");
  const result = await runSandbox(
    probePath,
    "convert",
    work.dir,
    work.input.signal,
  );
  assert.equal(result.code, 0, JSON.stringify(result));
  assert.equal(result.stdout.trim(), "limits enforced");
  assert.deepEqual((await readdir(work.dir)).sort(), [
    "derived.dxf",
    "input.dwg",
    "original.dwg",
  ]);
});

test("file limit and diagnostic limit stop the run and clean scratch", async (t) => {
  await expectFailure(
    probe(),
    await workspace(t, "AC1032F"),
    "DWG_LIMIT_EXCEEDED",
  );
  await expectFailure(
    probe(),
    await workspace(t, "AC1032L"),
    "DWG_LIMIT_EXCEEDED",
  );
});

test("CPU exhaustion is reported separately from the wall deadline", async (t) => {
  await expectFailure(
    probe(),
    await workspace(t, "AC1032T"),
    "DWG_LIMIT_EXCEEDED",
  );
});

test("running conversion deadline, cancellation, and pre-aborted attempts clean scratch", async (t) => {
  const work = await workspace(t, "AC1032T");
  const timeout = await expectFailure(
    probe({ deadlineMs: 1000 }),
    work,
    "DWG_TIMEOUT",
  );
  assert.equal(timeout.diagnostics.stage, "conversion");
  const controller = new AbortController();
  work.input.signal = controller.signal;
  const pending = expectFailure(probe(), work, "DWG_CANCELLED");
  await delay(750);
  controller.abort();
  assert.equal((await pending).diagnostics.stage, "conversion");
  await expectFailure(probe(), work, "DWG_CANCELLED");
});

test("symlink original and output paths cannot overwrite their targets", async (t) => {
  const work = await workspace(t, "AC1032P");
  const originalAlias = join(work.dir, "linked.dwg");
  await symlink(work.input.inputPath, originalAlias);
  const fail = await probe().convert({
    ...work.input,
    inputPath: originalAlias,
  });
  assert.equal(fail.status, "error");
  assert.deepEqual(
    await readFile(work.input.inputPath),
    Buffer.from(work.contents),
  );
  const staged = await workspace(
    t,
    Buffer.concat([Buffer.from("AC1032G"), fixtureDxf()]),
  );
  await symlink(staged.input.inputPath, staged.input.outputPath);
  const occupied = await probe().convert(staged.input);
  assert.equal(occupied.status, "error", JSON.stringify(occupied));
  assert.equal(
    occupied.diagnostics.stage,
    "publication",
    JSON.stringify(occupied),
  );
  assert.deepEqual(await readFile(staged.input.inputPath), staged.contents);
  assert.deepEqual((await readdir(staged.dir)).sort(), [
    "input.dwg",
    "output.dxf",
  ]);
});

test("verified bytes publish atomically with an exact identity and one concurrent winner", async (t) => {
  const dxf = fixtureDxf();
  const work = await workspace(t, Buffer.concat([Buffer.from("AC1032G"), dxf]));
  const converter = probe();
  const results = await Promise.all([
    converter.convert(work.input),
    converter.convert(work.input),
  ]);
  const successful = results.filter((result) => result.status === "ok");
  assert.equal(successful.length, 1, JSON.stringify(results));
  assert.deepEqual(successful[0].artifact, {
    sourceKind: "dwg",
    sha256: sha256(dxf),
    sizeBytes: dxf.length,
    dxfRevision: "AC1032",
    conversion: {
      provider: "libredwg",
      providerVersion: "0.15",
      originalSha256: sha256(work.contents),
      originalRevision: "AC1032",
    },
  });
  assert.deepEqual(await readFile(work.input.outputPath), dxf);
  assert.deepEqual(await readFile(work.input.inputPath), work.contents);
  assert.deepEqual((await readdir(work.dir)).sort(), [
    "input.dwg",
    "output.dxf",
  ]);
});

test("native LibreDWG converts a generated AC1032 drawing and retries yield the same digest", async (t) => {
  const controls = await mkdtemp("/tmp/sd-dwg-control-");
  t.after(() => rm(controls, { recursive: true, force: true }));
  const reference = join(controls, "reference.dxf");
  const original = join(controls, "generated.dwg");
  await writeFile(reference, fixtureDxf());
  execFileSync(
    "/opt/sd-dwg/bin/dxf2dwg",
    ["--as", "r2018", "-o", original, reference],
    {
      stdio: "pipe",
    },
  );
  const work = await workspace(t, await readFile(original));
  const converter = createLibreDwgConverter({ mode: "qualification" });
  const first = await converter.convert(work.input);
  const second = await converter.convert({
    ...work.input,
    outputPath: join(work.dir, "retry.dxf"),
  });
  assert.equal(first.status, "ok", JSON.stringify(first));
  assert.equal(second.status, "ok", JSON.stringify(second));
  assert.deepEqual(first.artifact, second.artifact);
  assert.equal(
    first.artifact.sha256,
    sha256(await readFile(work.input.outputPath)),
  );
  assert.equal(first.artifact.conversion.originalSha256, sha256(work.contents));
  assert.deepEqual(await readFile(work.input.inputPath), work.contents);
});

test("a well-framed external block reference is rejected before parsing", async (t) => {
  const work = await workspace(
    t,
    Buffer.concat([Buffer.from("AC1032G"), fixtureDxf(true)]),
  );
  const result = await expectFailure(probe(), work, "DWG_INVALID_DXF");
  assert.equal(result.diagnostics.externalReferenceDetected, true);
});
