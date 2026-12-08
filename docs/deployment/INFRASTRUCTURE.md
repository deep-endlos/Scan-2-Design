# Local infrastructure

## Full Compose stack

Use the root Compose project `scan-design` with `.env.compose.example`. It uses separate named volumes from the earlier infrastructure-only project `sd-infra`. Set `-p <name>` consistently if you need an independent deployment, and choose a free `WEB_PORT` for it. The `extends` declarations reuse the existing MongoDB, Redis and RustFS service definitions and their health checks. The full stack sets the MongoDB member address to `mongo:27017` and uses Docker service DNS. Existing host-mode volumes have a different member address and should stay with their original project.

| Service | Runtime | Readiness and role |
| --- | --- | --- |
| `frontend` | Nginx 1.28.3 Alpine, Vite build from Node 24.22.3 | Proxies API readiness, REST, unbuffered SSE and signed RustFS object requests. Only service published, at `127.0.0.1:${WEB_PORT}`. |
| `api` | Node 24.22.3 Bookworm Slim | Binds inside the Compose network and checks MongoDB and Redis at `/health/ready`. Shuts down event streams, drains HTTP requests and closes connections on termination. |
| `worker` | Same Node build as API | Starts source and validation queue consumers and reports readiness on its container loopback. Graceful shutdown waits for the consumers and storage maintenance. |
| `mongo` | MongoDB 8.0.32 Noble | Authenticated writable single-member replica set. Persists database and its replica-set key in `mongo-data` and `mongo-config`. |
| `redis` | Redis 8.4.6 Alpine | Authenticated health check, AOF persistence and `noeviction`. Uses `redis-data`. |
| `rustfs` | RustFS 1.0.7 | Internal S3 health endpoint and persistent `rustfs-data`. |
| `storage-init` | Same Node build as API | Starts after RustFS health, verifies the bucket or creates it if it is absent. Worker startup requires a successful exit. |

The Node and Nginx image references pin tags and OCI index digests. The infrastructure images use their existing exact tags. The Node builds run `npm ci` against the independent lockfiles, build `shared` before both consumers and retain the local shared package at its link target for the backend runtime. The frontend gets the configured upload limit at build time. Changing the cap requires `up -d --build`. Use a distinct `S3_BUCKET` name such as `scan-design-local` so its signed path stays clear of the gateway's `/assets`, `/scan-design`, `/api` and `/health` routes. Runtime credentials are passed only to the respective services. Protect the ignored `.env` and avoid sharing `docker compose config` output, which expands its values.

### Troubleshooting

| Symptom | Checks |
| --- | --- |
| Docker engine is inaccessible | Start Docker Desktop or the Linux daemon and run `docker version`. On Windows use the Linux-container context. |
| Gateway port is occupied | Choose a free `WEB_PORT` in the Compose environment file, run `docker compose up -d --build --wait`, and reopen the new URL. |
| Gateway does not become healthy | Run `docker compose ps --all` and `docker compose logs --tail 100 frontend api worker storage-init mongo redis rustfs`. Check MongoDB primary readiness and bucket initializer exit code before debugging the frontend. |
| Mongo credentials changed after first boot | Mongo creates the initial user only on an empty volume. Restore the original credentials or change the account deliberately using MongoDB. Keep the volume intact. |
| Signed upload or preview fails | Open the dashboard at `http://127.0.0.1:<WEB_PORT>`. Confirm `storage-init` exited successfully, the selected bucket is the same in the API and gateway, and `CORS_ORIGIN` includes any alternate local origin you use. Request a new signed link after expiry. |
| Project appears missing after restart | Verify the Compose project name, the attached volume names, `SD_DATABASE`, `S3_BUCKET` and `S3_OBJECT_PREFIX`. Avoid starting a fresh stack under a different project name when trying to resume. |

## Externally managed services

