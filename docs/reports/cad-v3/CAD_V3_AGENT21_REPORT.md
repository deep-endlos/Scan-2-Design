# CAD V3 application runtime

The `feat/cad-v3-app` branch started at the shared Agent 19 integration base `f87c51879f303639f04e985a633a17e84fe7163e`. It includes Agent 19's publication foundation `73961dd813598da03343a4e8281a2f384fd175ba` and uses the Agent 18 producer on that base.

## Activation and behavior

- Set `CAD_V3_ENABLED=true` in the **local** Compose environment used by both API and worker. Its default is `false`. `CAD_V2_ENABLED=true` chooses V2 for new DXF uploads if V3 is disabled. With both flags disabled, uploads retain the Phase 3A path. The image still needs `/opt/sd-cad/bin/python` and an isolated writable scratch directory. Compose uses `/cad-scratch`. The runner accepts verified original ASCII DXF. Production DWG remains disabled.
- An opted-in upload pins V3 on the queued job. The source review action can submit changed choices to V3 or explicitly request V2 using the existing `cad-extract` route with `engine: "v2"`. The compatibility path reports CAD V2 in the app and worker logs. Attempts selected as V3 reject legacy success and review responses. Review completions have their own outcome and do not count as extracted drafts.
- The Python encoder uses Agent 18's verified reader, normalized records, host graph and room results. It retains the eligible wall-only graph when the room set is empty and carries host candidate identity through the existing topology seams. Each emitted opening keeps its producer hypothesis ID. Each canonical feature retains trace lineage. Opening hypotheses removed from the canonical graph remain available in the trace with their reason and competing hosts. Unknown vertical evidence remains explicit, with no V2 placeholder heights or sills. Structural footprints and holes retain their original planar representation.
- Effective configuration uses `scan-design/cad-v3-config/1` and engine release `0.1.0-v3.1`. Node and Python independently hash ordered LF-terminated ASCII records including the release, producer budget, nominal wall width, wall policy and exact request overrides. Region coordinates use big-endian IEEE-754 hex. Layer names use sorted UTF-8 hex. Bump the profile or engine revision when fixed producer behavior changes. The API stores attempts through Agent 19's existing job payload envelope. The worker checks its profile at startup, validates responses under the 8 MiB output ceiling, and checks context, effective configuration and exact overrides before fenced publication.
- A graph with both measured and explicitly authored centerlines maps to `double_line` as the frozen policy summary. An entirely nominal eligible graph maps to `centerline`. The trace retains the basis for each canonical wall. A conflicting explicit policy returns review. That setting confirms or challenges observed evidence. The current producer's wall reconstruction still determines which geometry is supported.
- The 2D workspace opens after the committed draft becomes current. It uses the stored registration to link the unchanged MLightCAD viewer with Konva. The interim layout renders the compatibility geometry, lists hosted openings and structures by stable ID, and numbers doors and windows independently. Unknown elevations are shown beside the features. A displayed **Door 5** is an ordinal in this draft. The historical identity requires an authored source or saved-version anchor.

## Reproduction

Run from this checkout in PowerShell. Select a new project name and free loopback port. The CAD fixture files are local development inputs described in [CAD Dataset Guide](../../testing/CAD_DATASET_GUIDE.md).

```powershell
$env:WEB_PORT = '18121'
$env:CAD_V3_ENABLED = 'true'
$env:CAD_V2_ENABLED = 'false'
# Copy .env.compose.example to a private env file and fill in disposable credentials.
$compose = @('-p', 'sd-agent21-v3-18121', '--env-file', '.env.agent21')
docker compose @compose config --images
docker compose @compose up -d --build --wait

npm --prefix shared ci
npm --prefix shared run build
npm --prefix frontend ci
$env:SD_CAD_ACCEPTANCE = '1'
$env:SD_CAD_V3_ACCEPTANCE = '1'
$env:SD_PRODUCT_URL = "http://127.0.0.1:$env:WEB_PORT"
$env:SD_PRODUCT_BROWSER = 'msedge' # Use chromium for an installed Playwright Chromium.
Push-Location frontend
npx playwright test --config e2e/playwright.config.ts --grep '@cad-v3'
Pop-Location
docker compose @compose logs --no-color worker
docker compose @compose down
```

