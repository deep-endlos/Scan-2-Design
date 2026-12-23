# Scan To Design

Scan To Design is a local prototype for turning a home or office floor plan into an editable 2D layout and a deterministic 3D model. It supports project creation and resume, source review, floorplan editing, model review, validation, and a Design Studio placeholder.

> **Local prototype.** Sign-in is on by default, but this is not hardened for public hosting. Run it on a trusted machine only.

## Current capabilities

- [CAD upload guide](docs/CAD_UPLOAD_GUIDE.md) for customers and drafters.
- [Direct 3D preview](docs/architecture/cad-v3/DIRECT_3D_IMPORT.md) for CAD V3.7. Supported plans open with editable suggested heights. The 2D editor remains available for corrections.

- Import ASCII DXF for inspection, layer-role review, architectural extraction, editing, and 3D model review. CAD V2 source viewing is feature-flagged.
- Import PDF, PNG, and JPEG as an underlay; PDFs support page selection. Raster plans require scale calibration and manual wall tracing.
- Edit walls, openings, room labels, ceiling height, and structural suggestions. Validate and save immutable floorplan versions.
- Review generated geometry in 2D and Babylon.js 3D, with guarded project transitions and resumable progress.

**Limitations:** extraction can require manual correction, especially for complex wall topology and openings. Raster extraction is not automatic. DWG and binary DXF upload is enabled in the local stack for evaluation only; production DWG ingestion is not approved, so compare the preview with the original. Design Studio applies catalogue finishes and furniture and renders stills.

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

## Run it on a new computer

You need Git and Docker (Docker Desktop with Linux containers, or Docker Engine with Compose v2; verified with Compose 5.1.4). Nothing else is installed on the host. Allow about 20 GB of free disk and an internet connection for the first build, which also compiles LibreDWG and takes a while. The images are built for x86-64. On ARM machines Docker has to emulate them, which is slow and has not been tested.

1. Clone the repository.

   ```sh
   git clone https://github.com/deep-endlos/Scan-2-Design.git
   cd Scan-2-Design
   ```

2. Ask the project owner for `scan-design-assets.zip` and unzip it into the repository root, so that `assets/sources/` sits next to `compose.yaml`. It holds the catalogue textures and furniture models, which are not in version control.

   ```sh
   tar -xf scan-design-assets.zip        # Windows
   unzip scan-design-assets.zip          # macOS or Linux
   ```

3. Start everything.

   ```sh
   docker compose up -d --build --wait
   ```

Open [http://localhost:8080](http://localhost:8080). The command starts MongoDB, Redis and RustFS, creates the bucket, publishes the catalogue into RustFS and MongoDB, and starts the API, worker, renderer and web app. No env file is needed.

### Sign in

Create an account with any email address. No mail is sent. Read each one-time code from the API log:

```sh
docker compose logs api
```

Look for the last `auth.development_code` line. A new install has the catalogue and no accounts or projects.

### Everyday commands

```sh
docker compose up -d --wait                  # start again
docker compose ps --all                      # status
docker compose logs --tail 100 api worker    # logs
docker compose down                          # stop, keep data
docker compose down --volumes                # stop and delete all data
```

If the start fails, check `docker compose logs catalogue-seed` first: it names any asset file that is missing. To change the port or another default, copy [.env.example](.env.example) to `.env`.

The default passwords are public and only the web port is published, on `127.0.0.1`. Before exposing the app through a tunnel, set your own values as described in `.env.example`.

## Host development

Node.js 24 and npm are needed to build and test outside Docker, and Python 3.12 for CAD engine work. Google Chrome is needed for some browser tests. To run the API, worker and Vite on the host, point them at your own MongoDB (with transactions), Redis and S3-compatible storage using the variables in [docs/sd/ENV.md](docs/sd/ENV.md) in an ignored root `.env`, then follow the [frontend development guide](frontend/README.md#run-locally). RustFS must allow browser PUT and GET requests from the frontend origin.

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
