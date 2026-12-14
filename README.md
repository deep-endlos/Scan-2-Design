# Scan To Design

Scan To Design is a local prototype for turning a home or office floor plan into an editable 2D layout and a deterministic 3D model. It supports project creation and resume, source review, floorplan editing, model review, validation, and a Design Studio placeholder.

> **Development baseline:** CAD V2 MVP, tagged `v0.2.0-cad-v2-mvp`. Run on a trusted local machine only. Authentication and tenant isolation are not implemented, so do not expose the application publicly.

## Current capabilities

- [CAD upload guide](docs/CAD_UPLOAD_GUIDE.md) for customers and drafters.
- [Direct 3D preview](docs/architecture/cad-v3/DIRECT_3D_IMPORT.md) for CAD V3.7. Supported plans open with editable suggested heights. The 2D editor remains available for corrections.

- Import ASCII DXF for inspection, layer-role review, architectural extraction, editing, and 3D model review. CAD V2 source viewing is feature-flagged.
- Import PDF, PNG, and JPEG as an underlay; PDFs support page selection. Raster plans require scale calibration and manual wall tracing.
- Edit walls, openings, room labels, ceiling height, and structural suggestions. Validate and save immutable floorplan versions.
- Review generated geometry in 2D and Babylon.js 3D, with guarded project transitions and resumable progress.

**Limitations:** extraction can require manual correction, especially for complex wall topology and openings. Raster extraction is not automatic. Binary DXF is rejected. DWG upload and production ingestion are disabled; local conversion is a development qualification path and is not a supported product capability. Design Studio displays the validated model. First-person walkthrough navigation is deferred.

## Architecture and stack

The repository uses three independent npm projects and a Python CLI:

- `frontend/`: React, Vite, React-Konva, Babylon.js, and the MLightCAD source viewer.
- `backend/`: Express API, MongoDB persistence, BullMQ jobs, Redis, and S3-compatible RustFS storage.
- `shared/`: versioned TypeScript contracts, geometry, validation, fixtures, and scene descriptors.
- `cad-engine/`: isolated Python 3.12 CLI using ezdxf and Shapely, invoked by the existing worker.
- `deploy/`: Dockerfiles, Nginx configuration, and the local LibreDWG qualification image.

See [architecture and processing](docs/architecture/CAD_PROCESSING.md), [CAD V2 contracts and decisions](docs/architecture/cad-v2/CAD_CONTRACTS.md), and [service configuration](docs/deployment/INFRASTRUCTURE.md).

## Repository map

```text
backend/                    Express API, worker, and tests
cad-engine/                 Python CAD inspection and extraction CLI
deploy/                     Docker images and deployment configuration
docs/architecture/          Architecture, contracts, implementation decisions
docs/benchmarks/            Benchmark methods and results
docs/deployment/            Local services and configuration
docs/reports/               Historical integration and acceptance evidence
docs/testing/               Fixture and private dataset guidance
frontend/                   React application, viewer, and browser tests
scripts/                    Local smoke and CAD qualification tools
shared/                     Contracts, geometry, validation, and fixtures
```

`AGENTS.md`, `AGENT_PROMPTS.md`, `CAD_AGENT_PROMPTS.md`, and `INSTRUCTIONS.md` remain at the repository root for development tooling and workflow guidance. Historical reports are retained under `docs/reports/`.

## Prerequisites

- Docker Desktop in Linux-container mode or Docker Engine with Compose support for `!reset` and `up --wait` (verified with Compose 5.1.4).
- Node.js 24 (the verified host setup used 24.22.3) and npm.
- Python 3.12 for CAD engine development and tests.
- Docker registry access on first image build. Google Chrome is needed for some browser tests.

## Start the local Docker stack

From the repository root, create an ignored full-stack environment file and provide unique local credentials. Keep credential values URL-safe (letters, digits, `_`, `-`). The example listens on `127.0.0.1:8080`. If `.env` already contains host-development settings, preserve it and use `.env.compose` for the Compose stack.

```powershell
# Fresh checkout with no existing .env:
Copy-Item .env.compose.example .env
# If .env already contains host settings, use this instead:
# Copy-Item .env.compose.example .env.compose
# Add --env-file .env.compose to each Compose command below.
# Set MONGO_PASSWORD, REDIS_PASSWORD, S3_ACCESS_KEY_ID,
# and S3_SECRET_ACCESS_KEY in the selected environment file.
docker compose up -d --build --wait
docker compose ps --all
curl.exe -f http://127.0.0.1:8080/health/ready
```

