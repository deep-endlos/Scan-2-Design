# NestLIKE website integration

The customer site (`endlos-furniture-std-react`, Next.js) and the Studio (this repo) share one NestLIKE login.

```text
Browser ── login ──► NestLIKE API (localhost:7000, sets the accessToken cookie)
   │
   ├─ site  (localhost:3002)  lists projects:  GET  {STUDIO}/api/v1/scan-design/projects   (cookie)
   │                           cards link to:   {STUDIO}/scan-design?start=draw|upload|scan&name=...
   └─ Studio (localhost:8080) create, edit, design: verifies the cookie against NestLIKE /api/auth/me
```

The site no longer keeps projects in browser storage. Rename and delete happen inside the Studio.

## Configure

Studio (root `.env` next to `compose.yaml`):

```sh
# Verify sessions with the NestLIKE API instead of local accounts.
NESTLIKE_AUTH_ORIGIN=http://host.docker.internal:7000
VITE_SD_NESTLIKE_AUTH_ORIGIN=http://localhost:7000
VITE_SD_NESTLIKE_LOGIN_URL=http://localhost:3002
# Let the site call the API with cookies.
CORS_ORIGIN=http://localhost:8080,http://127.0.0.1:8080,http://localhost:3002
```

Then rebuild: `docker compose up -d --build`. `VITE_*` values are baked into the web image at build time. Local accounts (`AUTH_JWT_SECRET`) and `NESTLIKE_AUTH_ORIGIN` cannot be mixed.

Website (`endlos-furniture-std-react/.env.local`):

```sh
NEXT_PUBLIC_API_BASE_URL=http://localhost:7000
NEXT_PUBLIC_SD_URL=http://localhost:8080
```

Run it with `npm run dev` (port 3002).

## Notes

- Browser cookies are shared across ports on `localhost`, so use `localhost` for all three, not a mix with `127.0.0.1`. In production use sibling subdomains and set the cookie domain on the NestLIKE API.
- A user must have completed Scan To Design verification (`s2dVerified`) in NestLIKE. Otherwise the API answers 403 and the site tells the user to finish verification.
- Projects created in the old local-only dashboard were stored in browser storage and are not migrated.
