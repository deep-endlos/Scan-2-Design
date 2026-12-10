import assert from "node:assert/strict";
import { test } from "node:test";
import { comparePublications } from "./cad-v3-compare-publications.mjs";

const publication = (engine, config, wallX = 0) => ({
  engineVersion: engine,
  status: "ok",
  draft: { level: { walls: [{ id: "wall_a", x: wallX }] } },
  trace: { configSha256: config, elements: [{ id: "wall_a" }] },
});

test("version metadata alone does not count as a content change", () => {
  const result = comparePublications(
    publication("0.1.0-v3.2", "a".repeat(64)),
    publication("0.1.0-v3.3", "b".repeat(64)),
  );
  assert.equal(result.contentIdentical, true);
  assert.deepEqual(result.metadataChanged, [
    "$.engineVersion",
    "$.trace.configSha256",
  ]);
});

test("geometry changes are reported even when metadata also changes", () => {
  const result = comparePublications(
    publication("0.1.0-v3.2", "a".repeat(64)),
    publication("0.1.0-v3.3", "b".repeat(64), 5),
  );
  assert.equal(result.contentIdentical, false);
});

test("a missing metadata field is reported as changed", () => {
  const { engineVersion: _omitted, ...before } = publication("x", "c");
  const result = comparePublications(before, publication("0.1.0-v3.3", "c"));
  assert.equal(result.contentIdentical, true);
  assert.deepEqual(result.metadataChanged, ["$.engineVersion"]);
});
