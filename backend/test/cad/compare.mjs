import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

const paths = process.argv.slice(2);
if (paths.length !== 2)
  throw new Error("Usage: compare.mjs baseline.json candidate.json");
const [before, after] = await Promise.all(
  paths.map(async (path) =>
    JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/u, "")),
  ),
);
if (
  before.schemaVersion !== 1 ||
  before.schemaVersion !== after.schemaVersion ||
  before.source.sha256 !== after.source.sha256 ||
  before.referenceSha256 !== after.referenceSha256 ||
  !isDeepStrictEqual(before.request, after.request)
)
  throw new Error(
    "Compare reports with the same schema, input/reference digests and normalization options.",
  );

function differences(a, b, prefix = "") {
  if (isDeepStrictEqual(a, b)) return [];
  if (
    a &&
    b &&
    typeof a === "object" &&
    typeof b === "object" &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
      differences(a[key], b[key], prefix ? `${prefix}.${key}` : key),
    );
  }
  return [{ path: prefix, before: a ?? null, after: b ?? null }];
}
const omit = (value, keys) =>
  Object.fromEntries(
    Object.entries(value).filter(([key]) => !keys.includes(key)),
  );
function summary(report) {
  const source = omit(report.source, [
    "layers",
    "layerPreview",
    "shapes",
    "layoutBlocks",
  ]);
  const architecture = omit(report.architecture, [
    "level",
    "wallsByRef",
    "wallRuns",
    "wallCandidates",
    "openingTrace",
    "hints",
    "warnings",
  ]);
  if (architecture.validation) {
    architecture.validation = Object.fromEntries(
      architecture.validation.map(({ stage, passed, severity, codes }) => [
        stage,
        { passed, severity, codes },
      ]),
    );
  }
  return { source, architecture, score: report.score };
}
process.stdout.write(
  JSON.stringify(
    {
      changes: differences(summary(before), summary(after)),
      timings: { before: before.timings, after: after.timings },
    },
    null,
    2,
  ) + "\n",
);
