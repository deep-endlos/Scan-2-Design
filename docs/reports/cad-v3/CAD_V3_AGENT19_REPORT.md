# CAD V3 Agent 19 publication contracts and persistence

Branch `feat/cad-v3-publication`, base `5dff67a913b0b5b1175026ba30a232a215eb1ace`. Obtain the exact delivery commit with `git log -1 --format=%H -- docs/reports/cad-v3/CAD_V3_AGENT19_REPORT.md`.

The publication boundary stores a versioned editable draft and its original extraction evidence together. An open wall graph and localized unresolved apertures can reach layout review. Openings and structure keep their 2D geometry with explicit unknown vertical evidence. The existing V1 geometry validation and scene path remains guarded by the exact current version and its unresolved dependencies.

## Interfaces

| Area | Delivered |
|---|---|
| Engine wire | `cadPublicationEngineResponseSchema` accepts V1 plus V3 success and review. V3 binds an absolute WCS millimetre draft, registration, engine version, effective configuration hash, source hash and trace. Explicit choices retain their override basis. |
| Worker port | `publishJob(attempt, { kind: "cad-process", publication })` checks the full verified artifact and claim. Successful extraction records an immutable floorplan version. A completed semantic review records bounded evidence on the job. |
| Draft | `cadEditableDraftSchema` checks finite metric geometry, size, canonical IDs and level-local references. `cadVerticalEvidenceSchema` distinguishes unknown, measured and user-confirmed height. `cadDraftDependencies` identifies the features preventing validation for 3D. |
| Editing and trace | `saveCadDraft` compares the base version, carries forward the immutable origin and protects measured evidence during geometry edits. `getCadExtractionTrace` verifies project, source, original version, completed job and attempt pairing before returning evidence. |
| Database | Optional `cadV3` on `sd_floorplan_versions` and a new insert-only `sd_cad_extraction_evidence` row share the existing replica-set transaction with job completion and project pointers. The verified RustFS source and its storage key remain intact. Historical V1/V2 rows need no migration or default evidence. |

The [integration guide](CAD_V3_PUBLICATION_GUIDE.md) provides the worker and editor contracts, example payload, bounds, error taxonomy and ownership.

## Verification

| Gate | Result |
|---|---|
| Local source identity | Four baseline DXFs and 12 development export DXFs match recorded SHA-256 and byte counts. The CSV digest matches Agent 18 at `a6bfcdee765d8c1e24d8fa6fa38f81b17d948ea71429ee5a73b4a00d082d2821`. |
| Linux shared and backend build | Passed both `tsconfig.build.json` builds in `sd-cad-local-worker`, Node 24.22.3 and TypeScript 6.0.3. The mounted direct dependency versions matched both lockfiles, with the checkout's built shared package used for backend. |
| Linux wire and persistence contract | Seven tests passed, zero skipped. This includes V1 wire and V2 persistence compatibility, valid V3 roundtrip, invalid references and frames, unknown elevation, manual review evidence, scoped origin resolution from edited versions, stale attempts and reset, and an injected Mongo write failure. The failed transaction left no draft or trace, and retry produced version 1. |
| Existing Linux CAD regression | 138 Python tests passed, zero skipped, with required DXF files, real extraction and V1 wire validation enabled. The existing subprocess fault test passed invalid and empty output rejection, cancellation, timeout, retry and scratch cleanup. |
| Runtime and accuracy | The suite publishes synthetic V3 worker results through the repository and real Mongo operations. The implementation still needs Agent 21's worker encoder and Agent 20's editor route and scene wiring for upload-to-editor acceptance. |

The initial build exposed a dependency-mount resolution failure for the existing MSW declarations. Mounting the packages under `node_modules` restored resolution. The next build caught a missing source field in the Mongo row type. The corrected build and contract tests passed.

Fixture verification established byte identity. The rectangle and house are the only committed manual geometric references. Agent 18's automatic and overridden runs are reported separately in its report. Agent 19 ran no new extraction benchmark or override experiment.

## Reproduction

Run from this worktree in PowerShell. This uses the existing Linux worker and Mongo images, a private Docker network, read-only worktree/dependency mounts and tmpfs. The adjacent `scan-to-design` checkout supplies the pinned npm dependencies. Use an equivalent checkout populated with the same `package-lock.json` files if the local paths differ.

