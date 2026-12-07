import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const origin = new URL(process.argv[2] ?? "");
assert(
  ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname),
  "Use an isolated loopback test stack.",
);
const fixtures = [
  [
    "rectangle",
    "sample_rectangle_centerline_mm.dxf",
    "4379b022a0dd9ce3a61e68d5d832f510b381a0c67ddbbd84e04192a3c47b4484",
    "extracted",
  ],
  [
    "house",
    "sample_house_mm.dxf",
    "593dcd633a85fab38684d77cb5be550410a42c213bbbd615637a433d2c5acf7b",
    "extracted",
  ],
  [
    "office",
    "704.dxf",
    "ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759",
    "review_required",
  ],
];
const inputs = await Promise.all(
  fixtures.map(async ([fixture, fileName, expectedHash, expectedOutcome]) => {
    const bytes = await readFile(
      new URL("../datasets/cad/" + fileName, import.meta.url),
    );
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      expectedHash,
      fileName,
    );
    return { fixture, fileName, bytes, expectedOutcome };
  }),
);

const base = new URL("/api/v1/scan-design/projects", origin).href;
const elapsed = (since) => Math.round(performance.now() - since);
async function api(path, body) {
  const response = await fetch(base + path, {
    signal: AbortSignal.timeout(15_000),
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  assert(response.ok, `Unexpected API status ${response.status}`);
  return response.json();
}

async function run(input, group) {
  const { fixture, fileName, bytes, expectedOutcome } = input;
  const project = await api("", {
    name: `CAD benchmark ${fixture}`,
    propertyType: "apartment",
  });
  const started = performance.now();
  const prefix = `/${project.id}/sources`;
  const reservation = await api(prefix + "/presign", {
    fileName,
    mimeType: "application/dxf",
    sizeBytes: bytes.length,
  });
  const reserved = performance.now();
  const endpoint = new URL(reservation.uploadUrl);
  assert.equal(endpoint.origin, origin.origin);
  const upload = await fetch(endpoint, {
    method: "PUT",
    headers: reservation.headers,
    body: bytes,
    signal: AbortSignal.timeout(30_000),
  });
  assert(upload.ok, `Unexpected storage status ${upload.status}`);
  const putMs = elapsed(reserved);
  const staged = performance.now();
  const job = await api(`${prefix}/${reservation.sourceId}/complete`, {});
  const completeMs = elapsed(staged);
  const expires = performance.now() + 45_000;
  let finished;
  do {
    finished = await api(`/${project.id}/jobs/${job.jobId}`);
    if (finished.status === "done" || finished.status === "failed") break;
    await delay(50);
  } while (performance.now() < expires);
  assert.equal(finished.status, "done");
  assert.equal(finished.result.kind, "cad-process");
  assert.equal(finished.result.outcome.status, expectedOutcome);
  return {
    fixture,
    group,
    bytes: bytes.length,
    outcome: expectedOutcome,
    putMs,
    completeMs,
    queueMs: Date.parse(finished.startedAt) - Date.parse(finished.createdAt),
    jobMs: Date.parse(finished.finishedAt) - Date.parse(finished.startedAt),
    endToEndMs: elapsed(started),
  };
}

const rows = [];
for (const input of inputs) {
  const count = input.fixture === "office" ? 3 : 7;
  for (let index = 0; index < count; index++)
    rows.push(await run(input, "serial"));
}
for (let index = 0; index < 3; index++) {
  rows.push(
    ...(await Promise.all(inputs.map((input) => run(input, "concurrent")))),
  );
}
console.log(JSON.stringify(rows, null, 2));