Open [http://localhost:8080/scan-design](http://localhost:8080/scan-design). The gateway serves the application, REST API, and event stream. Internal MongoDB, Redis, and RustFS ports are not published. `storage-init` verifies or creates the object bucket. Use the same environment and Compose project name to resume the stack. `docker compose down` retains named data volumes; `docker compose down --volumes` deletes them.

Local Compose uses CAD V3 by default. Verified ASCII DXF uploads use the Step 1 path first. Drawings with ambiguous roles or insufficient wall coverage can open an assisted draft for review and correction. The CAD V2 compatibility route is available from drawing review. Direct DWG uploads remain gated by the [LibreDWG qualification](deploy/cad/DWG_QUALIFICATION.md).

## Try CAD V2 locally

The Compose stack uses the Phase 3A compatibility path by default. To exercise the integrated CAD V2 workflow, set `CAD_V2_ENABLED=true` in the full-stack environment, then rebuild and restart the stack:

```powershell
docker compose up -d --build --wait
```

Open the application at the local dashboard URL above. Use an isolated Compose project and an available `WEB_PORT` if another stack is already running. Production DWG ingestion remains disabled. Review the [acceptance checklist](docs/reports/cad-v2/CAD_ACCEPTANCE_REPORT.md) and [release gates](docs/reports/cad-v2/CAD_RELEASE_GATES.md).
## Use existing MongoDB, Redis, and S3-compatible storage

For host-run development against existing services, copy `.env.example` to the ignored root `.env`, then set `MONGODB_URI`, `REDIS_URL`, `S3_ENDPOINT`, `S3_BROWSER_ENDPOINT`, bucket credentials, and `CORS_ORIGIN` for your local services. Use a dedicated MongoDB database, Redis queue prefix, and object prefix. MongoDB must support transactions. RustFS must allow browser PUT/GET requests from the frontend origin.

Build and run the host application as described in the [frontend development guide](frontend/README.md#run-locally). The infrastructure-only `docker-compose.infra.yml` is optional and intended for isolated local services; it does not replace existing services.

## Build and verification

Install dependencies from the repository root in order. The shared package must be built before the apps install their local dependency.

```powershell
npm --prefix shared ci
npm --prefix shared run build
npm --prefix backend ci
npm --prefix frontend ci
```

Core checks:

```powershell
npm --prefix shared test
npm --prefix backend test
npm --prefix frontend test
npm --prefix backend run typecheck
npm --prefix backend run lint
npm --prefix frontend run typecheck
npm --prefix frontend run lint
npm --prefix shared run build
npm --prefix backend run build
npm --prefix frontend run build
```

Python engine setup and test commands are in [`cad-engine/README.md`](cad-engine/README.md). Browser, integration, Compose smoke, and isolated-service test requirements are documented in the [frontend guide](frontend/README.md#verification) and [infrastructure guide](docs/deployment/INFRASTRUCTURE.md). Avoid running integration tests against shared databases, queues, or buckets; use isolated namespaces.

## Release status and roadmap

The CAD V2 MVP is the current development baseline. Historical acceptance reports record what was exercised and the remaining operational and extraction limitations; see [CAD V2 acceptance evidence](docs/reports/cad-v2/CAD_ACCEPTANCE_REPORT.md), [integration report](docs/reports/cad-v2/CAD_INTEGRATION_REPORT.md), and [release gates](docs/reports/cad-v2/CAD_RELEASE_GATES.md).

Planned next work is first-person walkthrough navigation, then Design Studio. Neither is included in this release. See the [implementation plan](docs/architecture/cad-v2/CAD_IMPLEMENTATION_PLAN.md) for CAD follow-up.

## Third-party licensing

Dependencies are pinned in the independent npm lockfiles and Python requirements files. Review dependency licenses before redistribution. The MLightCAD viewer and bundled CAD support code are MIT-licensed; bundled font and component notices are in [`frontend/public/cad-fonts/`](frontend/public/cad-fonts/). The Python runtime includes ezdxf (MIT), Shapely (BSD-3-Clause), and a GEOS binary with LGPL-2.1 notices in the approved wheel. The optional LibreDWG qualification image is GPL-3.0-or-later and is not enabled for production ingestion. See the [CAD engine notes](cad-engine/README.md#locked-installation) and [DWG evaluation](docs/architecture/decisions/DWG_ADAPTER_EVALUATION.md).

This repository does not currently grant a project-wide license. Do not assume permission to redistribute the project as a whole.