```powershell
$build = @'
set -eu
mkdir -p /tmp/agent19
cd /tmp/agent19
mkdir -p shared/node_modules backend/node_modules/@scan-design backend/test/cad
cp -R /checkout/shared/src /checkout/shared/fixtures /checkout/shared/package*.json /checkout/shared/tsconfig*.json shared/
cp -R /checkout/backend/src /checkout/backend/package*.json /checkout/backend/tsconfig*.json backend/
cp /checkout/backend/test/cad/publication-contract.mjs backend/test/cad/
ln -s /tmp/agent19/shared backend/node_modules/@scan-design/shared
for entry in /shared-dev/node_modules/*; do
  ln -s "$entry" "shared/node_modules/${entry##*/}"
done
for entry in /backend-dev/node_modules/*; do
  name=${entry##*/}
  if [ "$name" != "@scan-design" ]; then
    ln -s "$entry" "backend/node_modules/$name"
  fi
done
node --version
node shared/node_modules/typescript/bin/tsc -p shared/tsconfig.build.json
node backend/node_modules/typescript/bin/tsc -p backend/tsconfig.build.json
node --test backend/test/cad/publication-contract.mjs
'@
$base = (Resolve-Path ../scan-to-design).Path
$network = 'sd-agent19-' + [Guid]::NewGuid().ToString('N')
$mongo = "$network-mongo"
docker network create --internal $network | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not create the disposable test network' }
try {
  docker run --pull never -d --rm --name $mongo --network $network `
    --tmpfs /data/db --tmpfs /data/configdb mongo:8.0.32-noble `
    --replSet agent19 --bind_ip_all | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not start disposable MongoDB' }
  $ready = $false
  for ($i = 0; $i -lt 25; $i++) {
    docker exec $mongo mongosh --quiet --eval 'if (!db.adminCommand({ping:1}).ok) quit(1)' *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Seconds 1
  }
  if (!$ready) { throw 'Disposable MongoDB did not become available' }
  $init = 'rs.initiate({_id:"agent19",members:[{_id:0,host:"' + $mongo + ':27017"}]})'
  docker exec $mongo mongosh --quiet --eval $init
  if ($LASTEXITCODE -ne 0) { throw 'Could not initialize the replica set' }
  docker run --pull never --rm --network $network --read-only --cap-drop ALL `
    --tmpfs /tmp:rw,nosuid,nodev,size=256m `
    --mount "type=bind,source=$($PWD.Path),target=/checkout,readonly" `
    --mount "type=bind,source=$base/shared/node_modules,target=/shared-dev/node_modules,readonly" `
    --mount "type=bind,source=$base/backend/node_modules,target=/backend-dev/node_modules,readonly" `
    -e "SD_CAD_PUBLICATION_TEST_MONGO=mongodb://${mongo}:27017/?replicaSet=agent19" `
    --entrypoint /bin/sh sd-cad-local-worker -c $build
  if ($LASTEXITCODE -ne 0) { throw 'Publication contract verification failed' }
} finally {
  docker rm -f $mongo | Out-Null
  docker network rm $network | Out-Null
}
```

Verify source bytes with the original table in [CAD_V3_BASELINE.md](CAD_V3_BASELINE.md) and the local development export manifest.

```powershell
function Get-Sha($file) {
  $stream = $file.OpenRead()
  $sha = [Security.Cryptography.SHA256]::Create()
  try { [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose(); $stream.Dispose() }
}
$cad = 'datasets/cad'
$baseline = Get-Content docs/reports/cad-v3/CAD_V3_BASELINE.md -Raw
$originals = @(Get-ChildItem "$cad/*.dxf")
$export = Join-Path $cad 'development-export'
$manifest = Get-Item "$export/DEVELOPMENT_EXPORT_MANIFEST.csv"
$rows = @(Import-Csv $manifest)
if ($originals.Count -ne 4 -or $rows.Count -ne 12) { throw 'Fixture inventory mismatch' }
foreach ($file in $originals) {
  $size = $file.Length.ToString('N0', [cultureinfo]::InvariantCulture)
  $record = '| `' + $file.Name + '` | ' + $size + ' | `' + (Get-Sha $file) + '`'
  if (!$baseline.Contains($record)) { throw "Baseline mismatch for $($file.Name)" }
}
foreach ($row in $rows) {
  $file = Get-Item (Join-Path $export $row.sourcePath)
  if ($file.Length -ne [long]$row.sourceSizeBytes -or (Get-Sha $file) -ne $row.sourceSha256) {
    throw "Export mismatch for $($row.fixtureId)"
  }
}
if ((Get-Sha $manifest) -ne 'a6bfcdee765d8c1e24d8fa6fa38f81b17d948ea71429ee5a73b4a00d082d2821') {
  throw 'Manifest digest mismatch'
}
```

For the Linux CAD regression, replace the last `node --test` line in `$build` with the lines below. Run the worker container with `--network none`, omit the Mongo environment variable and use `--tmpfs /tmp:rw,exec,nosuid,nodev,size=384m`.

```sh
cp -R /checkout/cad-engine .
mkdir -p datasets/cad
cp /checkout/datasets/cad/*.dxf datasets/cad/
cp /checkout/backend/test/cad/raw-dxf.mjs /checkout/backend/test/cad/worker-faults.mjs backend/test/cad/
cp -R /checkout/backend/test/cad/fixtures backend/test/cad/
export XDG_CACHE_HOME=/tmp PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=/tmp/agent19/cad-engine/src
export CAD_REQUIRE_DATASETS=1 CAD_EXTRACTION_REAL=1 CAD_VALIDATE_WIRE=1
/opt/sd-cad/bin/python -m unittest discover -s cad-engine/tests -q
node --test backend/test/cad/worker-faults.mjs
```

## Integration gate

- Agent 21 owns V3 wire selection, the producer encoder and effective configuration digest, including the decision for mixed wall evidence against the frozen wall policy. The adapter must keep existing raw-byte limits, cancellation, terminal status and retry handling.
- Agent 20 owns the V3 edit and trace HTTP integration, 2D draft display and native scene support for polygonal structures or structures without a producer confidence value. The V1 compatibility path reports these cases as explicit 3D dependencies. A user-confirmed or measured range with a compatible datum can clear the elevation dependency independently.
- Product acceptance requires the live pipeline, source rendering, edited model and Babylon verification, including the continuous beam and opening overlap. Additional fixtures require independent geometric truth. Derived handle assignment and production DWG remain under their existing qualification gates.

The delivery contains source, synthetic contract tests and these reports. Local fixture files, the export, the pre-existing untracked `cad-v3-docs/` handover and diagnostic outputs remain outside the commit.
