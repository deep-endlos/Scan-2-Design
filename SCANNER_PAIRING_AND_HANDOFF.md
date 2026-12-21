# Scanner pairing and handoff

**v3 · 18 December 2026** · Checked against the code in this repository. Companions: [integration contract](ROOMPLAN_INTEGRATION_CONTRACT.md), [OpenAPI](roomplan-api.openapi.yaml), [design tool prompt](docs/sd/SCANNER_DESIGN_PROMPT.md).

**Building the app?** The [API reference](docs/sd/scanner-api/README.md) has every URL as `{{BASE_URL}}/…`, all schemas, Swift models, a Postman collection and a sample capture.

This is the build sheet for the iPhone/iPad scanner app: screens, sign-in, QR deep link, API calls and how to test over an ngrok tunnel.

## 0. Start here

1. **Do this first.** Capture a real house with Apple's RoomPlan sample app, encode it with `JSONEncoder`, and import that file in the web app (Scan → "Import a scan file"). The server's reading of Apple's export has only been tested with made-up data. If it is rejected, fix the [adapter](backend/src/scan/captured-room.ts) before building upload screens.
2. Run the stack with [compose.auth.yaml](compose.auth.yaml). Redemption and scanning exist only with local accounts.
3. Sign in (email and password, or a QR code) and use `Authorization: Bearer <accessToken>` for every API call.
4. Read the QR code **inside the app**. That needs no Apple entitlement. Add Universal Links afterwards.
5. Upload Apple's export unchanged and call `ingest-native` with `autoPublish: true`. That ends the app's job: the server publishes and the web shows the result. No DTO mapping in Swift is needed.
6. Run [the scanner simulator](scripts/scanner-tunnel-smoke.mjs) to see every request succeed before writing Swift.

### What is built

| Area | State |
|---|---|
| Accounts, password sign-in, setting a password on the web, refresh | Built |
| Pairing code issue, QR display, one-time redemption that signs the app in | Built |
| Readiness, intent, upload, processing, automatic publish of phone scans | Built |
| Web: QR dialog with scan status, "Open Scanner" link, scan file import, `/pair` fallback | Built |
| Apple association file and tunnel policy | Built, set `SD_IOS_APP_ID` to enable |
| Swift app | **Not started** |
| Real RoomPlan export, real device, real ngrok tunnel | **Not yet verified** |

## 1. Overview

**The app only captures and uploads.** It shows no floor plan, scan result or project preview. Checking and editing happen on the web.

### 1.1 Two entry points

The app must offer both. Neither depends on the other.

| Entry | For | Path |
|---|---|---|
| **Native sign-in** | Opening the app directly | Email and password → projects without a layout → pick one → scan |
| **QR code** | Coming from the web project | Scan code → signed in → that project → scan |

A QR code signs the **whole app** in to the account that created it, with no password asked. If the app is already signed in to that account, it only opens the project. If it is signed in to another account, the code is refused and left unused.

```mermaid
flowchart TD
    L([Launch]) --> S{Session in Keychain?}
    S -- no --> W[Welcome:<br/>Sign in / Scan QR code]
    S -- yes --> H[Projects without a layout]
    W -- Sign in --> A[Email and password]
    W -- Scan QR code --> Q[QR reader]
    A --> H
    H -- Scan QR code, hidden when the list is empty --> Q
    Q --> R{Redeem}
    R -- signed out: now signed in --> D[Project]
    R -- same account --> D
    R -- another account --> X[Different account]
    H -- pick a project --> D
    D --> C([Capture, upload])
    C --> E([Scan uploaded: continue on the web])
```

### 1.2 Sequence

```mermaid
sequenceDiagram
    participant W as Web app (desktop)
    participant S as S2D API
    participant A as Scanner app (iOS)
    participant O as Object storage
    alt Entry 1: native sign-in
        A->>S: POST /api/user/login
        A->>S: GET /projects?layout=none
        Note over A: user picks a project
    else Entry 2: QR code
        W->>S: POST /projects/{id}/scanner-pairing
        S-->>W: code, handoffUrl, expiresAt
        Note over W: shows handoffUrl as a QR code
        Note over A: reads the QR code
        A->>S: POST /api/auth/pairing/redeem {code}
        S-->>A: projectId, plus a session if the app was signed out
    end
    A->>S: GET scan-readiness
    A->>S: POST scans/{scanId}/intent
    Note over A: RoomPlan capture, all rooms in one session
    A->>S: POST assets/presign
    A->>O: PUT capture bytes (signed URL)
    A->>S: POST assets/{assetId}/complete
    A->>S: POST ingest-native {autoPublish: true}
    Note over A: "Scan uploaded". The app is finished
    Note over S: worker builds the plan and publishes it
    W->>S: GET scans/latest (while the Scan panel is open)
    S-->>W: status.changed event, project reloads
```

