# Scanner app API reference

Everything the iOS app calls. Screens and flow are in [the handoff sheet](../../../SCANNER_PAIRING_AND_HANDOFF.md).

| File | Use |
|---|---|
| [ScannerModels.swift](ScannerModels.swift) | `Codable` types for every body below. Drag into Xcode |
| [Postman collection](nestlike-scanner.postman_collection.json) | Import into Postman. Every request uses `{{BASE_URL}}` and runs in order |
| [sample-captured-room.json](sample-captured-room.json) | A made-up 4 × 3 m room, to build upload without LiDAR |

## 1. `{{BASE_URL}}`

The server origin, with no trailing slash and no path.

| Setup | `BASE_URL` |
|---|---|
| Stack on your Mac, iOS simulator | `http://127.0.0.1:8080` |
| Physical iPhone, through ngrok | `https://<domain>.ngrok-free.dev` |

Upload URLs use the server's `SD_PUBLIC_ORIGIN` (default `http://127.0.0.1:8080`), which the device must be able to reach: through ngrok, set it to the same value as `BASE_URL`. For plain local `http`, add `NSAllowsLocalNetworking` under App Transport Security in debug builds.

Put it in an `.xcconfig` per build configuration and read it through `Info.plist`. In `.xcconfig`, write `https:/$()/host`, because `//` starts a comment.

### Run a server

In the repository, copy `.env.compose.example` to `.env.compose`, fill in the empty values and add:

```ini
AUTH_JWT_SECRET=<32 or more random characters>
AUTH_CODE_DELIVERY=console
AUTH_COOKIE_SECURE=false
SCANNER_HANDOFF_ORIGIN=https://scanner.example.invalid
```

```bash
docker compose --env-file .env.compose -f compose.yaml -f compose.auth.yaml up -d --build --wait
```

For a physical iPhone, follow section 8 of the handoff sheet.

### Make a test account

1. Open `http://localhost:8080` and enter an email.
2. Read the code with `docker compose -p scan-design logs api | grep auth.development_code` (use your project name if it differs).
3. Enter it, then the second verification code from the same log.
4. Choose **Set app password**.
5. Create a project. Leave it without a layout.

### Without an iPhone Pro

The simulator has no LiDAR or camera. Upload `sample-captured-room.json` in place of a capture, and add a debug-only "Paste pairing link" field in place of the QR reader.

## 2. Conventions

- Bodies are JSON. Send `Content-Type: application/json`.
- Send `Authorization: Bearer {{accessToken}}` on every call except sign-in, QR sign-in when signed out, refresh, sign out and the upload `PUT`.
- **Never send an `Origin` header.** `URLSession` does not.
- `scanId` is a UUID **you create**, lowercase: `UUID().uuidString.lowercased()`. Other IDs are opaque strings.
- Timestamps look like `2026-12-18T11:30:00.000Z`. Swift's `.iso8601` decoding strategy rejects the fraction, so the models keep them as `String`.
- Ignore unknown response fields. Request bodies must contain **only** the fields shown.

Every error has this shape, and responses from `/api/v1/scan-design` carry an `X-Request-Id` header:

```json
{ "error": { "code": "PAIRING_EXPIRED", "message": "This pairing code expired. Create a new one.", "details": {} } }
```

`details` is optional and varies. For 401 it holds `authCode`: `INVALID_CREDENTIALS`, `TOKEN_EXPIRED`, `MISSING_ACCESS_TOKEN`, `INVALID_TOKEN`, `INVALID_SESSION` or `INVALID_REFRESH`.

## 3. Endpoints

| # | Method and URL | Request model | Success | Response model |
|---|---|---|---|---|
| 1 | `GET {{BASE_URL}}/health/ready` | | 200 | empty |
| 2 | `POST {{BASE_URL}}/api/user/login` | `Login` | 200 | `Session` |
| 3 | `POST {{BASE_URL}}/api/auth/pairing/redeem` | `Redeem` | 200 | `Paired` |
| 4 | `GET {{BASE_URL}}/api/auth/me` | | 200 | `Me` |
| 5 | `POST {{BASE_URL}}/api/auth/refresh` | `Refresh` | 200 | `Session` |
| 6 | `POST {{BASE_URL}}/api/auth/refresh/logout` | `Refresh` | 200 | `Done` |
| 7 | `GET {{BASE_URL}}/api/v1/scan-design/projects?layout=none&page=1&pageSize=20` | | 200 | `ProjectList` |
| 8 | `GET {{BASE_URL}}/api/v1/scan-design/projects/{projectId}` | | 200 | `Project` |
| 9 | `GET {{BASE_URL}}/api/v1/scan-design/projects/{projectId}/scan-readiness` | | 200 | `ScanReadiness` |
| 10 | `POST {{BASE_URL}}/api/v1/scan-design/projects/{projectId}/scans/{scanId}/intent` | `Intent` | 200 | `ScanStatus` |
| 11 | `POST {{BASE_URL}}/api/v1/scan-design/projects/{projectId}/scans/{scanId}/assets/presign` | `AssetRequest` | 201 | `Upload` |
| 12 | `PUT {uploadUrl}` | the file bytes | 200 | empty |
| 13 | `POST {{BASE_URL}}/api/v1/scan-design/projects/{projectId}/scans/{scanId}/assets/{assetId}/complete` | `{}` | 200 | `Verified` |
| 14 | `POST {{BASE_URL}}/api/v1/scan-design/projects/{projectId}/scans/{scanId}/ingest-native` | `Ingest` | 202 | `Accepted` |
| 15 | `GET {{BASE_URL}}/api/v1/scan-design/projects/{projectId}/scans/{scanId}` | | 200 | `ScanStatus` |
| 16 | `POST {{BASE_URL}}/api/v1/scan-design/projects/{projectId}/scans/{scanId}/cancel` | `{}` | 200 | `ScanStatus` |

