# CAD V3 Agent 15 implementation report

The normalized evidence foundation is ready for independent architectural review on `feat/cad-v3-normalization`, based on `6d16b32a5d5c76ddc32984a54fa1c948be562e64`. It ranks scale candidates, classifies architectural evidence and preserves immutable byte identity and entity provenance for downstream wall and opening work. Rectangle and house extraction regressions and the existing 704 inch measurement passed. Apartment still requires unit confirmation and topology work.

## Implementation and rationale

The V2 unit resolver relied on explicit metadata, dimension text or formatting. Apartment had no usable explicit scale and returned an empty candidate list. The V2 classifier omitted Spanish wall names and admitted unmatched arcs as inferred door candidates. Its legacy topology path had no record of most unclassified geometry. Reconstructing wall centerlines from those results would require re-reading source geometry and resolving evidence independently in each downstream module.

The new interface runs over the same verified reader output and pairs each decision with the original record. It records named and geometric hypotheses, accounts for repeated measurements as one family, and makes conflicting or unresolved evidence visible. Normalization computes an invertible local millimetre transform once a unit is selected. Exact duplicate primitives link to the representative and retain all contributing handles. Very short strokes, fragmented boundaries and open gaps remain available to downstream algorithms.

Geometry-only automatic selection requires two strong independent families with unique consensus, plausible extents, and corroboration through size diversity or repeated layout. This deliberately leaves Apartment unresolved on one observed wall-thickness group. The decision and confidence rules, exact import paths, field units and ordering are defined in the [normalized evidence interface](CAD_V3_NORMALIZED_EVIDENCE.md).

## Fixture evidence

All four artifact hashes matched the frozen [fixture manifest](CAD_V3_BASELINE.md). Counts below describe expanded evidence primitives. Room, opening and wall counts from the compatibility extractor describe different objects.

| Fixture | V2 scale / admitted inputs | V3 scale / accepted | Excluded | Rejected | Unresolved |
|---|---|---|---:|---:|---:|
| Rectangle | mm, 4 wall strokes | mm, 4 wall strokes | 0 | 0 | 0 |
| House | mm, 65 architectural strokes and footprints | mm, 65 architectural strokes and footprints | 5 | 0 | 0 |
| 704 | in, 188 inputs, including 85 door candidates | in, 111 inputs, including 8 door candidates | 552 | 2 | 212 |
| Apartment | No selected unit and no ranked candidates. With provisional metre coordinates, 289 door and 2 window candidates without role overrides. | No selected unit, m ranked first. 330 architectural inputs retained in WCS. | 1,031 | 4 | 525 |

For 704, the measured 369 drawing units still convert to 9,372.6 mm. The V3 stream keeps 47 wall, 35 window, 20 column and one general structural input. The lower door count reflects the stricter admission of arcs. Independently reviewed 704 truth is needed before attributing the difference to precision or recall.

### Apartment units and layers

The current evidence ranks `m` at 9, `ft` at −7, and `mm`, `cm` and `in` at −8. Three distinct matched swing/leaf sizes and one wall-thickness group each support metres. Extents support metres and feet. No usable absolute dimension observation or recognized repeated closed-layout pattern settled the scale. The unit reason is `geometry_needs_corroboration`, with low confidence and no metric transform. The V1 inspect response supplies metre and foot hints and retains `AMBIGUOUS_UNITS`.

| Effective layer | V2 admission, without role overrides | V3 normalized evidence |
|---|---|---|
| MURO1 | 0 wall strokes | 254 retained wall strokes, 4 rejected degenerates |
| PUERTAS | 16 inferred door arcs | 40 door strokes and arcs retained, including corroborated swing/leaf evidence |
| WINDOW | 2 window strokes | 2 window inputs retained |
| STAIR | 0 inputs | 34 staircase inputs retained |
| LVTRY | 240 inferred door arcs | 888 expanded plumbing records excluded |
| FURNITURE | 0 inputs | 137 furniture records excluded |
| PUB_DIM | 0 inputs | 6 dimensional-context records kept as metadata and excluded from architectural admissions |
| HZ | 33 inferred door arcs | 57 expanded records unresolved |
| 3, CC1, LT1, LT2, XX | 0 inputs | 468 expanded records unresolved |

The 330 retained inputs comprise 254 wall, 40 door, 34 stair and 2 window primitives. Across those inputs, 30 decisions had corroborated local geometry and 300 had compatible names and shapes. The figures are hypothesis counts without independent architectural truth. Expanded counts differ from the 1,341 authored root entities because INSERTs contribute child records.

The compatibility extractor's explicit full bounds, metre and wall/door/window role experiment still returns `INCOMPLETE_TOPOLOGY` and `AMBIGUOUS_OPENING`, with 146 incomplete-topology findings and 20 ambiguous openings. The archived live job and isolated experiment used different options and reported different secondary reasons. The isolated test made no state change to the live project.

### Stage observations

One isolated in-process sample from the full fixture run. Values are milliseconds rounded to integers, with zero representing less than half a millisecond. Unit inference includes the geometric evidence search, whose charged spatial candidates are exposed on the classification row. Each run ranks five unit alternatives. Timings exclude Docker startup and queue latency.

| Fixture | Read ms | Unit ms | Classification ms | Normalization ms | Spatial candidates |
|---|---:|---:|---:|---:|---:|
| Rectangle | 18 | 0 | 0 | 0 | 12 |
| House | 37 | 4 | 1 | 2 | 243 |
| 704 | 3,205 | 9 | 5 | 20 | 871 |
| Apartment | 484 | 51 | 11 | 159 | 7,320 |

