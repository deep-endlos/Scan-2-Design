# Swift RoomPlan and NestLIKE Scan-to-Design integration contract

**Proposed finalized product contract v1 · 18 December 2026**

This replaces the earlier single-room proposal. The deliverables define interfaces for implementation. See [OpenAPI](roomplan-api.openapi.yaml), [JSON Schema](roomplan-ingest.schema.json), [synthetic full-house example](roomplan-ingest.example.json) and [pairing and handoff](SCANNER_PAIRING_AND_HANDOFF.md).

**Superseded in this document:** app sign-in, pairing and publication. The QR code now signs the whole app in (there are no scanner grants), and the app stops after upload while the server publishes. Follow [pairing and handoff](SCANNER_PAIRING_AND_HANDOFF.md) for those.

### Web implementation status

The draft workspace now presents Draw, Upload and Scan, including same-project starter templates. The web scanner handoff renders QR codes locally and opens the project-specific Universal Link on iOS. The backend implementation reuses the existing NestLIKE GET /api/auth/me session verification and s2dVerified flag in configured authenticated mode, persists project ownership, filters list/count/detail and nested routes, and issues expiring hashed pairing invitations. The trusted-local prototype remains available for legacy unowned records. Configure the real NestLIKE and scanner origins using [SCANNER_PAIRING_AND_HANDOFF.md](SCANNER_PAIRING_AND_HANDOFF.md). With local accounts (AUTH_JWT_SECRET) the backend also implements redemption, scoped grants and the whole lifecycle in section 6; see [SCANNER_PAIRING_AND_HANDOFF.md](SCANNER_PAIRING_AND_HANDOFF.md). The Swift application and real-device qualification are still outstanding. Where the implementation differs from this proposal, docs/sd/ASSUMPTIONS.md records it under "Scanner backend".

## 1. Architecture and repository alignment

The product supports full-house capture on a single floor. The Scan flow never asks the user to choose a capture mode or room type. The web project offers Draw, Upload and Scan after creation. Existing Draw and Upload requests, templates, editors and state transitions retain their behavior. The existing dashboard creates a draft for Upload or creates a starter version for the direct Draw shortcut ([Dashboard](frontend/src/pages/Dashboard.tsx)). To present the three choices after actual project creation, call existing POST /projects with name and propertyType (omit starter). Upload proceeds with the existing draft flow. For Draw, the web-only POST /projects/{projectId}/draw/start accepts the existing starter enum rectangle or one-bedroom. It reuses the starterPlan and transactional version insertion currently performed by createProject, with a transactional draft/no-active-source/no-live-scan guard and idempotent replay using a durable starter receipt. Return the existing Project shape and route to the same editor. Keep the existing create-with-starter contract for current callers. Scan creates or opens the same project and initiates authenticated handoff; it never creates an additional project. On an existing project expose Scan as a replacement action. Desktop displays QR; compatible iOS browsers offer an Open Scanner link. The scanner lists authorized existing projects, opens project details and starts scanning. It has no drawing, CAD upload, architectural editing, catalogue or design tools.

| Area | Existing repository | Required addition |
|---|---|---|
| Projects | [Project schema](shared/src/contracts/projects.ts), [API](shared/src/contracts/api.ts), [repository](backend/src/repositories/scan-repository.ts); source enum already includes scan | Scan intent and revision fencing; source becomes scan only on publication. Configured web ownership is implemented. |
| Auth | Web integration now verifies the existing NestLIKE account cookie and s2dVerified via GET /api/auth/me and scopes projects by owner when configured | Implement native session transport, pairing redemption and scanner grants. See handoff document. |
| Sources | [Source schema](shared/src/contracts/source.ts), PDF/PNG/JPG/DXF | Add roomplan source kind and provenance; preserve native structure JSON and stable DTO. |
| Persistence | [Database](backend/src/repositories/database.ts); project-scoped MongoDB transactions, immutable versions, version sequence | Stage scan intent/candidate in existing MongoDB, add scan uniqueness, coupled project and design revision fencing. |
| Storage | [Object storage](backend/src/storage/s3.ts), [upload](backend/src/storage/upload.ts), [reclaim](backend/src/storage/reclaim.ts) | Verified stable DTO and native JSON plus optional reference assets in RustFS. |
| Jobs | [Jobs](shared/src/contracts/jobs.ts), [dispatch](backend/src/queues/dispatch.ts), [worker](backend/src/worker/source/processor.ts) | Add roomplan-ingest to sd:normalize; stage independently from active source/job pointers. |
| Model | [Canonical floorplan](shared/src/contracts/floorplan.ts), [derivation](backend/src/api/derive.ts), [geometry](shared/src/geometry), [scene](shared/src/scene) | RoomPlan adapter produces schemaVersion 1, mm, one level, stable scan provenance. |
| Design | [Catalogue route](backend/src/api/catalogue.ts), [persistence](backend/src/catalogue.ts), [Design Studio](frontend/src/studio/DesignStudio.tsx) | Preserve historical sd_design_versions keyed by projectId/versionId; new version has no inherited finishes. |

