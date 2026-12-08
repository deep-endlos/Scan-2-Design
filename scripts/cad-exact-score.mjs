import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const image = process.argv[2];
if (!image) throw new Error("Pass the local CAD qualification image name.");
const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "cad-benchmark-results", "exact-acceptance");
const names = ["sample_rectangle_centerline_mm", "sample_house_mm"];
await mkdir(output, { recursive: true });
for (const name of names) {
  const source = join(root, "datasets/cad", name + ".dxf");
  const reference = join(root, "backend/test/cad/fixtures", name + ".json");
  const relative = JSON.parse(await readFile(reference, "utf8"));
  const bytes = await readFile(source);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  assert.equal(sha256, relative.sha256);
  const identity = `${name}-${randomUUID()}`;
  await writeFile(
    join(output, identity + ".request.json"),
    JSON.stringify({
      schemaVersion: 1,
      operation: "extract",
      context: {
        projectId: "exact-scoring",
        sourceId: "verified-cad",
        jobId: identity,
        attempt: 1,
        baseVersion: null,
        artifact: {
          sourceKind: "dxf",
          sizeBytes: bytes.length,
          sha256,
          dxfRevision: "AC1024",
        },
      },
      overrides: {},
    }),
  );
  execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "--entrypoint",
      "python",
      "--mount",
      `type=bind,source=${root},target=/repo,readonly`,
      "--mount",
      `type=bind,source=${output},target=/results`,
      "-e",
      "PYTHONPATH=/repo/cad-engine/src",
      "-e",
      "PYTHONDONTWRITEBYTECODE=1",
      image,
      "-m",
      "cad_engine",
      "extract",
      `/repo/datasets/cad/${name}.dxf`,
      "--request",
      `/results/${identity}.request.json`,
      "--output",
      `/results/${identity}.result.json`,
    ],
    { stdio: "inherit" },
  );
  const result = execFileSync(
    process.execPath,
    [
      join(root, "cad-engine/tests/fixtures/extraction/verify-canonical.mjs"),
      join(output, identity + ".result.json"),
      reference,
      source,
    ],
    { encoding: "utf8" },
  );
  await writeFile(join(output, name + ".score.json"), result);
  console.log(name + " official scorer accepted");
}