Baseline unit evaluation rounded to 0 ms for each fixture and had no stage candidate counts. Baseline classification measured 0, 2, 11 and 50 ms respectively in the same fixture order. Each baseline count was taken from the V2 operations directly, with explicit metric coordinates used for the Apartment classification comparison. The new timings are single-run diagnostics. Formal cold/warm p50, p95 and peak-RSS acceptance remain downstream.

## Verification and commands

The existing `sd-cad-local-worker` image ID was `sha256:c545a0c6ac84397d55b61c6265b32baceacb3a648232416352331aeeb9e12583`. The four datasets and the current checkout were mounted read-only. The final run passed **59 tests in 38.471 s**, including 12 new synthetic cases, the four-drawing fixture test, existing controlled extraction goldens, all three real extraction cases, CLI cancellation and artifact fencing, and real CLI replies parsed against the current TypeScript CAD V1 schema.

The image supplies the Python and Node executables. The command compiles the CAD contract and its imports using the existing local TypeScript dependencies. The broader shared build attempt with those reused dependencies reported type errors in `shared/fixtures/mock/index.ts` involving `HttpResponse` and `Response`. CAD contract compilation and the wire test completed using the narrower compilation target.

```powershell
$cadTest = @'
set -eu
mkdir /tmp/agent15
cp -R /checkout/cad-engine /checkout/shared /tmp/agent15/
ln -s /checkout/backend /checkout/datasets /tmp/agent15/
ln -s /deps /tmp/agent15/shared/node_modules
cd /tmp/agent15
cat > shared/tsconfig.agent15.json <<'JSON'
{"extends":"./tsconfig.build.json","include":["src/contracts/cad-engine.ts"]}
JSON
node /deps/typescript/bin/tsc -p shared/tsconfig.agent15.json
XDG_CACHE_HOME=/tmp PYTHONPATH=/tmp/agent15/cad-engine/src CAD_REQUIRE_DATASETS=1 CAD_EXTRACTION_REAL=1 CAD_VALIDATE_WIRE=1 CAD_REPORT_NORMALIZATION=1 /opt/sd-cad/bin/python -m unittest discover -s cad-engine/tests -v
'@
docker run --rm --network none --user 1000:1000 `
  -v 'C:\Users\marke\Workspace\S2D\sd-v3-normalization:/checkout:ro' `
  -v 'C:\Users\marke\Workspace\S2D\scan-to-design\shared\node_modules:/deps:ro' `
  --entrypoint /bin/sh sd-cad-local-worker -lc $cadTest
```

The focused normalization command below passed all 13 cases with the private fixture group enabled.

```powershell
docker run --rm --network none --user 1000:1000 `
  -v 'C:\Users\marke\Workspace\S2D\sd-v3-normalization:/workspace:ro' `
  -w /workspace --entrypoint /bin/sh sd-cad-local-worker -lc `
  'XDG_CACHE_HOME=/tmp PYTHONPATH=/workspace/cad-engine/src CAD_REQUIRE_DATASETS=1 CAD_REPORT_NORMALIZATION=1 /opt/sd-cad/bin/python -m unittest discover -s /workspace/cad-engine/tests -p test_v3_units_classification.py -v'
```

## Files and ownership

- `cad-engine/src/cad_engine/ingest/units.py` adds ranked scale decisions, typed samples and V1 compatibility projection.
- `cad-engine/src/cad_engine/ingest/architecture.py` adds shared multilingual names and bounded geometric observations.
- `cad-engine/src/cad_engine/ingest/normalization.py` adds the Python normalized evidence entry points and stage diagnostics.
- `cad-engine/src/cad_engine/ingest/reader.py` and `metadata.py` extend internal ingestion provenance with verified artifact identity, INSERT matrices, authored arcs and rejection reasons.
- `cad-engine/src/cad_engine/extraction/classification.py` adds the V3 role decision interface beside the V2 classifier.
- `cad-engine/tests/test_v3_units_classification.py` and `cad-engine/tests/fixtures/normalization/evidence-{input,output}.json` cover units, roles, shape conflicts, repeatability, provenance, region boundaries, failures and four local fixtures.
- `docs/reports/cad-v3/CAD_V3_AGENT15_REPORT.md` and `CAD_V3_NORMALIZED_EVIDENCE.md` record the implementation and downstream interface.

The reader and metadata changes are ingestion helpers within the assigned ownership. The shared extraction entrypoint, wall and opening algorithms, canonical and worker wire schemas, deployment and job infrastructure were outside this patch.

## Outstanding review

- Agent 16 uses the retained fragmented strokes and their references to reconstruct walls and junctions. Thickness evidence examines aligned, simple two-point strokes. Fragmented or curved faces and the Apartment mirrored wings need downstream reconstruction and independent truth.
- Agent 17 evaluates door/window association, resolves unknown opening layers and confirms whether geometry under beams preserves valid wall apertures. Structural elevation validation requires source elevation evidence.
- Agent 18 owns region selection, room topology and the approved entrypoint and trace integration. The V3 classification stream is executable for downstream consumers; the current worker extraction entrypoint still calls the V2 classifier. Publication requires the agreed trace projection and validation.
- Agent 19 independently reviews 704 and Apartment truth, stage performance, persisted lineage and the browser and 3D release gates.

The implementation commit is identified by `git log -1 --format=%H -- docs/reports/cad-v3/CAD_V3_AGENT15_REPORT.md`. The starting worktree contained only the user-supplied untracked `cad-v3-docs/` directory. It stays outside the implementation commit, as do the ignored local CAD datasets.
