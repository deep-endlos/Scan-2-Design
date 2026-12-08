# Scan To Design frontend

The standalone React application opens at `/scan-design`. The full Compose stack builds and serves the frontend through an Nginx gateway. The steps below are for frontend development and tests using host processes and signed RustFS uploads. [Full-stack startup](../README.md)

## Run locally

Use Node 24 or another version supported by the package manifests. Copy the active local service configuration into the ignored repository-root `.env`. Use a separate MongoDB database, Redis queue prefix, and object prefix for this checkout. The existing MongoDB replica set, Redis, and RustFS must be reachable. [Infrastructure setup](../docs/deployment/INFRASTRUCTURE.md) · [Environment variables](../docs/sd/ENV.md)

Run from the repository root.

```powershell
npm --prefix shared ci
npm --prefix shared run build
npm --prefix backend ci
npm --prefix frontend ci
npm --prefix backend run build
```

If the configured RustFS bucket has yet to be initialized, run `npm --prefix backend run infra:init`. Use separate terminals for the three processes.

```powershell
npm --prefix backend start
npm --prefix backend run start:worker
npm --prefix frontend run dev
```

Open [Scan To Design on localhost](http://127.0.0.1:5173/scan-design). Wait for `api.listening` and `worker.ready`. The Vite server proxies the API and event stream to `http://127.0.0.1:4100`. Set `SD_API_ORIGIN` in the frontend process if the API uses a different local origin. When running the compiled frontend, use the same browser origin with `npm --prefix frontend run preview -- --port 5173`.

RustFS must allow the frontend origin to make signed PUT and GET requests. Use `S3_BROWSER_ENDPOINT` to configure the browser-reachable endpoint. Set `VITE_SD_MAX_UPLOAD_BYTES` in the frontend build or dev environment if the backend upload cap is lower than the default 50 MB. The server enforces the actual file and PDF limits. Frontend `VITE_` settings are public.

For a frontend that talks directly to the local API, set `VITE_SD_API_ORIGIN` to the API origin before building and add the frontend origin to the backend's `CORS_ORIGIN`. The configured API origin also applies to the job event stream.

## Verification

Build the shared package and the backend before executing the product suite. The product runner starts the compiled API, worker, and Vite preview, allocates isolated service namespaces, and runs Chromium through Chrome. It uses real RustFS for browser uploads and previews. A worker-only test proxy injects a temporary read failure for the retry case. The runner tears down its child processes and leaves existing services and data in place.

```powershell
npm --prefix frontend run typecheck
npm --prefix frontend run lint
npm --prefix frontend run build
npm --prefix frontend test
npm --prefix frontend run test:editor
npm --prefix frontend run test:viewer
npm --prefix frontend run test:product
```

The product runner uses port 5173. If you choose another port with `SD_E2E_APP_PORT`, configure RustFS CORS for that origin before running browser uploads. To run the Lighthouse accessibility gates, supply the directory of an installed Lighthouse package. The verified package version is recorded in the Agent 6 report. Chrome is discovered at the standard Windows location or through `CHROME_PATH`.

```powershell
$env:SD_LIGHTHOUSE_PACKAGE = 'C:\path\to\node_modules\lighthouse'
npm --prefix frontend run test:product -- --audit
```

Browser and Lighthouse evidence is written to the ignored `frontend/test-results/` directory.

## CAD V2 acceptance

The CAD V2 acceptance mode adds an independent verified DXF viewer and registered model-space comparison in the 2D review. The [local stack setup](../README.md#try-cad-v2-locally) and [acceptance checklist](../docs/reports/cad-v2/CAD_ACCEPTANCE_REPORT.md) describe how to exercise it.
