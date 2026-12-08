# CAD V2 integration

Branch `feat/cad-integration` started at `5bcb58cf`. The four implementation commits and the frozen foundation commit were verified as ancestors. The workspace initially had no changes. The three exact input hashes matched their confirmed references and Git tracked none of the files under `datasets/cad/`.

## Application path

- In local CAD V2 mode, Express verifies upload identity, byte count, ASCII format and header revision before it writes the digest-addressed immutable RustFS object. The project and source-scoped artifact route returns the digest, revision, size and short-lived signed URL. Owned historical sources remain eligible for signed access under existing retention. The browser independently checks the downloaded bytes and renews a failed or expired signed read.
- BullMQ uses the existing normalization queue and dispatch generations for CAD jobs. The worker reads and rehashes the immutable upload, stages one private input, runs inspection and extraction with the same identity, parses the wire envelope and checks canonical document integrity. Typed review decisions leave the artifact available. Region, units, wall representation and layer roles use the frozen override schema. MongoDB publishes a review decision or a canonical version in the same conditional transaction as job completion.
- The product build serves a distinct, same-origin MLightCAD frame, local fonts and notices. It exposes model and paper layouts, layers, contrast and camera controls. The CAD view can render before architectural geometry is available. Konva and MLightCAD synchronize in model space when the source ID and DXF digest match the immutable version registration. The camera preserves the source origin and uses CSS pixels. Paper views keep their own camera.
- CAD imports retain the extracted architecture and room labels. The server rederives rooms after wall topology edits, retains unchanged room geometry and reviewed structural identities, and requires another structural decision after changes to a footprint. The 2D properties expose ceiling height, opening heights and sills, and structural elevations. Dimension review is recorded on an immutable version. Final validation, room typing, structural decisions and the existing Design Studio transition gate the handoff.

## Contracts and operating limits

The V1 engine wire and canonical floorplan document schemas are unchanged. The Phase 3A application had no route or queue result for a typed CAD review decision. Application wiring adds the project-scoped `cad-artifact` and `cad-extract` routes, a `cad-process` job/result, and registration and dimension-review metadata beside the canonical document. The engine currently emits provisional diagnostics without a per-field provenance map. The product presents vertical opening and structural defaults as provisional and records explicit review for the saved geometry. The prototype uses its existing local project/resource authorization seam.

The Linux worker is nonroot with a read-only image and a 256 MiB attempt scratch mount. The Python subprocess has a 1.5 GiB address-space limit, 20/21-second soft/hard CPU limits, a 9 MiB file limit, a 30-second wall deadline per invocation, and a 750 ms termination grace period. The engine independently limits request, result and drawing geometry sizes. These are operating ceilings. The production sizing and sustained resource-exhaustion gates remain in the [release gates](CAD_RELEASE_GATES.md).

The DWG development qualification invokes the same staging and Python bridge with an explicit server-side converter and retains the verified derivative through the worker callback. The shipped HTTP and UI upload paths reject DWG. LibreDWG stays in the Linux qualification image, with an empty production revision allowlist. For the generated transport test, the harness reuses the verified derivative as a DXF upload to isolated RustFS and supplies the converter provenance to the browser test. Product Python extraction and the MLightCAD viewer checked that same digest. An automatic DWG-original to derivative publication path with persisted provenance is outside the live product path tested here. ACadSharp and libredwg-web remain the documented fallback candidates for coordinator review. [DWG decision](../../architecture/decisions/DWG_ADAPTER_EVALUATION.md)

## Reproduce

Use the [local startup instructions](../../../README.md) and the [manual checklist](CAD_ACCEPTANCE_REPORT.md). After installing the locked npm projects and building shared and backend, run the following from the repository root.

```powershell
node scripts/compose-smoke.mjs --cad
node scripts/compose-smoke.mjs --cad-transient
node scripts/compose-smoke.mjs
npm --prefix frontend run test:cad-source
npm --prefix frontend run build
node scripts/audit-cad-product.mjs
```

To qualify only the native converter and the worker bridge, build the `qualification` target from [the pinned DWG Dockerfile](../../../deploy/cad/dwg.Dockerfile), then run these commands from the repository root. The checkout is read-only in an offline Linux container. Exact datasets are required.

```powershell
docker build --target qualification -f deploy/cad/dwg.Dockerfile -t sd-cad-dwg-qualification:local .
docker run --rm --network none --entrypoint /bin/sh --mount "type=bind,source=$PWD,target=/repo,readonly" sd-cad-dwg-qualification:local /repo/backend/test/cad/dwg/run-linux-tests.sh /repo
docker run --rm --network none --entrypoint /bin/sh --mount "type=bind,source=$PWD,target=/repo,readonly" sd-cad-dwg-qualification:local /repo/scripts/cad-qualify-worker.sh /repo
node scripts/cad-exact-score.mjs sd-cad-dwg-qualification:local
```

For the generated derivative transport and viewer test, keep its artifacts under the ignored benchmark directory and use the same local image.

```powershell
New-Item -ItemType Directory -Force cad-benchmark-results/dwg-worker-qualification
$env:SD_CAD_QUAL_CONTROLS = (Resolve-Path cad-benchmark-results/dwg-worker-qualification).Path
docker run --rm --network none --entrypoint /bin/sh --mount "type=bind,source=$PWD,target=/repo,readonly" --mount "type=bind,source=$env:SD_CAD_QUAL_CONTROLS,target=/controls" -e SD_CAD_QUAL_RESULT_DIR=/controls sd-cad-dwg-qualification:local /repo/scripts/cad-qualify-worker.sh /repo
node scripts/compose-smoke.mjs --cad-dwg-controls
```
