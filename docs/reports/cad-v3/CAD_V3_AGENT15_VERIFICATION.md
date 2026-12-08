# CAD V3 Agent 15 final verification

Both archived revisions of the full shared TypeScript project built successfully when the existing dependencies were mounted under a standard `node_modules` path. The reported mock-fixture errors reproduce on both revisions when the same directory is mounted at `/deps`. The CAD evidence verification also passed, including the explicit-metre Apartment experiment. The wall-to-opening handoff and its executable examples are ready for coordinator approval. [Interface proposal](CAD_V3_WALL_OPENING_INTERFACE.md)

## TypeScript build comparison

The foundation revision was `6d16b32a5d5c76ddc32984a54fa1c948be562e64`. The Agent 15 implementation was `5a604b113211b921591208a537544d9d41890337`. Each revision has the same Git tree object for `shared`, `acc8f2db82c714fa6b7334433edf4bb6c601c2a5`. The archives therefore contain byte-identical shared source, lockfiles and compiler configuration. Both archives ran in the same network-disabled worker image with one read-only dependency tree and the same full build invocation within each environment.

| Runtime or dependency | Verified version |
|---|---|
| Node.js | 24.22.3 |
| TypeScript | 6.0.3 |
| MSW | 3.0.8 |
| `@mswjs/interceptors` | 0.45.14 |
| `@types/node` | 26.6.11 |
| `undici-types` | 8.9.0 |
| Zod | 4.6.7 |
| `earcut` | 3.2.4 |
| `clipper2-ts` | 3.0.0 |

The mounted package versions matched the shared lockfile for every dependency listed above. The full build used `tsconfig.build.json` and its base config, including NodeNext resolution and `skipLibCheck: true`.

| Dependency real path | Foundation | Implementation |
|---|---|---|
| `/deps` | Exit 2, TS2740 plus two TS2345 errors | Exit 2, identical diagnostics |
| `/opt/agent15/node_modules` | Exit 0 | Exit 0 |

The first environment produced these exact build diagnostics at both commits.

```text
fixtures/mock/index.ts(100,3): error TS2740: Type 'HttpResponse<DefaultBodyType>' is missing the following properties from type 'Response': headers, ok, redirected, status, and 12 more.
fixtures/mock/index.ts(320,18): error TS2345: Argument of type '({ params, request }: MockRequest) => Promise<HttpResponse<DefaultBodyType>>' is not assignable to parameter of type '(input: MockRequest) => Response | Promise<Response>'.
  Type 'Promise<HttpResponse<DefaultBodyType>>' is not assignable to type 'Response | Promise<Response>'.
    Type 'Promise<HttpResponse<DefaultBodyType>>' is not assignable to type 'Promise<Response>'.
      Type 'HttpResponse<DefaultBodyType>' is missing the following properties from type 'Response': headers, ok, redirected, status, and 12 more.
fixtures/mock/index.ts(327,18): error TS2345: Argument of type '({ params }: MockRequest) => HttpResponse<DefaultBodyType>' is not assignable to parameter of type '(input: MockRequest) => Response | Promise<Response>'.
  Type 'HttpResponse<DefaultBodyType>' is not assignable to type 'Response | Promise<Response>'.
```

The trace follows the `shared/node_modules` symlink to the real path of MSW's declaration. Under `/deps`, it searches ancestor `node_modules` directories and reports `Module name '@mswjs/interceptors' was not resolved.` The declaration audit with `--skipLibCheck false` confirms `request-handler.d.ts(1,31): error TS2307: Cannot find module '@mswjs/interceptors' or its corresponding type declarations.` That import supplies `FetchResponse`, the class extended by `HttpResponse`. Under `/opt/agent15/node_modules`, the trace resolves the import to `@mswjs/interceptors/lib/node/index.d.ts@0.45.14`, and the full build passes. The failure originated in the previous verification container's dependency layout. Both revisions and the dependency pins were kept intact.

## Evidence invariants

