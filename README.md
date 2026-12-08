# Scan To Design

NestLIKE's standalone Phase 3A prototype imports an ASCII DXF or a PDF, PNG or JPEG floor plan. Confirm DXF layer roles or calibrate and trace a raster underlay, review the 2D plan, then validate the generated 3D model before opening the Design Studio placeholder. Projects resume from their saved state.

**Run on a trusted local machine.** The prototype has no authentication or tenant isolation and is unsuitable for public exposure. The supplied Compose stack publishes its frontend gateway on `127.0.0.1`.

## Start the full stack

Use Docker Desktop in Linux-container mode or Docker Engine with a Compose plugin that supports `!reset` and `up --wait`. This stack was verified with Compose 5.1.4. Docker needs access to the image and npm registries on the first build. From the repository root, copy the full-stack template to `.env` if you are starting a fresh deployment.

```powershell
Copy-Item .env.compose.example .env
```

Fill in unique local values for `MONGO_PASSWORD`, `REDIS_PASSWORD`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. Use letters, digits, `_` or `-` in MongoDB and Redis credentials because Compose embeds them in connection URLs. The example sets `WEB_PORT=8080`.

```powershell
docker compose up -d --build
docker compose ps --all
curl.exe -f http://127.0.0.1:8080/health/ready
```

Open [the dashboard](http://127.0.0.1:8080/scan-design). The same gateway serves REST and SSE under `/api/v1/scan-design`. It proxies short-lived signed uploads and downloads to internal RustFS. MongoDB, Redis, the RustFS console and the raw storage endpoint have no published ports. Use `127.0.0.1` so the dashboard and signed object URLs share an origin. Use the configured `WEB_PORT` for both URLs if you changed it.

`docker compose up -d --build --wait` waits for the running services to report healthy. `storage-init` should exit with code 0 after verifying or creating the bucket. [Service inventory, configuration and troubleshooting](docs/INFRASTRUCTURE.md)

## Inspect MongoDB and Redis from the host

Use the desktop override with the same project name and environment file as your running stack. This recreates MongoDB and Redis with loopback ports and keeps their named volumes. For the `sd-cad-local` project:

```powershell
docker compose --env-file .env.compose -p sd-cad-local -f compose.yaml -f compose.desktop.yaml up -d --no-deps --wait mongo redis
```

- In MongoDB Compass, connect to `mongodb://127.0.0.1:27019/?authSource=admin&directConnection=true` and use `MONGO_USER` and `MONGO_PASSWORD` in the authentication settings. Select the database configured by `SD_DATABASE`. Direct connection keeps Compass on the loopback address instead of following the replica set's internal hostname.
- In Redis Insight, use host `127.0.0.1`, port `6382`, username `default`, and the value of `REDIS_PASSWORD`.

Set `MONGO_PORT` or `REDIS_PORT` in the full-stack environment file to use a different host port. Include the override in subsequent `up` commands to keep the ports published.

## Logs, stop and resume

```powershell
docker compose logs -f frontend api worker storage-init
docker compose stop
docker compose up -d --wait
docker compose down
```

`stop` preserves containers and named volumes. `down` removes the containers and networks and keeps the named volumes. Keep the same Compose project name, DB name, credentials, bucket and prefixes to resume. MongoDB data and its replica-set key, the Redis append-only file, and the RustFS objects live in Docker-managed volumes. `down --volumes` deletes that data.

If the checkout already has a host-development `.env`, keep it and put the full-stack configuration in a separate ignored file such as `.env.compose`. Use `docker compose --env-file .env.compose` consistently for that deployment. For externally managed MongoDB, Redis or RustFS, the host-process workflow uses `.env.example` and independent npm projects. [External services and Vite setup](docs/INFRASTRUCTURE.md#externally-managed-services)

## Verification

Install the three pinned project dependency sets in order. Use Node 24.22.3 for the verified host setup.

```powershell
npm --prefix shared ci
npm --prefix shared run build
npm --prefix backend ci
npm --prefix frontend ci
```

| Check | Commands from the repository root |
| --- | --- |
| Unit and property tests | `npm --prefix shared test`, `npm --prefix backend test`, `npm --prefix frontend test` |
| Independent regressions | `npm --prefix backend run test:review` |
| Type checking and lint | For each of `shared`, `backend` and `frontend`, run `npm --prefix <project> run typecheck` and `npm --prefix <project> run lint`. |
| Formatting | `npm --prefix shared run format:check` |
| Production builds | `npm --prefix shared run build`, `npm --prefix backend run build`, `npm --prefix frontend run build` |
| Browser component tests | `npm --prefix frontend exec -- playwright install chromium`, then `npm --prefix frontend run test:editor` and `npm --prefix frontend run test:viewer`. The viewer suite requires Google Chrome and its checked-in screenshot baselines are for Windows. |
| Backend integration and production smoke | With real services and host `.env` configured, run `npm --prefix backend run test:infra` and `npm --prefix backend run test:production`. The first suite uses fixture job processors with real services. The second runs the compiled API and worker. |
| Product browser tests | With real services and host `.env` configured, run `npm --prefix frontend run test:product`. The test harness provides the targeted fault injection for the recovery test. [Browser setup and accessibility audit](frontend/README.md#verification) |
| Deployed browser and persistence smoke | Run `node scripts/compose-smoke.mjs` with Docker and Google Chrome. To use Playwright's installed Chromium, set `SD_PRODUCT_BROWSER=chromium`. |

The Compose smoke allocates its own project, credentials, loopback port, MongoDB database, Redis prefix, RustFS bucket and object prefix. It checks streaming events, the DXF and assisted raster paths, and source/model persistence after stopping and starting its entire stack. It removes its own containers and networks and retains its named volumes. Evidence is stored under `frontend/test-results/compose/`.

## Current limits

The checked-in Phase 3A DXF baseline is synthetic. Complex plans can require manual repair of wall topology and openings. CAD annotations, semantic CAD room labels and drawing separation are evaluated in the opt-in CAD V2 path. PNG, JPEG and PDF use scale calibration and manual tracing. [Processing architecture](docs/CAD_PROCESSING.md) · [CAD improvement backlog](CAD_IMPROVEMENT_BACKLOG.md) · [Integration evidence](FINAL_INTEGRATION_REPORT.md)

## CAD V2 local acceptance

The Compose stack defaults to the Phase 3A compatibility path. For an isolated native DXF trial, copy `.env.compose.example` to `.env`, fill the four blank credential values with unique values, and set `CAD_V2_ENABLED=true`. The worker image installs Python 3.12, ezdxf and Shapely from the locked artifacts. Use Docker Compose with Linux containers, Node 24 and npm for the verification commands.

```powershell
docker compose -p sd-cad-local up -d --build --wait
Invoke-WebRequest http://127.0.0.1:8080/health/ready
```

Open [Scan To Design](http://127.0.0.1:8080/scan-design). Keep the gateway on trusted loopback. Use a unique Compose project and an available `WEB_PORT` when another local stack is running. Production DWG revisions remain disabled. See the [integration report](CAD_INTEGRATION_REPORT.md), [acceptance and manual checklist](CAD_ACCEPTANCE_REPORT.md), and [release gates](CAD_RELEASE_GATES.md).
