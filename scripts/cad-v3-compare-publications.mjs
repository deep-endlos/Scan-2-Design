#!/usr/bin/env node
// Compare two directories of CAD V3 publication snapshots (one JSON file per
// fixture) and separate producer version metadata from architectural content.
//
// Version metadata is the producer identity: `engineVersion` and
// `configSha256` wherever they occur. Everything else (draft geometry, IDs,
// vertical evidence, trace, source refs, review evidence, registration and
// diagnostics) is compared byte for byte after removing those fields.
//
// Prints fixture names, verdicts and changed metadata paths only; never
// drawing content.
//
// Usage: node scripts/cad-v3-compare-publications.mjs <before-dir> <after-dir>
//          [--require-identical fixture,fixture,...]
// Exit 1 if a required fixture's content changed or is missing.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

export const VERSION_METADATA_FIELDS = new Set(["engineVersion", "configSha256"]);

/** Split a publication into content and a path → value map of version metadata. */
export function splitVersionMetadata(value, path = "$", metadata = new Map()) {
  if (Array.isArray(value))
    return {
      content: value.map(
        (item, index) =>
          splitVersionMetadata(item, `${path}[${index}]`, metadata).content,
      ),
      metadata,
    };
  if (value && typeof value === "object") {
    const content = {};
    for (const [key, item] of Object.entries(value)) {
      if (VERSION_METADATA_FIELDS.has(key) && typeof item === "string")
        metadata.set(`${path}.${key}`, item);
      else content[key] = splitVersionMetadata(item, `${path}.${key}`, metadata).content;
    }
    return { content, metadata };
  }
  return { content: value, metadata };
}

export function comparePublications(before, after) {
  const a = splitVersionMetadata(before);
  const b = splitVersionMetadata(after);
  const paths = new Set([...a.metadata.keys(), ...b.metadata.keys()]);
  const metadataChanged = [...paths].filter(
    (path) => a.metadata.get(path) !== b.metadata.get(path),
  );
  return {
    contentIdentical: isDeepStrictEqual(a.content, b.content),
    metadataChanged: metadataChanged.sort(),
  };
}

function main([beforeDir, afterDir, ...rest]) {
  if (!beforeDir || !afterDir) {
    console.error("usage: cad-v3-compare-publications.mjs <before> <after> [--require-identical a,b]");
    return 2;
  }
  const flag = rest.indexOf("--require-identical");
  const required = new Set(flag >= 0 ? (rest[flag + 1] ?? "").split(",").filter(Boolean) : []);
  const fixtures = readdirSync(beforeDir).filter((name) => name.endsWith(".json")).sort();
  let failed = false;
  for (const file of fixtures) {
    const fixture = file.slice(0, -5);
    const afterFile = join(afterDir, file);
    if (!existsSync(afterFile)) {
      console.log(`${fixture}\tMISSING`);
      failed ||= required.has(fixture);
      continue;
    }
    const read = (path) => JSON.parse(readFileSync(path, "utf8"));
    const result = comparePublications(read(join(beforeDir, file)), read(afterFile));
    const content = result.contentIdentical ? "content IDENTICAL" : "content CHANGED";
    const metadata = result.metadataChanged.length
      ? `version metadata changed: ${result.metadataChanged.join(", ")}`
      : "version metadata unchanged";
    console.log(`${fixture}\t${content}\t${metadata}`);
    if (required.has(fixture) && !result.contentIdentical) failed = true;
  }
  for (const fixture of required)
    if (!fixtures.includes(`${fixture}.json`)) {
      console.log(`${fixture}\tNOT IN BEFORE`);
      failed = true;
    }
  return failed ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]?.replaceAll("\\", "/")}` ||
    process.argv[1]?.endsWith("cad-v3-compare-publications.mjs"))
  process.exitCode = main(process.argv.slice(2));