| Invariant | Review result and evidence |
|---|---|
| Complete disposition accounting | Every emitted V1 ingestion row appears once in the V3 partition. Stage counters match independently counted rows on all four fixtures. The partition counts expanded records after reader policy, so they differ from authored-entity counts. |
| Duplicate provenance | A reversed 0.25 mm stroke consolidates while preserving both handles. A second case uses coincident INSERT instances of one leaf and verifies the common authored handle, both distinct INSERT paths and the representative link. |
| Deterministic identity and ordering | Same-byte re-reads preserve entity IDs. Reversing the ingestion list preserves ordered normalized rows and unit decisions. Representative selection uses stable ID order. |
| Metric coordinates and unresolved scale | Synthetic equivalent geometry in all five units preserves mm dimensions. The inverse recovers WCS points. An ambiguous-scale drawing preserves its authored WCS arc and emits empty metric paths, anchors and arc centers. |
| Explicit scale and role decisions | An explicit scale wins over contradictory dimension evidence. Case-insensitive role assignment and ignore rules preserve user choice. Typed annotation and dimension records retain their source semantics. |
| Short, fragmented and unknown geometry | The synthetic short stroke remains available to downstream consumers. Apartment retains 254 separate, open two-point wall paths and preserves all 525 unknown-role records. Standalone arbitrary arcs and parallel strokes stay unresolved. |
| Nonuniform nested INSERTs and authored arcs | A 90° child rotation inside a translated, anisotropically scaled parent gives the expected WCS endpoints and a reversible metric transform. The raw OCS center, extrusion, radius and angles survive. The transformed ellipse preserves its WCS path and carries no circular metric center. |
| Region boundary | A crossing stroke retains its complete path with `region_boundary` review. An outside stroke is excluded, and the degenerate stroke retains its rejection code. |
| Spatial limit and controlled failure | A one-candidate synthetic budget produces explicit review and suppresses geometry-only unit selection. The artifact mismatch test observes a bounded read failure and the existing controlled engine error. |

The verification changes are limited to `cad-engine/tests/test_v3_units_classification.py` and the two reports. Tests were strengthened where the first pass lacked nonuniform nested provenance, instance-level duplicate lineage, input-permutation coverage, metric-field assertions, or exact fixture counts.

## Four-fixture result

The tests verified the four local DXFs against their recorded SHA-256 values. [Fixture manifest](CAD_V3_BASELINE.md)

| Fixture | Default scale | Accepted | Excluded | Unresolved | Rejected | Total |
|---|---|---:|---:|---:|---:|---:|
| `sample_rectangle_centerline_mm.dxf` | mm, declared | 4 | 0 | 0 | 0 | 4 |
| `sample_house_mm.dxf` | mm, declared | 65 | 5 | 0 | 0 | 70 |
| `704.dxf` | in, explicit dimension | 111 | 552 | 212 | 2 | 877 |
| `Apartment-413201.dxf` | Review, metres ranked first | 330 | 1,031 | 525 | 4 | 1,890 |

### Apartment explicit-metre experiment

The only override was `{"unit":"m"}`, so the region decision remained unresolved. The unit result was `confirmed/user_override` for this development request. Apartment's default result still requires unit review, and the experiment supplies no independent evidence of its source scale.

| Observation | Result |
|---|---|
| WCS origin, in drawing units | `(2930.159749807426, 1891.234245252561)` |
| Forward transform | `metric_mm = (wcs - origin_wcs) * 1000` |
| Inverse transform | `wcs = origin_wcs + metric_mm / 1000` |
| All model-path bounds in local mm | `(0, 0)` to `(27,840, 14,040)`, rounded to mm |
| Accepted-path bounds in local mm | `(0, 0)` to `(27,840, 14,040)`, rounded to mm |
| Disposition | 330 accepted, 1,031 excluded, 525 unresolved, 4 rejected, 1,890 total |
| Unresolved record reasons | 525 `no_role_evidence` |
| Stage review reasons | `AMBIGUOUS_REGION`, `AMBIGUOUS_ROLE` |

The override supplies metric coordinates and removes the unit review reason. The disposition partition and spatial candidate count of 7,320 match the default run. These values describe normalized primitives and leave architectural accuracy and topology to downstream review.

## Reproduction commands

Run from the Agent 15 worktree in PowerShell. The archive command reads only the requested committed `shared` trees. Docker uses the existing `sd-cad-local-worker` image, ID `sha256:c545a0c6ac84397d55b61c6265b32baceacb3a648232416352331aeeb9e12583`, with read-only inputs and networking disabled.