Pipeline: continuous RoomPlan capture → StructureBuilder → finalized CapturedStructure → native Codable JSON plus versioned semantic DTO → existing Express/RustFS/MongoDB → BullMQ normalization and validation → atomic active model publication → existing 2D editor, Babylon and final Design Studio gate.

## 2. Swift capture and serialization

Minimum iOS 17 on LiDAR-capable supported hardware. Verify RoomCaptureSession.isSupported and ARWorldTrackingConfiguration.isSupported and camera permission before commencing. The shared custom ARSession initializer, stop(pauseARSession:) and StructureBuilder multiroom API were introduced in iOS 17. See [RoomPlan device support](https://developer.apple.com/documentation/roomplan/roomcapturesession/issupported), [RoomBuilder](https://developer.apple.com/documentation/roomplan/roombuilder/capturedroom(from:)), [Apple WWDC23](https://developer.apple.com/videos/play/wwdc2023/10192/), [continuous capture](https://developer.apple.com/documentation/roomplan/scanning-the-rooms-of-a-single-structure), [StructureBuilder](https://developer.apple.com/documentation/roomplan/structurebuilder) and [CapturedStructure](https://developer.apple.com/documentation/roomplan/capturedstructure).

Use a single world-tracking ARSession throughout one house. Capture rooms and passages in sequence. Stop each room without pausing AR tracking, await successful room finalization, retain CapturedRoom in memory, and begin the next room using the same session. Do not reset tracking or change world origin. The user chooses Finish House, reviews the merged structure and confirms upload. Handle tracking degradation, interruption, room builder error and structure merge error explicitly. If spatial continuity cannot be established, discard the incomplete capture and restart the whole house. App termination loses incomplete capture. No persistent spatial state, partial room uploads, independent registration or manual stitching. A completed immutable upload package may persist locally for retry.

Illustrative SDK calls (integrate delegate callbacks and serialize state transitions on the app's actor):

```swift
import ARKit
import RoomPlan

let arSession = ARSession()
let config = ARWorldTrackingConfiguration()
config.worldAlignment = .gravity
arSession.run(config)
let capture = RoomCaptureSession(arSession: arSession)
let roomBuilder = RoomBuilder(options: [.beautifyObjects])
var rooms: [CapturedRoom] = []

capture.run(configuration: .init())
// Finish each space:
capture.stop(pauseARSession: false)
// In captureSession(_:didEndWith:error:), after checking error:
// let room = try await roomBuilder.capturedRoom(from: data)
// rooms.append(room)
// Only after the callback finishes, run the same capture session again.

// After finishing the final space and awaiting its callback:
let structure = try await StructureBuilder(options: []).capturedStructure(from: rooms)
let nativeBytes = try JSONEncoder().encode(structure)
arSession.pause()
```

The final code belongs in the Swift application and must compile with the selected Xcode SDK. Capture order and progress are internal; no room-type selection. Use Apple's structure-wide walls, openings, floors, objects and sections for geometry. Encode the complete original structure with JSONEncoder, preserve exact bytes and SHA-256. The DTO includes captureMethod continuous_ar_session and floorCount 1 and projects public structure-level properties into stable fields and includes the structure identifier, version, rooms and their entity membership. Apple's merged entities may have different IDs from individual rooms; preserve both original sets in native JSON. Record per-room observed entity UUIDs and map verified merged membership only where identifiable. Do not invent relationships. Optional USDZ and thumbnail are independent references. Generate USDZ using the documented throwing CapturedStructure.export(to:) API, for example using a destination named house.usdz. [Apple export](https://developer.apple.com/documentation/roomplan/capturedstructure/export(to:metadataurl:modelprovider:exportoptions:)). Apple recommends modest single-floor residential scans; qualify supported house sizes and tracking conditions on hardware.

## 3. Wire contract

The normative DTO is [roomplan-ingest.schema.json](roomplan-ingest.schema.json). It requires captureType full_house, captureMethod continuous_ar_session, floorCount 1 and a finalized structure. The capture method is a client assertion; server geometry and native consistency checks are still required. The synthetic example contains two adjoining spaces (4 × 3 m and 3 × 3 m), one 3 m shared wall, a 900 mm connecting door, one window and a sofa. Expected canonical bounds before thickness adjustment are 7000 × 3000 mm, with the shared wall at x = 4000 mm and door offset 1050 mm along that wall. The example asset ID, byte length and SHA-256 are placeholders for the real native JSON. Room membership references use original UUIDs, with mergedEntityIds listing confirmed matches to structure-level IDs and observedEntityIds preserving Apple's per-room IDs. Optional entityMappings connects a verified observedAppleId to one or more mergedAppleIds; all references must occur in the corresponding room membership arrays. Omit uncertain mappings and keep the original native data. Null story/parent and empty arrays express unavailable data. Never normalize individual room geometry again alongside merged geometry. Original CapturedStructure JSON carries the exact per-room semantics, poses and classifications.

All dimensions, polygon coordinates and translations are metres. Swift UUID.uuidString is normalized to lowercase. For fields required but nullable (parentAppleId, story, curve, polygonCorners), explicitly encode null using encodeNil when unavailable; synthesized Codable commonly omits nil optionals. Use stable category strings and map new SDK cases to unknown with original values in extensions. Four column vectors represent complete local-to-shared-frame transforms. Keep semantic classifications, confidence, source UUIDs, optional curve and polygon data, object attributes and unknown properties in extensions. Structure-level IDs must be unique across all entity arrays. All room IDs and membership references are checked, and parent relationships are validated by geometry. A complete single-space dwelling may yield one room within a full-house CapturedStructure. The API accepts only the structure workflow. Multiple distinct known story numbers or inconsistent elevations block publication. JSON Schema enforces shape; server validation enforces cross-field uniqueness, referential integrity, rigid transforms, media consistency, scope, finite numbers and spatial validity.
### 3.1 Mapping to the existing canonical model

| Scan input | Canonical output |
|---|---|
| Wall | Shared `WallNode {id,x,y}` plus `Wall {id,startNodeId,endNodeId,thicknessMm,heightMm?,loadBearing,source}`. Source kind scan, ref Apple ID, loadBearing null. |
| Door/window/open passage | `Opening {id,wallId,kind,offsetMm,widthMm,heightMm,sillHeightMm}` with respective kinds door/window/opening. Leave optional swing unset absent independent evidence. |
| Floor | Transform measured polygon and compare with interior faces of derived `Room {id,type,label,polygon,holes?,areaSqMm,boundaryWallIds}`. Existing room detection owns canonical polygon and boundaries. |
| Room section | Match location with derived room, suggest mapped existing RoomType, e.g. living, kitchen, bedroom. Unknown or unmatched types remain null and require user classification. |
| Column/beam | Existing `StructuralElement` supports rectangular or segment geometry, rotation, bottom/top elevations, status, detectedBy and numeric confidence. RoomPlan does not guarantee column/beam recognition; use structural heuristics, suggested status and user review. |
| Furniture/object | Canonical Level has no general furniture placement array. Architectural fixtures are stairs/steps/ramps/voids etc. Catalogue supports furniture asset types and current persisted design state has room/wall finishes. Preserve all object poses/bounds and attributes in source-linked evidence for future version-linked placement. |
| Curves/nonuniform walls | Canonical wall has straight endpoints, uniform height and no individual bottom elevation. Preserve source curve and polygon; approximate validated circular walls using connected chords (proposed maximum 10 mm sagitta) with stable IDs. Unsupported curved openings, ambiguous arc direction, tilted/elevated/nonuniform walls need review. |

Derive deterministic namespaced canonical IDs from scan UUID and Apple UUID plus segment index. Preserve the Apple-to-canonical mapping in immutable evidence, including one-to-many split walls and openings. Shared snapped junction nodes receive common IDs. Existing openings/rooms have no source ref field, so keep their provenance in evidence. Preserve IDs in ordinary edits as existing topology allows.

## 4. Coordinates and measurement

ARKit is right-handed with Y up and initial camera forward along negative Z. RoomPlan uses metre dimensions and translations. All entity poses are relative to the same finalized capture frame. Parent IDs express relationships; apply each entity transform exactly once. See [ARKit world tracking](https://developer.apple.com/documentation/arkit/understanding-world-tracking) and [gravity alignment](https://developer.apple.com/documentation/arkit/arconfiguration/worldalignment-swift.enum/gravity).

Serialize the four SIMD columns directly:

```swift
func wireMatrix(_ m: simd_float4x4) -> [[Float]] {
    (0..<4).map { i in
        let c = m[i]
        return [c.x, c.y, c.z, c.w]
    }
}
```

Local point (a,b,c) maps to world point W = a*C0 + b*C1 + c*C2 + C3. Direction vectors use w=0. The last column contains translation and the last row is [0,0,0,1]. Validate a finite affine rigid pose: last row tolerance 0.000001, orthonormal rotation columns and determinant +1 within 0.001. Reject scaled, reflected or non-affine transforms. Apply the full matrix to every polygon corner, bounding box corner and endpoint before projection; yaw alone loses pitch and roll.

The existing S2D editor uses plan X right, Y up, millimetres. Its screen conversion flips Y. Shared scene descriptors map plan (x,y) to Babylon (x,elevation,y) in mm, then applySceneModel converts to metres. The existing runtime creates a default left-handed Babylon scene ([runtime.ts](frontend/src/viewer3d/runtime.ts)). Use this one handedness conversion for every scan entity:

```text
Apple capture point W = (X,Y,Z) metres
Shared origin O = (Ox,F,Oz) metres
Canonical plan P = (1000*(X-Ox), -1000*(Z-Oz))
Canonical elevation h = 1000*(Y-F)
Babylon world = (P.x/1000, h/1000, P.y/1000) metres
```

The Z sign change converts Apple's right-handed frame to the existing Babylon left-handed frame. It preserves left/right relationships in the plan when viewed from above. The editor performs its normal screen Y inversion; no additional sign conversion applies to the 3D path. Normalize transformed outer polygon winding to CCW, holes to CW. For transformed local +X direction d, canonical rotation is atan2(-d.z,d.x) × 180/π. Existing scene boxes use negative canonical rotation as Babylon yaw. For tilted objects preserve the full matrix and corners.

V1 keeps Ox=Oz=0 for the entire structure; determine F from median transformed floor vertex elevation of the dominant horizontal floor, or from upright wall bottom edges if floors are unavailable. Record the method and shared origin. Distinct floor elevations differing by more than 50 mm or significant tilt need review. Level index 0, elevationMm 0 relative to that origin; retain Apple's original story in evidence. Session origin can be above the floor.

### 4.1 Walls, thickness and elevations

Upright wall local X spans length, Y spans height; translation is the bounds centre. Transform local endpoints (-width/2,0,0) and (+width/2,0,0), then project to plan. Obtain top/bottom from transformed polygon or box corners. Verify local axes agree with supplied polygon. For vertical walls whose bottoms lie within 50 mm of F, derive height from top above F. Elevated, tilted or sloped walls beyond that tolerance require review. A stepped outline, such as under a beam, is modelled at full height and reported as a candidate warning for the user to review before publishing. The current schema has no per-wall bottom elevation. Propose median valid wall top height for explicit confirmation (existing default suggestion 2700 mm if unavailable). Set ceilingHeightMm only after confirmation.

RoomPlan observes wall planes; reconcile shared wall faces first as described in Section 5.7. The canonical wall is a centreline extrusion. Adopt measured plane provisionally as centreline, use the existing 150 mm default thickness as an explicit assumption, and require explicit confirmation. A zero-depth surface does not establish physical thickness. Keep source plane and adopted centreline in evidence. If reliable interior orientation supports later face-offset correction, adjust connected walls/nodes and reproject openings together. Model room interior area can differ from the measured floor; expose the discrepancy.

### 4.2 Opening binding

Resolve parent Apple UUID to canonical wall candidate. From A→B, let L=|B−A| and d=(B−A)/L. Project transformed opening corners P onto the wall: t=dot(P−A,d). Set offsetMm=min(t), widthMm=max(t)−min(t), sillHeightMm=min transformed elevation relative to F, heightMm=max elevation−min elevation. Validate offset and width against [0,L], host height, and overlap. For split walls choose the containing segment and recalculate offset; reversing the same wall changes offset to L−offset−width.

Verify parent geometry. If parent is unavailable, permit an unambiguous host within proposed 100 mm perpendicular distance, 5° horizontal alignment and 10 mm endpoint tolerance. Clamp only tiny boundary/floor rounding errors (≤10 mm) with evidence. Overlap, ambiguous hosts, openings spanning unresolved splits, and floating geometry require review while preserving the original. Never assign a distant host. See [Apple parentIdentifier](https://developer.apple.com/documentation/roomplan/capturedroom/surface/parentidentifier).

## 5. Worked examples

Use origin (0,0,0), approved ceiling 2800 mm, provisional thickness 150 mm. Matrices are column arrays. Example canonical IDs are illustrative.

### 5.1 Straight 4.2 m wall

Dimensions [4.2,2.8,0], matrix `[[1,0,0,0],[0,1,0,0],[0,0,1,0],[2.1,1.4,0,1]]`. The local endpoints (−2.1,0,0) and (2.1,0,0) become (0,1.4,0) and (4.2,1.4,0). Bottom/top are 0/2.8 m.

```json
{"nodes":[{"id":"node_a","x":0,"y":0},{"id":"node_b","x":4200,"y":0}],
 "wall":{"id":"wall_a","startNodeId":"node_a","endNodeId":"node_b",
 "thicknessMm":150,"heightMm":2800,"loadBearing":null,
 "source":{"kind":"scan","ref":"00000000-0000-4000-8000-000000000001"}}}
```

Babylon centreline runs from (0,0,0) to (4.2,0,0) metres, height 2.8 m.

### 5.2 Rotated wall

Dimensions [3,2.8,0], matrix `[[0,0,-1,0],[0,1,0,0],[1,0,0,0],[4.2,1.4,-1.5,1]]`. World endpoints are (4.2,1.4,0) and (4.2,1.4,−3). Wall_b canonical endpoints: (4200,0) and (4200,3000), first node shared with wall_a; height 2800 mm, provisional thickness 150 mm, derived plan rotation +90°. Babylon runs toward +Z.

### 5.3 Window on wall_a

Dimensions [1.2,1,0], identity rotation, translation [2.5,1.5,0]. X bounds 1.9..3.1 m, vertical bounds 1..2 m. Result:

```json
{"id":"open_window","wallId":"wall_a","kind":"window","offsetMm":1900,
 "widthMm":1200,"heightMm":1000,"sillHeightMm":1000}
```

### 5.4 Door on wall_b

Dimensions [0.9,2.1,0]; same rotation as 5.2, translation [4.2,1.05,-0.9]. Parent resolves to wall_b; projection 450..1350 mm; bottom at floor.

```json
{"id":"open_door","wallId":"wall_b","kind":"door","offsetMm":450,
 "widthMm":900,"heightMm":2100,"sillHeightMm":0}
```

### 5.5 Floor polygon

Matrix `[[1,0,0,0],[0,0,-1,0],[0,1,0,0],[2.1,0,-1.5,1]]`. Local XY corners [(-2.1,-1.5,0),(2.1,-1.5,0),(2.1,1.5,0),(-2.1,1.5,0)] project to CCW plan [(0,0),(4200,0),(4200,3000),(0,3000)], area 12,600,000 mm². With four walls on that ring and assumed 150 mm thickness, the canonical interior room is approximately:

```json
{"id":"room_a","type":null,"label":"Room","polygon":[{"x":75,"y":75},
 {"x":4125,"y":75},{"x":4125,"y":2925},{"x":75,"y":2925}],
 "areaSqMm":11542500,"boundaryWallIds":["wall_a","wall_b","wall_c","wall_d"]}
```

11.5425 m² canonical area reflects the centreline assumption; compare against the 12.6 m² measured floor and review. Actual topology ring start and IDs may differ.

### 5.6 Sofa with rotation

Dimensions [2,0.8,0.9], matrix `[[0.8660254,0,-0.5,0],[0,1,0,0],[0.5,0,0.8660254,0],[1.2,0.4,-2.2,1]]`. Derived evidence: plan centre (1200,2200) mm; width 2000, height 800, depth 900 mm; bottom 0, top 800 mm; plan rotation +30°, Babylon position (1.2,0.4,2.2) and upright box yaw −30°. Canonical furniture placement is currently unavailable. Store full pose and transformed eight corners in evidence. A future matching/placement feature must be explicitly version-linked.


### 5.7 Whole-house geometry validation

Use only the merged structure frame. Do not independently translate or rotate rooms. Validate floor elevations, coverage, connected topology, opening hosts and shared walls. Reconcile collinear overlapping shared faces using measured adjacency, room floor boundaries and opposing face evidence; create one physical wall and map all contributing Apple IDs to it. Preserve genuine parallel walls and avoid merging solely by proximity. Where agreement is ambiguous, fail candidate validation with evidence. Split at junctions and reproject openings after reconciliation; merge duplicate openings only when their host and measured intervals agree. Compare derived room polygons against transformed source floors (adjust for adopted wall thickness), detect gaps, overlaps, unbounded rooms, disconnected passages and inconsistent floor elevations. Shared 10 mm snap tolerance remains the default; proposed 50 mm floor variation and opening tolerances above need calibration against real devices. Require measured floor coverage or sufficient closed wall evidence; structural ambiguity or missing connecting space blocks publication. No arbitrary gap closure or manual stitching. Keep unresolved evidence and require recapture or a fresh scan; the old layout stays active.

## 6. HTTP protocol and lifecycle

Base /api/v1/scan-design. [OpenAPI](roomplan-api.openapi.yaml) defines existing endpoints and proposed scanner extensions. A valid NestLIKE account credential is required for every API call. A paired scanner grant is restricted to a single project and scan operations. Every path, reservation, job and scan ID is checked against ownership and grant. HTTPS only for device deployment.

1. GET /projects?page=1&pageSize=20 returns existing {items,page,pageSize,total}; GET /projects/{projectId} returns ProjectDetails. The existing schema has id, name, propertyType, source, status, optional currentSourceId/currentFloorplanVersionId/currentJobId/thumbnailKey, createdAt and updatedAt, plus optional currentSource/currentJob details. Configured web mode filters these routes by verified NestLIKE ownership. Native credential transport remains a required addition.
2. GET /projects/{projectId}/scan-readiness returns opaque expectedRevision and replacementRequired, existingArchitecture, existingDesign, activeProcessing. The revision fences source/version/status/current job and current committed design revision (a concurrent save against the former version must fail after replacement); it must change for relevant mutations. Existing architecture includes current source, drawn or scanned plan, generated version, and design records applicable to the active model. Historical-only versions are retained. Active processing prevents starting a scan until resolved.
3. Display the server warning and ask the user to confirm or cancel. POST /projects/{projectId}/scans/{scanId}/intent with expectedRevision and confirmReplacement. A 409 requires fresh readiness and fresh confirmation. Intent is project/account-bound and idempotent for the same scanId and body, with a proposed four-hour capture window. Only one live intent per project; other project edits remain possible but invalidate its revision.
4. Capture locally. After review and finalization, reserve native bytes using POST /projects/{projectId}/scans/{scanId}/assets/presign (kind captured_structure_json, application/json, byteLength, sha256). PUT exact bytes with returned headers. Reserves an immutable asset identity; repeat the same request to renew URL. Optional usdz and thumbnail have individual reservations and completion requests. They may fail or arrive late without blocking ingestion.
5. POST /projects/{projectId}/scans/ingest with Idempotency-Key equal to scanId and body matching the DTO, including original asset ID and checksum. Verify intent, ownership, expected revision, exact native bytes/checksum, UTF-8 JSON and DTO. Qualify an SDK-version-specific native identity/version consistency check against real CapturedStructure JSON; keep geometry normalization dependent on the stable DTO. Persist source and enqueue durable roomplan-ingest job. Return 202 with projectId,scanId,sourceId,jobId. Accepted scan content is immutable. Concurrent identical retries return the same identifiers, conflicting identity/content returns 409.
6. GET /projects/{projectId}/scans/{scanId} returns intent/candidate status and job ID, progress, errors, candidate summary and revision where applicable. Existing GET jobs and retry endpoints are extended for staged scanner jobs. Existing SSE can report scan job progress without changing active project status. A successful job stages a candidate. On candidate_ready show read-only summary and proposed wall thickness/ceiling height for explicit confirmation; use POST /scans/{scanId}/publish with candidateId, expectedRevision, confirmAssumptions:true. Swift confirms a measured proposal only; architectural editing remains web-only. Normalization errors block publication and return meaningful failure issues. If assumptions are unacceptable, cancel/re-scan.
7. On publication, transactionally validate the exact confirmed candidate against review-stage rules and scan-specific checks, fence revisions and switch active model. Candidate preparation must already pass spatial and canonical integrity checks, with explicit ceiling/thickness confirmation pending; publication runs review validation after setting the confirmed ceiling. Final room and structural decisions occur in the existing web workflow. GET scan status returns published with floorplanVersionId/version; then open web project. Final room types and structural confirmation use existing web editor and final validation. Ready for design requires a passing final report for that version.
8. POST /projects/{projectId}/scans/{scanId}/cancel cancels an unpublished intent, staging and pending job; race with publication is resolved transactionally. Expiry and abandonment also preserve old model. A published scan cannot be cancelled. An expired incomplete capture restarts; completed package retries may renew an intent with identical revision and fresh consent if needed. Already accepted source/job identity remains stable.

Status lifecycle: capturing → queued → processing → candidate_ready → published. Recoverable errors use failed with retryable flag; cancelled, expired and conflict are terminal for the current intent. Reservation and upload happen while capturing (only after local finalization). A candidate and its digest are immutable; retry processing from accepted source never publishes by itself. On failed retry reuse the same job with failedAttempt. If a new scan is required, issue a new scan UUID. Persist completed package and scan ID in protected app storage until successful publication or explicit abandonment. No saved incomplete room capture. An expired intent can be renewed by the same account for the same scanId, identical accepted content and unchanged expectedRevision after refreshing readiness and confirming again. Resume the accepted job/candidate without duplicate ingestion. A cancelled intent stays cancelled. A conflict requires fresh consent and a new scanId; the user may reuse the finalized native bytes and construct a new DTO for that intentional replacement. Add a partial unique index on scan UUID and store the accepted semantic content digest with project identity. Canonicalize object key order for digesting while preserving array order and native checksum. Repeated accepted uploads and publication return the originally recorded identifiers or receipt, including after loss of a response. Authentication and ownership checks precede replay lookup.

### 6.1 Swift request examples

Reuse the authenticated API session. The list and detail use the repository's existing response fields. This example shows selected fields for display; Decodable ignores the additional project details. Construct URLs from the configured API origin and path components.

```swift
import Foundation
import CryptoKit

struct ProjectSummary: Decodable {
    let id: String
    let name: String
    let propertyType: String
    let source: String
    let status: String
    let currentFloorplanVersionId: String?
}
struct ProjectPage: Decodable {
    let items: [ProjectSummary]
    let page: Int
    let pageSize: Int
    let total: Int
}
struct Readiness: Decodable {
    let expectedRevision: String
    let replacementRequired: Bool
    let existingArchitecture: Bool
    let existingDesign: Bool
    let activeProcessing: Bool
}
struct ScanIntent: Encodable {
    let expectedRevision: String
    let confirmReplacement: Bool
}

// GET /projects?page=1&pageSize=20 using account authorization.
// GET /projects/{projectId} decodes ProjectSummary (extra details ignored).
// GET /projects/{projectId}/scan-readiness decodes Readiness.
// After confirmation, POST /projects/{projectId}/scans/{scanId}/intent:
let intent = ScanIntent(expectedRevision: readiness.expectedRevision,
                        confirmReplacement: readiness.replacementRequired)
let intentBody = try JSONEncoder().encode(intent)

// After successful full-house finalization, reserve and PUT native bytes.
let nativeHash = SHA256.hash(data: nativeBytes).map {
    String(format: "%02x", $0)
}.joined()
// Asset request: captured_structure_json, application/json,
// byteLength: nativeBytes.count, sha256: nativeHash.
// After PUT: encode DTO including server assetId; POST /projects/{projectId}/scans/ingest
// with Authorization, Content-Type: application/json and Idempotency-Key: scanId.
```

The project page response uses the same pagination defaults as the web API (page 1, pageSize 20, maximum 100). Capture is initiated from the selected project or a redeemed handoff. Swift handles HTTP status and API error body, polls scan status while visible with backoff, and uses the existing failed-attempt retry contract only for a retryable worker failure. If a response is lost, fetch scan status or replay the identical request. Optional references may be uploaded independently; never repeat semantic ingestion to attach a reference.

## 7. Atomic replacement and dependent state

The existing source reset is unsuitable because it clears active pointers. Stage outside currentSourceId/currentJobId/currentFloorplanVersionId, using scan-specific records in MongoDB and existing storage/jobs. A draft also follows this path. Publication must use the project transaction and unique version sequence in the existing repository, with an added persistent revision fence. The current database transaction increments a transient revision lock before reading and removes that field on replacement; it cannot serve as the persisted expectedRevision token. Add a durable model revision to the project record, separate from that lock, and update it only on relevant mutations. All architecture-changing writes, source resets, CAD publication, project status transitions and design saves must participate in that fence. Currently design writes directly to sd_design_versions; make its revision check, insert and project revision update part of the same transaction. This prevents a design write racing with replacement. Use MongoDB replica set and existing project locking semantics. Recheck account/ownership, intent cancellation, accepted digest and candidate ID inside the transaction.

| Entity | During staging | At successful publication |
|---|---|---|
| Project | Existing state and ID remain active | Same id, name, property type, owner and createdAt; source scan, new source/version pointers, layout_review, clear old currentJobId and thumbnailKey (derive a new thumbnail if available). |
| Sources, CAD registration/trace, previous scan, underlays | Remain accessible via authorized historical records | Keep immutable historical records and evidence; new active source contains only scan data, no old CAD/raster attachments. |
| Floorplan and reports | Current immutable version and validation remain active | Insert next project version, parent previous version if present (allow cross-source parent for replacement), review report bound to new version; old final readiness invalidated. |
| Designs | Active finishes remain available | Preserve historical sd_design_versions; fresh version has revision 0 and no finishes. No remapping rooms, wall IDs, finishes or prior room labels. Catalogue and asset collections retained. |
| Jobs | Independent staged scan jobs; active job unchanged | Complete publication receipt; stale original jobs cannot publish against old revision. |

No destructive reset, partial active pointer update or automatic design migration. Failure, cancellation, expiration, conflict or transaction rollback before commit leaves the previously active architecture and finishes usable. A retry after commit returns the recorded receipt even if the response was lost. Reclaim unreferenced staging artifacts using existing reclaim machinery; protect historical/source-linked assets. Project history remains immutable. No quote/BOM model exists here.

## 8. Validation, runtime requirements and acceptance

Existing error envelope {error:{code,message,details?}} and X-Request-Id apply. Extend shared errorCodeSchema for scanner and auth errors. See OpenAPI for complete route responses. Bound DTO to 10 MiB uncompressed, native JSON and USDZ to 50 MiB each, thumbnail to 5 MiB, 2,000 surfaces and 2,000 objects total, 256 polygon corners per surface, 128 sections/rooms, extension depth 16. These are proposed configurable limits for device qualification. Enforce in API/proxy, storage and worker. Identity encoding initially. Store native and DTO bytes immutably and record adapter version, checksum, origin, assumptions, Apple-to-canonical mappings and validation evidence. Never log geometry or handoff secrets.

| HTTP status | Codes and client handling |
|---|---|
| 400 | INVALID_REQUEST for malformed JSON, invalid identifiers or missing idempotency key. Correct request. |
| 401 / 403 | AUTH_REQUIRED or FORBIDDEN. Reauthenticate or reject out-of-scope credential. |
| 404 | PROJECT_NOT_FOUND, SCAN_NOT_FOUND, JOB_NOT_FOUND, SCAN_ASSET_NOT_FOUND, UPLOAD_NOT_FOUND, PAIRING_NOT_FOUND. Verify authorized resource or upload missing bytes. |
| 409 | VERSION_CONFLICT, REPLACEMENT_CONFIRMATION_REQUIRED, SCAN_ID_CONFLICT, SCAN_STATE_CONFLICT, STALE_JOB, JOB_NOT_RETRYABLE, PAIRING_REPLAY. Refresh readiness, obtain fresh consent, or display terminal conflict. |
| 410 | SCAN_EXPIRED or PAIRING_EXPIRED. Renew an eligible finalized upload intent or request new invitation. |
| 413 / 415 | FILE_TOO_LARGE or UNSUPPORTED_FORMAT. Validate bounds and type. |
| 422 | UNSUPPORTED_SCAN_VERSION, SCAN_ASSET_CHECKSUM_MISMATCH, INVALID_FLOORPLAN_SCHEMA, INVALID_FLOORPLAN_INTEGRITY, SCAN_GEOMETRY_INVALID, VALIDATION_FAILED. Correct DTO or re-upload exact bytes; if candidate is invalid, preserve the old model and report issues. |
| 429 / 500 / 503 | RATE_LIMITED, INTERNAL_ERROR, QUEUE_UNAVAILABLE, STORAGE_UNAVAILABLE. Backoff, respect Retry-After and replay same scan ID/content. |

Acceptance before release:

- Existing Draw and Upload create, edit, validate and open Design Studio unchanged in regression tests.
- Real existing-account sign-in, authorized project pagination/detail, direct scan entry, desktop QR, Universal Link and install/browser fallback; test cross-account access, expiry, replay and revoked access.
- Capture an asymmetric single-floor house with several rooms and a passage on supported physical iOS 17+ devices. Inspect continuous tracking, native merged geometry, transforms and shared-wall/door membership. Compare independently measured distances, floor area and orientation in 2D and Babylon. Test poor tracking, interruption, missing rooms, closure, overlap, floor variation and merge failure.
- Test replacement of Draw, CAD/raster, previous scan, generated model and model with design finishes. Confirm cancellation, crash, failed validation, competing architectural/design edit and stale job leave original active state; successful publication retains project ID and historical data, clears old finishes and passes standard downstream workflow.
- Test native hash round-trip, optional missing/corrupt/late assets, simultaneous duplicate submissions and publication, lost responses, job retry, upload renewal after completion, and stage cleanup.
- Confirm candidate geometry/assumptions, edit canonical model in existing editor, final validate and open Design Studio with clean new finishes. Check unauthorized assets and endpoints.
- No hardware capture, native compile, deployed auth, or integration acceptance has been executed by this documentation task. Numerical examples are synthetic. SDK and tolerances require real-device qualification.

