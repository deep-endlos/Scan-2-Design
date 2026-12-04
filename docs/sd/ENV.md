# Backend environment

Copy the root `.env.example` to `.env` and populate it with local values. The API, worker, bucket initializer and backend integration tests load this file. Existing process environment variables take precedence.

| Variable | Purpose |
| --- | --- |
| `MONGODB_URI` | MongoDB connection including database name. Use a replica set and `directConnection=true` for the supplied Compose service. |
| `REDIS_URL` | Redis URL, including credentials when required. |
| `REDIS_QUEUE_PREFIX` | BullMQ and project event namespace. Defaults to `sd`. |
| `S3_ENDPOINT` | RustFS endpoint reachable by backend and worker. |
| `S3_BROWSER_ENDPOINT` | Endpoint used in signed browser URLs. Defaults to `S3_ENDPOINT`. |
| `S3_REGION` | AWS signing region. Defaults to `us-east-1`. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Server-side RustFS credentials. |
| `S3_BUCKET` | Application bucket. Run `npm --prefix backend run infra:init` to create it if needed. |
| `S3_FORCE_PATH_STYLE` | Use `true` for the supplied loopback RustFS endpoints. |
| `S3_OBJECT_PREFIX` | Object namespace within the bucket. Defaults to `dev`. |
| `API_PORT` | API port. Defaults to 4100. The bind address is `127.0.0.1`. |
| `CORS_ORIGIN` | Comma-separated exact frontend origins, including scheme and any port. |
| `MAX_UPLOAD_BYTES` | Upload size limit in bytes, configurable up to 50 MiB and defaulting to 50 MiB. |
| `MAX_DXF_ENTITIES` | Maximum number of ASCII DXF entities the worker accepts. Defaults to 500,000. |
| `MAX_PDF_PAGES` | Maximum number of pages the worker accepts in a PDF. Defaults to 20. |
| `PRESIGN_TTL_SECONDS` | Signed upload and download lifetime. Defaults to 120 seconds and accepts up to 600 seconds. |
| `UPLOAD_RATE_LIMIT_PER_MINUTE` | Shared per-process limit for presign and complete calls. Defaults to 30 requests per minute. |

Compose also reads `MONGO_PORT`, `MONGO_USER`, `MONGO_PASSWORD`, `REDIS_PORT`, `REDIS_PASSWORD`, `S3_PORT`, and `S3_CONSOLE_PORT`. Update the corresponding connection URLs if a port or password changes. [Infrastructure setup](../INFRASTRUCTURE.md)