```powershell
$archives = Join-Path (Get-Location) 'datasets/cad/.agent15-verification'
New-Item -ItemType Directory -Force -Path $archives | Out-Null
$archive = Join-Path $archives 'foundation.tar'
git archive --format=tar "--output=$archive" 6d16b32a5d5c76ddc32984a54fa1c948be562e64 shared
$archive = Join-Path $archives 'implementation.tar'
git archive --format=tar "--output=$archive" 5a604b113211b921591208a537544d9d41890337 shared

$buildCheck = @'
set -eu
node --version
node "$AGENT15_DEPS/typescript/bin/tsc" --version
for snapshot in foundation implementation
do
  mkdir -p "/tmp/$snapshot"
  tar -xf "/archives/$snapshot.tar" -C "/tmp/$snapshot"
  cd "/tmp/$snapshot/shared"
  ln -s "$AGENT15_DEPS" node_modules
  node -e 'const fs = require("node:fs"); const lock = require("./package-lock.json"); const names = ["typescript","msw","@mswjs/interceptors","@types/node","undici-types","zod","earcut","clipper2-ts"]; for (const n of names) console.log(n, JSON.parse(fs.readFileSync("node_modules/"+n+"/package.json")).version, "lock", lock.packages["node_modules/"+n]?.version)'
  node "$AGENT15_DEPS/typescript/bin/tsc" -p tsconfig.build.json --pretty false > "/tmp/$snapshot.log" 2>&1 && rc=0 || rc=$?
  printf '%s compiler exit %s\n' "$snapshot" "$rc"
  cat "/tmp/$snapshot.log"
done
diff -u /tmp/foundation.log /tmp/implementation.log
cd /tmp/foundation/shared
node "$AGENT15_DEPS/typescript/bin/tsc" -p tsconfig.build.json --pretty false --traceResolution > /tmp/resolution.log 2>&1 || true
awk '/Resolving module .@mswjs\/interceptors. from .*msw\/lib\/_chunks\/request-handler.d.ts/{show=1} show{print} show && /^======== Module name/{exit}' /tmp/resolution.log
node "$AGENT15_DEPS/typescript/bin/tsc" -p tsconfig.build.json --pretty false --skipLibCheck false > /tmp/libs.log 2>&1 || true
grep -E 'FetchResponse|@mswjs/interceptors|@msw/url|msw/lib/_chunks' /tmp/libs.log | head -30
'@
$dependencySource = 'C:\Users\marke\Workspace\S2D\scan-to-design\shared\node_modules'
foreach ($dependencyPath in '/deps', '/opt/agent15/node_modules') {
  docker run --rm --network none --user 1000:1000 `
    -v "${archives}:/archives:ro" -v "${dependencySource}:${dependencyPath}:ro" `
    -e "AGENT15_DEPS=$dependencyPath" --entrypoint /bin/sh sd-cad-local-worker -lc $buildCheck
}
```

The final working-copy run built all of shared, passed the proposal's executable assertions and passed **61 CAD tests in 39.320 s**. It validated real CLI replies against the built TypeScript CAD V1 schema and included the existing extraction regressions, all four fixture checks and the metre experiment.

```powershell
$cadTest = @'
set -eu
mkdir /tmp/agent15
cp -R /checkout/cad-engine /checkout/shared /tmp/agent15/
ln -s /checkout/backend /checkout/datasets /tmp/agent15/
ln -s /opt/agent15/node_modules /tmp/agent15/shared/node_modules
cd /tmp/agent15
node /opt/agent15/node_modules/typescript/bin/tsc -p shared/tsconfig.build.json --pretty false
export XDG_CACHE_HOME=/tmp PYTHONPATH=/tmp/agent15/cad-engine/src
/opt/sd-cad/bin/python -c 'from pathlib import Path; marker = chr(96) * 3; path = Path("/checkout/docs/reports/cad-v3/CAD_V3_WALL_OPENING_INTERFACE.md"); source = path.read_text(encoding="utf-8").split(marker + "python\n", 1)[1].split("\n" + marker, 1)[0]; exec(compile(source, str(path), "exec"))'
CAD_REQUIRE_DATASETS=1 CAD_EXTRACTION_REAL=1 CAD_VALIDATE_WIRE=1 CAD_REPORT_NORMALIZATION=1 /opt/sd-cad/bin/python -m unittest discover -s cad-engine/tests -v
'@
docker run --rm --network none --user 1000:1000 `
  -v 'C:\Users\marke\Workspace\S2D\sd-v3-normalization:/checkout:ro' `
  -v 'C:\Users\marke\Workspace\S2D\scan-to-design\shared\node_modules:/opt/agent15/node_modules:ro' `
  --entrypoint /bin/sh sd-cad-local-worker -lc $cadTest
```

## Review boundary and Git state

The executable wall/opening proposal is embedded in its report for review. Coordinator decisions remain on gap host materialization, adoption of the proposed stage contracts and projection of user-confirmed structural elevations. Independent truth is still required for the Apartment and 704 architectural accuracy gates. Both runtime reads and tests were isolated from the deployment.

The final branch is `feat/cad-v3-normalization`. The verification commit is identified by `git log -1 --format=%H -- docs/reports/cad-v3/CAD_V3_AGENT15_VERIFICATION.md`. The original `cad-v3-docs/` directory is untracked, and the local DXFs are ignored by Git.