For existing local infrastructure, run the API, worker and Vite on the host with `.env.example` as the template. Point `MONGODB_URI` at a replica set with transaction support, `REDIS_URL` at the Redis instance and `S3_ENDPOINT` at the RustFS S3 API. Give the app its own database, queue prefix and object prefix. `S3_BROWSER_ENDPOINT` must resolve in the browser. Configure RustFS CORS for signed PUT and GET and set the API's explicit `CORS_ORIGIN`. If you already have all three services, skip the infrastructure-only Compose startup below. [Host application startup](../../frontend/README.md#run-locally) · [Backend configuration](../sd/ENV.md)

### Infrastructure-only Compose

Run this optional stack from the repository root. The commands use the `sd-infra` Compose project and the `sd-infra_sd` Docker network.

1. Install and start Docker Desktop with Linux containers, or start Docker Engine with the Compose plugin. Confirm access with `docker version` and `docker compose version`.
2. Copy `.env.example` to `.env`. Replace the credential placeholders in the variables and corresponding connection strings. Use URL-safe credentials or URL-encode credentials in the connection strings. Copy the required values to each authorized worktree through your local environment.
3. Start the infrastructure. Use the first command when an existing RustFS endpoint is available. Point the S3 variables to that endpoint and check its CORS configuration. On a machine without RustFS, use the second command to include the optional service.

   ```powershell
   docker compose -p sd-infra -f docker-compose.infra.yml up -d --wait
   docker compose -p sd-infra -f docker-compose.infra.yml --profile rustfs up -d --wait
   docker compose -p sd-infra -f docker-compose.infra.yml ps
   ```

4. Build the frozen local package and the backend, then initialize the RustFS bucket. The initializer leaves an existing bucket in place.

   ```powershell
   npm --prefix shared ci
   npm --prefix shared run build
   npm --prefix backend ci
   npm --prefix backend run build
   npm --prefix backend run infra:init
   ```

5. Start the API with `npm --prefix backend start` and the worker in a second terminal with `npm --prefix backend run start:worker`. Run the infrastructure suite with `npm --prefix backend run test:infra` and the production process smoke with `npm --prefix backend run test:production`.

| Service | Container | Default loopback port | Health check |
| --- | --- | --- | --- |
| MongoDB | `sd-infra-mongo-1` | 27019 | Authenticated connection and writable replica-set primary |
| Redis | `sd-infra-redis-1` | 6382 | Authenticated `PING` |
| RustFS S3 and console | `sd-infra-rustfs-1` | 9010 and 9011 | S3 `/health` response |
| Scan To Design API | Runs locally with Node | 4100 | `GET /api/v1/scan-design/projects` |

The Compose configuration pins the images and gives each service a persistent named volume. MongoDB initializes the authenticated single-node `sd-rs` replica set on first boot and persists its internal key. Host processes connect with `directConnection=true` because the MongoDB member address uses the container's internal port. The API uses MongoDB transactions, so a replacement MongoDB endpoint must also provide transaction support. Redis uses AOF persistence and `noeviction` for BullMQ.

RustFS uses the explicit origins in `CORS_ORIGIN` for this stack. On an existing RustFS instance, configure those origins on the S3 API and allow browser PUT requests with `Content-Type` and GET requests for signed underlays and source downloads. `S3_BROWSER_ENDPOINT` is the endpoint the browser resolves. It can differ from the endpoint used by Node. [RustFS CORS configuration](https://docs.rustfs.com/en/administration/cors)

## Agent isolation

Use the same values in the API and its corresponding worker. Reuse the running stack with separate logical namespaces.

| Context | Database | Redis queue prefix | S3 object prefix |
| --- | --- | --- | --- |
| Development | `sd_dev` | `sd` | `dev` |
| Agent 1 local run | `sd_agent1` | `sd-agent1` | `agent1` |
| Agent 2 local run | `sd_agent2` | `sd-agent2` | `agent2` |
| Agent 5 local run | `sd_agent5` | `sd-agent5` | `agent5` |
| Backend integration suite | Automatically generated `sd_test_<uuid>` | Automatically generated `sd-test-<uuid>` | Automatically generated `sd-test-<uuid>` |

The integration suite creates isolated records and queue keys. It deletes only its temporary S3 smoke-test object and staging objects handled by the API. Use separate test environments for storage and data retention experiments.
