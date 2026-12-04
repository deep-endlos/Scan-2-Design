# Shared local infrastructure

Run the stack once from the backend worktree root. It uses the `sd-infra` Compose project and the `sd-infra_sd` Docker network.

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