The clean worker build in this run could not resolve the pinned ezdxf wheel from PyPI. The isolated verification used the existing `sd-cad-local-worker:latest` image for its Linux runtime only. Build the isolated API, frontend and storage initializer with `docker compose @compose build frontend api storage-init`. Build the checkout's Node outputs with `npm --prefix shared run build` and `npm --prefix backend run build` after installing their locked dependencies. Set `$override` to the following local Compose file. Run `docker compose @compose -f compose.yaml -f $override up -d --no-build --pull never --wait` and use the same file arguments for logs and shutdown. The runtime image and all shared containers and volumes were preserved.

```yaml
services:
  worker:
    image: sd-cad-local-worker:latest
    volumes:
      - ./backend/dist:/app/backend/dist:ro
      - ./shared/dist:/app/shared/dist:ro
      - ./cad-engine/src/cad_engine:/opt/sd-cad/lib/python3.12/site-packages/cad_engine:ro
```

The adapter fault tests run inside the Linux CAD worker with executable temporary scratch, checkout test files and the rectangle fixture. Use `node --test backend/test/cad/worker-faults.mjs` from a layout containing the checkout's built packages. The Agent 19 [publication guide](CAD_V3_PUBLICATION_GUIDE.md) and [report](CAD_V3_AGENT19_REPORT.md) document the replica-set persistence regression and explain trace access through the repository.

## Live verification

The Edge browser tests used the isolated project `sd-agent21-v3-18121` on `127.0.0.1:18121`, with real upload through RustFS, Redis and BullMQ dispatch, the Agent 18 Python producer, and Agent 19's Mongo replica-set transaction. Three V3 workflow browser cases passed. A read-only Mongo check compared the current version, job result and trace reference. The house trace retained both authored opening handles `5D` and `5E` on the same attachment. The read-only check confirmed one immutable version per V3 project. The explicit V2 fallback produced a V2 project with zero V3 trace rows.

| Scenario | Result | Queue wait ms | Extract subprocess ms | Persistence ms | Worker total ms |
|---|---|---:|---:|---:|---:|
| House | V3 draft, 15 walls, 5 rooms, 5 doors, 7 windows, 3 structures and 35 lineage rows | 2 | 1822 | 70 | 2061 |
| Open rectangle with authored centerlines | V3 draft, 3 walls, zero rooms and an incomplete topology warning | 13 | 3250 | 43 | 3631 |
| Unitless rectangle after explicit fallback | V2 draft, following a V3 scale review with no published draft | 1 | 2649 | 76 | 3050 |

The house took 206 ms from the server job completion timestamp to the browser's first layout animation frame and 3673 ms from the upload click through the source verification checks. These are single local samples. Queue wait uses BullMQ enqueue and processing timestamps. The extract measurement includes launcher and Python startup, verified Python reading, extraction and response writing. The worker also records claim, object read/verification and child spawn timings.

Both Linux adapter fault tests passed, covering legacy output, forged configuration, response size, verified-byte mismatch, timeout, cancellation and scratch cleanup. All seven Agent 19 publication tests passed against the isolated replica set, including stale attempts and the injected rollback. Both V2 browser regressions passed. They exercised source registration, open-wall repair, save, validation and the Babylon handoff. Python discovery ran 138 cases with one conditional skip. The six-case CLI suite then passed with wire validation enabled, including the skipped case. Backend and editor unit suites passed 28 and 10 tests respectively. The fixture counts describe the observed output and do not establish accuracy on the development dataset.

## Remaining integration

Agent 20's V3 geometry mapping, trace HTTP endpoint, editing, vertical confirmation and native structural scene representation are pending on this branch. The preview keeps unknown features available for inspection without writing through the V1 autosave route. After integration, rerun native Konva hit-testing for colocated door, wall and beam, V3 edit and undo, save and reload, source overlay agreement, explicit confirmation, and Babylon review. Independent geometric accuracy and product activation remain coordinator gates.