## 4. Schemas

A `?` marks a field that may be absent.

### Sign in (2, 4, 5, 6)

```text
Login    { email: string, password: string (1-1024), client: "scanner" }
Refresh  { client: "scanner", refreshToken: string }
Session  { user: User, accessToken: string, refreshToken: string }
Me       { user: User, s2dChallenge: { pending: bool, expiresAt?: timestamp } }
Done     { success: true }
User     { _id: string, name?: string, email?: string, phone?: string, imageURL?: string,
           status: string, isEmailVerified: bool, isPhoneVerified: bool,
           isPasswordSet?: bool, s2dVerified: bool }
```

```json
{ "email": "asha.raman@example.com", "password": "your app password", "client": "scanner" }
```

- Access token: 15 minutes. Refresh token: 7 days, **single use**. Refresh one at a time and save the new pair first.
- `user.s2dVerified` false: tell the user to finish verification on the web, and discard the session.
- Errors: 401 `AUTH_REQUIRED`, 429 `RATE_LIMITED`. Sign-in, refresh and redeem allow 10 calls a minute.

### QR sign-in (3)

The QR code holds `https://<handoff-host>/pair#code=<43 characters>`. [Validate it](../../../SCANNER_PAIRING_AND_HANDOFF.md#33-validating-it-app), then send only the code.

```text
Redeem   { code: string (43 characters of A-Z a-z 0-9 _ -) }
Paired   { projectId: string, user?: User, accessToken?: string, refreshToken?: string }
```

Signed out, send no `Authorization`: the response includes a session. Signed in, **send the Bearer token**: the response is `{projectId}` only.

| Status and code | Show |
|---|---|
| 403 `PAIRING_ACCOUNT_MISMATCH` | Different account screen. The code stays usable |
| 401 `AUTH_REQUIRED` | Refresh; if that fails, drop the session and redeem without a token |
| 404 `PAIRING_NOT_FOUND` | Create a new code on the web |
| 409 `PAIRING_REPLAY` | Code already used |
| 410 `PAIRING_EXPIRED` | Code expired (5 minutes) |
| 404 `PROJECT_NOT_FOUND` | Project not available |

### Projects (7, 8, 9)

```text
ProjectList    { items: [Project], page: int, pageSize: int, total: int }
Project        { id: string, name: string,
                 propertyType: "apartment" | "villa" | "bungalow" | "office",
                 source: "upload" | "scan" | "draw",
                 status: "draft" | "source_uploaded" | "processing" | "source_review" |
                         "layout_review" | "model_review" | "validation_failed" | "ready_for_design",
                 createdAt: timestamp, updatedAt: timestamp }
ScanReadiness  { expectedRevision: string, replacementRequired: bool,
                 existingArchitecture: bool, existingDesign: bool, activeProcessing: bool }
```

`layout=none` lists only projects the app may scan. `pageSize` is at most 100. If `replacementRequired` is true (an old QR code), show "This project already has a layout" and stop.

### Scan and upload (10 to 16)

```text
Intent        { expectedRevision: string, confirmReplacement: false }
AssetRequest  { kind: "captured_structure_json", mediaType: "application/json",
                byteLength: int (1 to 52428800), sha256: string (64 lowercase hex) }
Upload        { assetId: string, uploadUrl: url, headers: { string: string }, expiresAt: timestamp }
Verified      { assetId: string, status: "verified" }
Ingest        { assetId: string, autoPublish: true }
Accepted      { projectId: string, scanId: string, sourceId: string, jobId: string }
ScanStatus    { projectId: string, scanId: string, expectedRevision: string,
                status: "capturing" | "queued" | "processing" | "candidate_ready" | "published" |
                        "failed" | "cancelled" | "expired" | "conflict",
                expiresAt: timestamp, sourceId?: string, jobId?: string, progress?: int,
                error?: { code, message, details? }, retryable?: bool,
                candidate?: object, publication?: object }
```

```json
{ "expectedRevision": "<from scan-readiness>", "confirmReplacement": false }
```

- Call intent **before** capture. It holds the project for 4 hours.
- `PUT uploadUrl` with only the returned `headers` and the exact bytes you hashed. No `Authorization`. Start within 120 seconds, or presign again.
- **The app is finished at the 202 from `ingest-native`.** The server publishes. Endpoint 15 is only for resuming after a restart.
- What the capture file must contain: handoff sheet, section 5.3. Encode `CapturedStructure` with `JSONEncoder`, unchanged.

| Status and code | Do |
|---|---|
| 409 `VERSION_CONFLICT` | Read scan-readiness again, retry |
| 409 `REPLACEMENT_CONFIRMATION_REQUIRED` | The project already has a layout |
| 409 `SCAN_STATE_CONFLICT` | With `details.liveScanId`: offer to discard that scan (endpoint 16), then retry |
| 409 `SCAN_ID_CONFLICT` | Use a new `scanId` |
| 410 `SCAN_EXPIRED` | Call intent again |
| 413, 415, 422 | The file was refused: show the message |
| 500, 503 | Retry the same request after a short wait |

## 5. Try it in Postman

1. Import the collection. In its **Variables** tab set `BASE_URL`, `EMAIL` and `PASSWORD`.
2. Run folders 1 to 3 in order. Tokens and IDs are saved for you.
3. For folder 5, open the browser's developer tools on the Network tab, choose Scan on a web project, copy `code` from the `scanner-pairing` response into `pairingCode`, and run it within 5 minutes. The same value works in your app's "Paste pairing link" field.
