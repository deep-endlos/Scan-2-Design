import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createLibreDwgConverter } from "../../../dist/cad/dwg/index.js";
import { verifyUpload } from "../../../dist/storage/upload.js";
import { createSourceProcessor } from "../../../dist/worker/source/processor.js";
import { ScanRepository } from "../../../dist/repositories/scan-repository.js";

// Run inside the Linux test build. Only generated drawings enter the converter.
execFileSync("python", [
  "-c",
  [
    "import ezdxf",
    "doc=ezdxf.new('R2018')",
    "doc.units=4",
    "for d in (0,150):",
    "    doc.modelspace().add_lwpolyline([(d,d),(6000-d,d),(6000-d,4000-d),(d,4000-d)],close=True,dxfattribs={'layer':'WALL'})",
    "doc.saveas('/tmp/reference.dxf')",
    "doc.saveas('/tmp/binary.dxf',fmt='bin')",
  ].join("\n"),
]);
for (const revision of ["r2007", "r2018", "binary"]) {
  const kind = revision === "binary" ? "dxf" : "dwg";
  const path = "/tmp/" + revision + "." + kind;
  if (kind === "dwg")
    execFileSync(
      "/opt/sd-dwg/bin/dxf2dwg",
      ["--as", revision, "-o", path, "/tmp/reference.dxf"],
      { stdio: "pipe" },
    );
  const original = await readFile(path);
  const rows = new Map();
  const db = {
    transaction: async (_, work) => work(db),
    put: async (table, id, _, record) =>
      rows.set(table + id, structuredClone(record)),
    get: async (table, { _id }) =>
      structuredClone(rows.get(table + _id) ?? null),
  };
  const repository = new ScanRepository(db, { publish: async () => {} });
  const { id: projectId } = await repository.createProject({
    name: "DWG",
    propertyType: "office",
  });
  const scope = { projectId, sourceId: "source" };
  const source = {
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    uploadKey: "test/staging/source",
    summary: {
      kind,
      projectId,
      id: "source",
      sizeBytes: original.length,
      mimeType: "application/octet-stream",
    },
  };
  const objects = new Map();
  const storage = {
    readStagedObject: async () => original,
    writeVerifiedObject: async (key, data) => objects.set(key, data),
    readObject: async (key) => new Blob([objects.get(key)]).stream(),
    writeDerivedObject: async ({ key, bytes }) => {
      assert.ok(key.endsWith(".dxf"));
      assert.equal(objects.has(key), false);
      objects.set(key, bytes);
    },
  };
  await repository.reserveSource(source);
  const verified = await verifyUpload(
    storage,
    source,
    "test",
    original.length,
    true,
    true,
  );
  const { payload } = await repository.completeSource(scope, verified, "v3");
  assert.equal(payload.kind, "cad-process");
  const run = createSourceProcessor({
    storage,
    repository,
    cad: {
      v3: true,
      python: "/opt/sd-cad/bin/python",
      scratch: "/tmp",
      converter: createLibreDwgConverter({ mode: "qualification" }),
    },
  });
  const initial = await run(payload);
  assert.equal(initial.status, "published", JSON.stringify(initial.error));
  const saved = (await repository.getSource(scope)).verified;
  assert.equal(saved.cadArtifact.sourceKind, kind);
  assert.equal(saved.cadArtifact.conversion.originalSha256, verified.sha256);
  assert.ok(
    saved.derivativeKey.endsWith(
      "/derived/" + payload.jobId + "/1/" + saved.cadArtifact.sha256 + ".dxf",
    ),
  );
  assert.ok(objects.has(saved.derivativeKey));
  const repeat = await repository.queueSourceJob(scope, {
    kind: "cad-process",
    engine: "v3",
    overrides: {},
  });
  const rerun = await run(repeat.payload);
  assert.equal(rerun.status, "published", JSON.stringify(rerun.error));
  console.log(
    revision,
    initial.job.result.outcome.status,
    rerun.job.result.outcome.status,
  );
  assert.equal(objects.size, 2);
  assert.deepEqual(objects.get(saved.storageKey), original);
}