Terms: a **pairing code** is the one-time secret in the QR code. A **scan** is one capture, identified by a UUID the app creates.

## 2. Authentication

### 2.1 Which mode

| Mode | Enabled by | Scanner app support |
|---|---|---|
| Local accounts | `AUTH_JWT_SECRET` ([local auth](backend/src/api/local-auth.ts)) | Full. **Use this.** |
| Delegated NestLIKE session | `NESTLIKE_AUTH_ORIGIN` ([adapter](backend/src/api/nestlike-auth.ts), [overlay](compose.nestlike.yaml)) | Issues pairing codes only. No app sign-in, no scan upload. |
| Neither | | Local prototype without sign-in. **Never expose it through a tunnel.** |

Local accounts use NestLIKE's `User`, `AuthSession` and `S2dOtpChallenge` [schemas](backend/src/repositories/account-models.ts) and collection names, in this service's own database. They are **separate from real NestLIKE accounts**.

### 2.2 App requests

The app signs in with **email and password only**, on its own screen. It never asks for a one-time code. Sign in with Apple and social logins are not supported by this service.

Send **no `Origin` header** (URLSession sends none). With an `Origin`, these calls are refused with 403. Tokens come back in the JSON body. These routes are at the server root, not under `/api/v1/scan-design`.

| Step | Request | Response |
|---|---|---|
| Sign in | `POST /api/user/login` `{"email":...,"password":...,"client":"scanner"}` | 200 session |
| Sign in by QR | `POST /api/auth/pairing/redeem` `{"code":...}` (section 3.4) | 200 `{projectId}` plus a session |
| Who am I | `GET /api/auth/me` | 200 `{user, s2dChallenge}` |
| Renew | `POST /api/auth/refresh` `{"client":"scanner","refreshToken":...}` | 200 session |
| Sign out | `POST /api/auth/refresh/logout` `{"client":"scanner","refreshToken":...}` | 200 `{success:true}` |

A session:

```json
{
  "user": { "_id": "665f...", "email": "a@example.com", "status": "active",
            "isEmailVerified": true, "isPasswordSet": true, "s2dVerified": true },
  "accessToken": "eyJhbGciOiJIUzI1NiJ9...",
  "refreshToken": "kQ3m..."
}
```

Rules the app must follow:

- **Passwords are set on the web.** Accounts created with an emailed code have none until the user chooses "Set app password" (`POST /api/user/set-password`, browser only, 8 to 72 characters). Only a first password can be set; there is no change or reset.
- **`user.s2dVerified` false** after sign-in: show "Finish verifying your account on the web, then sign in." and discard the session.
- **Access token** lasts 15 minutes. **Refresh token** lasts 7 days and **works once**. Reusing one revokes the whole session, so allow only one refresh at a time and save the new pair before using it.
- **On 401,** read `error.details.authCode`. `INVALID_CREDENTIALS`: wrong email or password, show it on the form. `TOKEN_EXPIRED` or `MISSING_ACCESS_TOKEN`: refresh once and retry. Anything else, or a failed refresh: sign out locally.
- **Limit:** 10 sign-in requests a minute per email, then 429.
- **Storage:** keep both tokens in Keychain (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`). Never log them.

### 2.3 Web code delivery

The web app still signs in with an emailed or texted code. `AUTH_CODE_DELIVERY=provider` sends by SMTP or MSG91 (Indian mobile numbers). `console` writes the code to the API log and is refused at startup if any `CORS_ORIGIN` is not localhost:

```bash
docker logs <api-container> 2>&1 | grep auth.development_code
```

## 3. QR code and deep link

### 3.1 Link format

```
https://<handoff-host>/pair#code=<43 characters, A-Z a-z 0-9 _ ->
```

The QR code holds exactly this string. It carries no tokens, project data or storage URLs. The code is in the fragment, so it never reaches server logs.

| Property | Value |
|---|---|
| Lifetime | 5 minutes |
| Uses | One |
| Bound to | The account and project that created it |
| Replaced by | A newer code for the same account, project and channel |
| Channels | `qr` (desktop) and `universal_link` (iOS browser button); identical redemption |
| Grants | A full session for that account, when redeemed by a signed-out app |
| Issue limit | One per 2 seconds per project and channel; 60 a minute per network |

### 3.2 Creating it (web, already built)

`POST /api/v1/scan-design/projects/{projectId}/scanner-pairing` `{"channel":"qr"}` → 201 `{code, handoffUrl, expiresAt}`. Needs a signed-in owner and `SCANNER_HANDOFF_ORIGIN` (an exact HTTPS origin), else 503.

### 3.3 Validating it (app)

Accept a link only when all of these hold. Otherwise show "This isn't a NestLIKE scanner code" and keep scanning.

```swift
func pairingCode(from url: URL, handoffHost: String) -> String? {
    guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
          parts.scheme == "https", parts.host == handoffHost, parts.port == nil,
          parts.user == nil, parts.password == nil,
          parts.path == "/pair", parts.query == nil,
          let fragment = parts.fragment,
          fragment.wholeMatch(of: /code=[A-Za-z0-9_-]{43}/) != nil
    else { return nil }
    return String(fragment.dropFirst("code=".count))
}
```

Never redeem just because a link was previewed. Redeem only when the user scans it or opens it.

### 3.4 Redeeming it

`POST /api/auth/pairing/redeem`, no `Origin`. **If the app has a session, always send its Bearer token** (refreshing first if needed). That is what lets the server refuse another account's code.

```json
{ "code": "Zr8…43 characters…" }
```

200 when the app was signed out (store the tokens, open the project):

```json
{ "projectId": "7c1e…", "user": { … }, "accessToken": "…", "refreshToken": "…" }
```

200 when the app was already signed in to the same account:

```json
{ "projectId": "7c1e…" }
```

| Result | Meaning | App shows |
|---|---|---|
| 403 `PAIRING_ACCOUNT_MISMATCH` | Signed in to another account. The code is not used up | **M17 Different account** |
| 401 `AUTH_REQUIRED` | The token sent is no longer valid | Refresh once; if that fails, discard the session and redeem again without a token |
| 404 `PAIRING_NOT_FOUND` | Unknown or replaced code | "Create a new code on the web." |
| 409 `PAIRING_REPLAY` | Already used | "This code was already used. Create a new one." |
| 410 `PAIRING_EXPIRED` | Older than 5 minutes | "Create a new code on the web." |
| 404 `PROJECT_NOT_FOUND` | Project gone | "Project not available." |
| 429 `RATE_LIMITED` | Over 10 a minute | Wait, then retry |

Then `GET …/projects/{projectId}/scan-readiness`. If `replacementRequired` is true the project already has a layout: show "This project already has a layout. Open it on the web." This only happens with an old code, as the web offers no QR code for such projects.

**Security:** an unused code is a sign-in credential. Anyone who photographs it and redeems it within 5 minutes gets a session on that account. A link sent to someone else would also sign **their** app in to the sender's account. It works once and expires quickly, and the web page says not to share it.

### 3.5 In-app QR reader

Use VisionKit's `DataScannerViewController` with `.barcode(symbologies: [.qr])`. Add `NSCameraUsageDescription` (RoomPlan needs it too). Stop scanning at the first valid link so it is redeemed once.

The reader opens from the welcome screen and from the project list.

### 3.6 Universal Links (iOS Camera and the web button)

1. In Xcode add **Associated Domains**: `applinks:<handoff-host>`. This needs a paid Apple Developer team ([Apple's capability list](https://developer.apple.com/help/account/reference/supported-capabilities-ios/)).
2. Set `SD_IOS_APP_ID=<TEAMID>.<bundle id>` on the server. [nginx](deploy/nginx.conf.template) then serves `/.well-known/apple-app-site-association`:
   ```json
   {"applinks":{"details":[{"appIDs":["TEAMID1234.com.example.nestlikescanner"],"components":[{"/":"/pair"}]}]}}
   ```
3. Handle the link:
   ```swift
   RootView()
       .onOpenURL { url in router.receive(url) }   // Universal Links arrive here
   ```
   `receive` runs `pairingCode(from:)`. Then redeem as in 3.4. Never write the code to disk.
4. During development append `?mode=developer` to the entitlement and turn on Settings → Developer → Associated Domains Development, so the device fetches the file from your server instead of Apple's cache. Remove it before App Store submission.

If the app is not installed, `/pair` shows the [fallback page](frontend/src/pages/ScannerFallback.tsx): it removes the code from the address bar, offers the App Store link (`VITE_SD_SCANNER_APP_STORE_URL`) and returns to projects. It is served with `no-store` and `no-referrer`. A link tapped on the same domain in Safari stays in Safari, so production must use a handoff host different from the web app's host.

## 4. Screens

### 4.1 Web (built)

| # | Screen | Content and actions | API | States |
|---|---|---|---|---|
| W1 | Sign in ([AccountGate](frontend/src/pages/AccountGate.tsx)) | Email or mobile → code, or password. First visit: one verification code | `/api/user/*`, `/api/auth/s2d/*` | Error banner |
| W2 | Set app password (same file) | "Set app password" in the account bar, only for an email account without one | `set-password` | Error banner |
| W3 | Projects ([Dashboard](frontend/src/pages/Dashboard.tsx)) | Cards with status badge | `GET/POST /projects` | Loading, empty, error |
| W4 | New project layout ([DraftLayoutChoice](frontend/src/flow/DraftLayoutChoice.tsx)) | "Create your layout": Draw, Upload, **Scan** | | |
| W5 | Scan your house ([ScannerHandoff](frontend/src/flow/ScannerHandoff.tsx)) | Desktop: 256 px QR and countdown. iOS browser: "Open Scanner". "Generate new invitation". Phone scan status | `POST scanner-pairing`, `GET scans/latest` every 3 s | Preparing, ready, expired, error; "Scan received"; "Your last phone scan couldn't be used" |
| W5a | Import a scan file ([ScanImport](frontend/src/flow/ScanImport.tsx)) | Also the only scan option for a project that already has a layout (with replacement consent) | Scan routes, including `publish` | Working, review, failed, done |
| W6 | `/pair` | "Open the NestLIKE scanner", "Get the scanner", "Return to projects" | None | |
| W7 | Project review ([ProjectPage](frontend/src/pages/ProjectPage.tsx)) | After a phone scan: 2D layout → "Run layout validation" → "Generate 3D model" → label rooms → final validation → Design Studio | floorplan, validate, transitions | `layout_review` → `model_review` → `ready_for_design` |

### 4.2 Scanner app (to build)

The app lists projects without a layout, captures and uploads. Paths below are under `/api/v1/scan-design` unless they start with `/api/`. Numbers match the design prototype.

| # | Screen | Content | Primary action | API | Other states → next |
|---|---|---|---|---|---|
| M1 | Welcome (signed out) | Logo, one line about scanning. With a saved session, show a spinner and go straight to M5 | **"Sign in"**; "Scan QR code" | `GET /api/auth/me` (refresh if needed) | → M2 or M6 |
| M2 | Sign in | Email, password. "No password yet? Set one on the NestLIKE website." | "Sign in" | `login` | Wrong email or password inline; unverified account message; success → M5 |
| M5 | Projects | **Only projects without a layout.** Name, type, updated date | Tap → M8; "Scan QR code" → M6 | `GET /projects?layout=none` | **Empty:** "No projects to scan. Only projects that don't have a layout yet are shown here. Create one on the web, then refresh." with "Refresh" only, **no QR button**. Settings stays available |
| M6 | QR reader | Camera, frame, "Point at the code on your computer" | Automatic | none | Invalid code hint; camera denied → Settings link |
| M7 | Signing in / Opening project | Spinner | none | `pairing/redeem` | Errors from 3.4; success → M8 |
| M8 | Project | Name and property type | "Start scan" | `GET /projects/{id}`, `GET …/scan-readiness`, `POST …/intent` | No LiDAR: disabled with reason; already has a layout: M8a |
| M10 | Before you start | Good light, open internal doors, walk slowly, keep the app open | "Begin" | none | |
| M11 | Capturing | RoomPlan view | **"Finish"**; "Next room" | none | "Next room" processes the room and continues in the same `ARSession`. Tracking lost: restart the whole house |
| M13 | Uploading | Progress bar, "Keep the app open" | "Cancel" | presign, PUT, complete, ingest-native | Failure: "Retry upload" (capture is saved) |
| M16 | Scan uploaded | "Continue on the web to check your plan." | "Done" | none | Delete the local capture → M5 |
| M17 | Different account | "This QR code belongs to a different account. You're signed in as {email}." | "Back to projects"; "Sign out" | `refresh/logout` | Sign out → M1 |
| M18 | Settings | Account, sign out, app version; debug builds: server URL and handoff host | "Sign out" | `refresh/logout` | → M1 |

## 5. Mobile flow and API

Base: `https://<api-host>/api/v1/scan-design`. JSON bodies. `Authorization: Bearer` on every call. Errors are `{"error":{"code","message","details?"}}` with an `X-Request-Id` header. Project, asset and candidate IDs are opaque strings; `scanId` is a **lowercase** UUID (`UUID().uuidString.lowercased()`).

```mermaid
stateDiagram-v2
    [*] --> capturing: intent
    capturing --> queued: ingest-native
    queued --> processing
    processing --> candidate_ready
    processing --> failed
    candidate_ready --> published: server, for autoPublish
    candidate_ready --> failed: publish refused
    capturing --> cancelled: cancel
    candidate_ready --> cancelled: cancel
    capturing --> expired: 4 hours
    capturing --> conflict: project changed
    candidate_ready --> conflict: project changed
```

### 5.1 Projects

`GET /projects?layout=none&page=1&pageSize=20` (maximum 100) → `{items, page, pageSize, total}`, newest first. `layout=none` leaves out every project that already has a source or floor plan. Each item: `id, name, propertyType, source, status, createdAt, updatedAt`, plus optional fields. Ignore unknown fields.

### 5.2 Readiness and intent

`GET /projects/{projectId}/scan-readiness`:

```json
{ "expectedRevision": "9f2c…", "replacementRequired": false,
  "existingArchitecture": false, "existingDesign": false, "activeProcessing": false }
```

`POST /projects/{projectId}/scans/{scanId}/intent` before capture. The app always sends `confirmReplacement: false`, so it can never replace a layout:

```json
{ "expectedRevision": "9f2c…", "confirmReplacement": false }
```

200 returns the scan status (`status: "capturing"`, `expiresAt` four hours ahead). Repeating it with the same `scanId` renews the expiry.

### 5.3 Upload

`POST /projects/{projectId}/scans/{scanId}/assets/presign`:

```json
{ "kind": "captured_structure_json", "mediaType": "application/json",
  "byteLength": 48213, "sha256": "3a7bd3…64 hex" }
```

201 `{assetId, uploadUrl, headers, expiresAt}`. Then:

1. `PUT uploadUrl` with **only** the returned headers and the exact bytes. No `Authorization` header. Start within 120 seconds; presign again for a fresh URL.
2. `POST …/assets/{assetId}/complete` `{}` → `{assetId, status:"verified"}`.
3. `POST …/ingest-native` `{"assetId":"asset_…","autoPublish":true}` → 202 `{projectId, scanId, sourceId, jobId}`. **The app is done at this 202.**

Optional assets use the same presign and complete steps: `usdz` (`model/vnd.usdz+zip`, 50 MB) and `thumbnail` (PNG or JPEG, 5 MB). The capture JSON limit is 50 MB. Repeating any step with identical content is safe.

**What the server reads from Apple's export:** `walls` (required, at least one), `doors`, `windows`, `openings`, `floors`, `objects`, `sections`, `rooms`, each entity with `identifier`, `category`, `dimensions`, a 16-number column-major `transform`, and optionally `parentIdentifier`, `polygonCorners`, `confidence`, `story`. Metres, Apple axes, unchanged. Curved walls are refused. To send the mapped DTO instead, use `POST /projects/{projectId}/scans/ingest` with `Idempotency-Key: <scanId>` and the [schema](roomplan-ingest.schema.json) ([example](roomplan-ingest.example.json)).

### 5.4 What happens after upload

The worker builds the floor plan and, because of `autoPublish`, publishes it: the project becomes `source: "scan"`, `status: "layout_review"` and leaves the app's list. Nothing is sent back to the app. If the capture cannot be used (for example a room is not closed) or the project changed meanwhile, the project is left unchanged and the web's Scan panel says why.

The web reads this with `GET /projects/{projectId}/scans/latest` → `{"scan": <scan status> | null}`. Wall thickness (150 mm) and ceiling height are applied without a confirmation on the phone; the user corrects them in the web editor.

### 5.5 Resume

Save `{projectId, scanId, capture file}` in protected app storage (`.completeFileProtection`) until `ingest-native` returns 202, then delete it. With a saved file, `GET …/scans/{scanId}` on launch:

| Status | Do |
|---|---|
| `capturing` | Offer "Upload" or "Discard" (`cancel`) |
| `queued`, `processing`, `candidate_ready`, `published`, `failed` | Already uploaded: delete the file |
| `expired` | `intent` again with the same `scanId`, then upload |
| `cancelled`, `conflict` | Delete the file and scan again |

An unfinished capture cannot be resumed. If the app closes mid-house, start the house again.

### 5.6 Errors

| HTTP | Code | App action |
|---|---|---|
| 400 | `INVALID_REQUEST` | Bug: log the request ID. Check the lowercase `scanId` |
| 401 | `AUTH_REQUIRED` | Refresh or sign in |
| 403 | `FORBIDDEN` | Verification missing |
| 403 | `PAIRING_ACCOUNT_MISMATCH` | M17 |
| 404 | `PROJECT_NOT_FOUND`, `SCAN_NOT_FOUND`, `SCAN_ASSET_NOT_FOUND`, `JOB_NOT_FOUND` | Return to projects |
| 409 | `VERSION_CONFLICT` | Read readiness again and retry |
| 409 | `REPLACEMENT_CONFIRMATION_REQUIRED` | "This project already has a layout." |
| 409 | `SCAN_STATE_CONFLICT` | With `details.liveScanId`: "Discard the other scan?" → cancel it, retry. Otherwise show the message |
| 409 | `SCAN_ID_CONFLICT` | Use a new `scanId` |
| 410 | `SCAN_EXPIRED` | Renew the intent |
| 413, 415 | `FILE_TOO_LARGE`, `UNSUPPORTED_FORMAT` | Show the message |
| 422 | `INVALID_FLOORPLAN_SCHEMA`, `SCAN_ASSET_CHECKSUM_MISMATCH` | The upload was not a usable export: offer "Retry upload" or "Discard" |
| 429 | `RATE_LIMITED` | Wait `Retry-After` seconds or a minute |
| 500, 503 | `INTERNAL_ERROR`, `QUEUE_UNAVAILABLE`, `STORAGE_UNAVAILABLE` | Back off and replay the same request |

## 6. Swift reference

Illustrative, not yet compiled. Add [ScannerModels.swift](docs/sd/scanner-api/ScannerModels.swift) to the project for the request and response types. The single-flight refresh matters: two refreshes with one token sign the user out.

```swift
struct APIError: Error { let status: Int; let code: String; let message: String; let authCode: String? }

private struct Envelope: Decodable {
    struct Body: Decodable {
        struct Details: Decodable { let authCode: String? }
        let code: String; let message: String; let details: Details?
        enum Keys: String, CodingKey { case code, message, details }
        init(from decoder: Decoder) throws {          // `details` varies by error
            let c = try decoder.container(keyedBy: Keys.self)
            code = try c.decode(String.self, forKey: .code)
            message = try c.decode(String.self, forKey: .message)
            details = try? c.decode(Details.self, forKey: .details)
        }
    }
    let error: Body
}

actor ScannerAPI {
    private let origin: URL                       // https://<api-host>
    private var tokens: Tokens?                   // load from Keychain at launch
    private var refreshing: Task<Tokens, Error>?

    init(origin: URL, tokens: Tokens?) { self.origin = origin; self.tokens = tokens }

    func call<T: Decodable>(_ method: String, _ path: String, body: (any Encodable)? = nil) async throws -> T {
        let used = tokens?.accessToken
        do {
            return try await send(method, path, body: body, token: used)
        } catch let error as APIError where error.status == 401
            && ["TOKEN_EXPIRED", "MISSING_ACCESS_TOKEN"].contains(error.authCode) {
            if tokens?.accessToken == used { try await refresh() }   // else another call already did
            return try await send(method, path, body: body, token: tokens?.accessToken)
        }
    }

    // MARK: native sign-in

    var isSignedIn: Bool { tokens != nil }

    func signIn(email: String, password: String) async throws -> User {
        start(try await send("POST", "/api/user/login",
                             body: Login(email: email, password: password), token: nil))
    }
    /// Returns the project to open. Signs the app in if it was signed out.
    func redeem(_ code: String) async throws -> String {
        let path = "/api/auth/pairing/redeem", body = ["code": code]
        if tokens != nil {
            do {
                let paired: Paired = try await call("POST", path, body: body)
                return paired.projectId
            } catch let error as APIError where error.status == 401 {
                tokens = nil                      // the saved session is over
            }
        }
        let paired: Paired = try await send("POST", path, body: body, token: nil)
        if let access = paired.accessToken, let refresh = paired.refreshToken {
            tokens = Tokens(accessToken: access, refreshToken: refresh)   // save to Keychain
        }
        return paired.projectId
    }
    func signOut() async {
        if let refreshToken = tokens?.refreshToken {
            let _: Done? = try? await send("POST", "/api/auth/refresh/logout",
                body: ["client": "scanner", "refreshToken": refreshToken], token: nil)
        }
        tokens = nil                              // delete from Keychain here
    }
    private func start(_ session: Session) -> User {
        tokens = Tokens(accessToken: session.accessToken, refreshToken: session.refreshToken)
        return session.user                       // save to Keychain here
    }

    private func refresh() async throws {
        if let running = refreshing { _ = try await running.value; return }
        guard let old = tokens else { throw APIError(status: 401, code: "AUTH_REQUIRED", message: "Sign in", authCode: nil) }
        let task = Task<Tokens, Error> {
            try await send("POST", "/api/auth/refresh",
                           body: ["client": "scanner", "refreshToken": old.refreshToken], token: nil)
        }
        refreshing = task
        defer { refreshing = nil }
        do {
            tokens = try await task.value         // save to Keychain here
        } catch let error as APIError where error.status == 401 {
            tokens = nil                          // session is over: show M1
            throw error
        }
    }

    private func send<T: Decodable>(_ method: String, _ path: String,
                                    body: (any Encodable)?, token: String?) async throws -> T {
        var request = URLRequest(url: URL(string: path, relativeTo: origin)!)
        request.httpMethod = method
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as! HTTPURLResponse).statusCode
        guard (200..<300).contains(status) else {
            let body = try? JSONDecoder().decode(Envelope.self, from: data).error
            throw APIError(status: status, code: body?.code ?? "UNKNOWN",
                           message: body?.message ?? "Request failed", authCode: body?.details?.authCode)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
}
```

After sign-in, if `user.s2dVerified` is false, sign out and send the user to the web. A 401 `INVALID_CREDENTIALS` is a typing error: show it on the form.

Upload the finished capture:

```swift
import CryptoKit

func submit(_ structure: CapturedStructure, scanPath: String, api: ScannerAPI) async throws -> Accepted {
    let bytes = try JSONEncoder().encode(structure)   // keep these exact bytes for retries
    let sha = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    let upload: Upload = try await api.call("POST", "\(scanPath)/assets/presign",
                                            body: AssetRequest(byteLength: bytes.count, sha256: sha))
    var put = URLRequest(url: upload.uploadUrl)
    put.httpMethod = "PUT"
    upload.headers.forEach { put.setValue($1, forHTTPHeaderField: $0) }
    let (_, response) = try await URLSession.shared.upload(for: put, from: bytes)
    guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.cannotWriteToFile) }
    let _: Verified = try await api.call("POST", "\(scanPath)/assets/\(upload.assetId)/complete",
                                         body: [String: String]())
    return try await api.call("POST", "\(scanPath)/ingest-native", body: Ingest(assetId: upload.assetId))
}
```

Capture calls (iOS 17, one `ARSession` for the whole house, `StructureBuilder`) are in [section 2 of the contract](ROOMPLAN_INTEGRATION_CONTRACT.md). Check `RoomCaptureSession.isSupported` before offering "Start scan".

## 7. Security

- The app never replaces a layout: it lists only projects without one and sends `confirmReplacement: false`. Replacing is a web file import, with consent.
- A pairing code signs an app in to the whole account (see 3.4).
- Ownership is checked on every project route; other accounts get 404.
- Pairing codes are stored only as SHA-256 hashes. Logs record route names, not codes or geometry.
- Cookie requests need an allowed `Origin`; native calls use Bearer.
- Never put credentials in the app bundle or copy browser cookies.

## 8. Test over ngrok

The phone reaches the stack through one tunnel. The web app stays on `localhost`, so development codes keep working and only the phone's paths are public.

```mermaid
flowchart LR
    B[Desktop browser<br/>http://localhost:PORT] --> N[nginx]
    P[iPhone] -- "https://you.ngrok-free.dev" --> G[ngrok] --> N
    N --> API[API + worker]
    N --> R[object storage]
```

**You need:** Docker, ngrok 3 with your authtoken, your ngrok dev domain (dashboard → Domains), and an `.env.compose` with `AUTH_JWT_SECRET` (32+ characters) and `AUTH_CODE_DELIVERY=console`.

1. Create `.env.ngrok` (ignored by git):
   ```ini
   SD_EXTRA_SERVER_NAMES=you.ngrok-free.dev
   SD_PUBLIC_ORIGIN=https://you.ngrok-free.dev
   SCANNER_HANDOFF_ORIGIN=https://you.ngrok-free.dev
   # Optional, for Universal Links:
   SD_IOS_APP_ID=TEAMID1234.com.example.nestlikescanner
   ```
   Leave `CORS_ORIGIN` as localhost only.
2. Start the stack (add `-p <name>` if you already run it under a project name):
   ```bash
   docker compose --env-file .env.compose --env-file .env.ngrok -f compose.yaml -f compose.auth.yaml up -d --build --wait
   ```
3. Start the tunnel to the web port (`WEB_PORT`, default 8080):
   ```bash
   ngrok http 8080 --url=you.ngrok-free.dev --traffic-policy-file ngrok-policy.scanner.example.yml
   ```
   Use [this policy](ngrok-policy.scanner.example.yml), **not** `ngrok-policy.example.yml`: basic auth collides with the app's `Authorization` header.
4. Run the simulator. It does everything the app does and ends with `PASS`:
   ```bash
   node scripts/scanner-tunnel-smoke.mjs --base https://you.ngrok-free.dev --email tester@example.invalid --web http://localhost:8080 --api-container <project>-api-1
   ```
   That is the QR path. Add `--file export.json` to try a real capture. For the native sign-in path add `--direct --password <8+ characters>`.
5. Test on the phone. Build the app with server and handoff host `you.ngrok-free.dev`. Open `http://localhost:8080`, sign in, choose "Set app password" and create a project.
   - **Native sign-in:** sign in with that email and password, pick the project, scan.
   - **QR:** on the web choose Scan for a project, and read the code from the signed-out app. Repeat while signed in to the same account, and to another one.

**Universal Link test:** open the pairing link from Notes or the iOS Camera after installing the app. The web "Open Scanner" button on a phone cannot be tested this way, because the web app is not on the tunnel.

| Symptom | Cause |
|---|---|
| Every tunnel request returns 403 | `SD_EXTRA_SERVER_NAMES` missing or different from the tunnel host |
| `/scan-design` returns 404 through the tunnel | Intended: the policy blocks the web app |
| Pairing returns 503 | `SCANNER_HANDOFF_ORIGIN` or local accounts not set |
| PUT returns 403 signature error | `SD_PUBLIC_ORIGIN` differs from the tunnel URL |
| API will not start, `AUTH_CODE_DELIVERY` | A non-localhost `CORS_ORIGIN` with console delivery |
| Safari shows an ngrok warning on `/pair` | Free plan, browser `GET` only; tap "Visit". App requests are unaffected ([ngrok](https://ngrok.com/docs/faq/browser-warning)) |
| Web drawing uploads or previews fail after testing | They use `SD_PUBLIC_ORIGIN`; restart without `.env.ngrok` |
| Changed tunnel domain | Update `.env.ngrok`, restart, update the app's host and entitlement |

Stop the tunnel when you finish. While it is up, anyone with the URL can reach the sign-in routes; including password sign-in, so use a test password you use nowhere else.

## 9. Configuration

| Variable | Purpose |
|---|---|
| `AUTH_JWT_SECRET`, `AUTH_ACCESS_MINUTES`, `AUTH_REFRESH_DAYS`, `AUTH_CODE_DELIVERY`, `EMAIL_*`, `MSG91_*` | Local accounts |
| `SCANNER_HANDOFF_ORIGIN` | HTTPS origin serving `/pair`; enables pairing |
| `SD_IOS_APP_ID` | Serves the association file |
| `SD_PUBLIC_ORIGIN` | Host used in signed upload URLs |
| `SD_EXTRA_SERVER_NAMES` | Extra hosts nginx accepts |
| `VITE_SD_WEB_ORIGIN`, `VITE_SD_SCANNER_APP_STORE_URL` | Links on `/pair` (build time) |
| `NESTLIKE_AUTH_ORIGIN`, `VITE_SD_NESTLIKE_AUTH_ORIGIN`, `VITE_SD_NESTLIKE_LOGIN_URL` | Delegated mode only. It reuses the existing NestLIKE session: the server checks the `accessToken` cookie through `GET /api/auth/me`, and the existing login app is the entry point. Add the S2D origin to both CORS allowlists |

## 10. Known gaps and open decisions

| Item | Effect |
|---|---|
| Real `CapturedStructure` JSON unqualified | Highest risk; see section 0 |
| Native `identifier` is the only native/DTO consistency check | DTO path only |
| Wall faces are treated as centrelines | A room measures about one wall thickness narrower |
| Wall thickness fixed at 150 mm, ceiling height proposed from walls | Applied without a phone confirmation; edits are on the web |
| No password change or reset | Needed before release |
| Phone-only accounts | Can use the app only by QR code |
| Accounts are separate from NestLIKE | Decide on real NestLIKE native login before release |
| Delegated mode has no app sign-in | Needs a native token from NestLIKE |
| Pairing records are overwritten by the next code | No lasting audit of issue and redemption (scan actions are audited) |
| Rate limits are in memory and, behind the proxy, shared by all callers | Revisit before release |
| QR dialog shows no "paired" state until a scan arrives | Possible web improvement |
| Projects cannot be created in the app | By design |

Decisions are recorded in [ASSUMPTIONS](docs/sd/ASSUMPTIONS.md) under "Scanner backend".
