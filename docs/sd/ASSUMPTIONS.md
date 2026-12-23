# Phase 3A backend assumptions

- The current source and version pointers identify work in progress. Reset clears those pointers and keeps project history. Version numbers increase across replacement sources.
- The deployed MongoDB endpoint supports transactions. The supplied authenticated replica set is local development infrastructure.
- Raster calibration establishes scale and uses the image's top-left corner as the plan origin. The saved underlay remains tied to the selected raster and its calibration.
- The fixture-processor API suite and the real production process smoke test cover different boundaries. The production smoke uses isolated MongoDB, Redis and RustFS namespaces.
- The wall graph, validation and renderer use the same aligned endpoint coordinates. Edits retain their original node IDs and wall direction. An opening's offset remains measured from its directed wall start after alignment.
- Long open paths with at least two inward corners and room-scale enclosed area block validation. Straight or singly bent free walls and spurs can remain open. Unusual open shapes still require review against the source plan.
- The worker sweeps objects at startup and hourly. A 24-hour grace period starts after the last object write and, for a reservation, after URL expiry. The sweep keeps verified raw bytes, current rasters and underlays referenced by any immutable version. Old page-job keys are provenance and can refer to an expired rendition. A database and object namespace must belong to the same deployment.
- Derived-room version publication from validation is deferred. Normalization and edits derive geometry, while validation remains bound to the exact existing immutable version.
- The full Compose deployment uses the same loopback gateway for browser routes and signed storage URLs. Its RustFS bucket name owns a distinct path prefix. Host processes can use externally managed services and a separately configured browser storage endpoint.

## CAD foundation assumptions

- The private office drawing is a regression input and its dimension evidence establishes the model scale for the audited region. Its intended extraction region and physical topology need independent author review. Synthetic geometry and supplied-file digests are the only checked-in new benchmarks.
- Proposed source manifests, pages and DWG provenance are additive shared contracts. Actual transport, storage, allowed revisions and automatic promotion need coordinator review before changing live behavior. [CAD architecture](../architecture/cad-v2/CAD_ARCHITECTURE.md) · [Implementation plan](../architecture/cad-v2/CAD_IMPLEMENTATION_PLAN.md)

## CAD V3 step 1 assumptions

Step 1 is conditionally accepted. The design defaults are provisional and await product-owner approval. The other items record implementation choices for coordinator review. [Step 1 report](../reports/cad-v3/CAD_V3_STEP1_COMPLETION_REPORT.md)

- **Design defaults are provisional development defaults.** Policy `residential_defaults_v1` gives a ceiling of 2700 mm (`DEFAULT_CEILING_HEIGHT_MM`), a door height of 2100 mm and a window sill of 900 mm with a height of 1200 mm. Columns run from floor to ceiling, and beams are 300 mm deep below the ceiling. Arches and plain openings use the door range. These values are unchanged in the closeout and remain pending product-owner approval. The policy is versioned by id, so changed values need a new id; values are never edited in place.
- **Defaults that do not fit.** No default is offered when it would reach above the ceiling. If the ceiling is 300 mm or lower there is no beam default. Below 2100 mm there is no door, arch, opening or window default, and the user enters those values. Column defaults need a positive ceiling. Before a ceiling is set, suggestions use the policy ceiling.
- **Assumed vertical evidence.** "Accept all suggested dimensions" stores `status: "assumed"`, the policy id, the level-floor datum, the range, a single confirmation id shared by the batch, and the source refs. Readiness treats it like `user_confirmed`. It is never displayed or reported as measured.
- **Typed values.** A value submitted for one feature in the feature form is always stored as `user_confirmed` and shown as "Entered by you", even when it equals the policy default. Only "Accept all suggested dimensions" (or its reconfirm form) records `assumed`.
- **Ceiling edits.** Unaccepted suggestions follow the current ceiling. Accepted assumptions are never rewritten: the stored range, policy id and confirmation id stay, and earlier versions are immutable. An accepted column or beam default no longer equals the policy at a new ceiling. It is then treated as a proposal: it is listed with the existing opening and structural elevation dependencies, so 3D waits. It is marked "Suggested default, needs reconfirming". One "Reconfirm suggested dimensions" action stores the new policy values under a new shared confirmation id. Door and window defaults are left alone unless they no longer fit under the ceiling. Then they need the user's value. Measured and entered values are never proposals and are never changed.
- **Server checks.** A new or changed `assumed` value must match the policy for the feature kind and the current ceiling exactly. Otherwise the request fails with `CAD_V3_INVALID_DRAFT` (`protected_evidence`, with feature id and field). `assumed` can never replace measured evidence on unchanged geometry. An extraction may not publish `assumed`.
- **Derived source references.** Drawings without group-5 entity handles get references of the form `~` followed by 16 hex characters. They are derived from the profile `scan-design/cad-derived-ref/1`, the file SHA-256, the entity's file ordinal and its type, and carry `provenance: "derived"` and the ordinal. The `~` can never appear in an authored hex handle. A handle-less record is paired with the parsed entity only when its container and entity type agree in file order. Anything else keeps the previous behaviour and is not linked.
- **Engine identity.** The closeout bumps `CAD_V3_ENGINE_VERSION` from `0.1.0-v3.2` to `0.1.0-v3.3`, because derived source references change ingestion. The worker accepts only v3.3 for new extractions. Stored drafts and traces keep their own `engineVersion` and `configSha256` and are not re-validated against the current identity. `0.1.0-v3.2` is listed as a historical identity. The config profile (`scan-design/cad-v3-config/1`) is unchanged; `configSha256` changes only because it includes the engine version. Regression comparisons treat `engineVersion` and `configSha256` as version metadata and compare everything else byte for byte (`scripts/cad-v3-compare-publications.mjs`).
- **Region step.** The engine's suggested region is preselected and listed first, and the ranked alternatives follow it. A user-chosen or drawn region is sent as a user extraction override (`regionWcs`). Ranked candidates are published only when the region review has more than one candidate, capped at 8.
- **Courtyard house.** Its region ambiguity comes from an overlapping plan and section view, not from competing plan groups. It therefore has no ranked alternatives, and only the suggested region is offered.
- **Unrecognised drawings.** `AMBIGUOUS_ROLE` means the engine could not tell which lines are walls. The engine does not classify the kind of drawing, so nothing is labelled structural or "not a floor plan". The review says "We couldn't tell what this drawing shows" and that the file may still be a floor plan. It offers "Choose the layers myself" first, and "Upload another file" for other drawings such as structural or services layouts. A positive structural classification would be recognition work and is out of scope.
- **Ceiling validation.** `STRUCTURE_ABOVE_CEILING` (additive issue code, error) reports any active column or beam whose effective range rises above the ceiling, whatever its origin. Openings above their wall or ceiling stay under the existing `OPENING_ABOVE_WALL`. Beam and opening clash detection is the existing `OPENING_STRUCTURE_CLASH`: a beam whose bottom only touches the opening head is not a clash.

## CAD V3 plan-detector hints (experimental)

Recorded 2026-12-11. User-directed: integrate a learned detector to improve recognition, fine-tune it on a dataset the user will collect, and offer manual tracing for drawings too complex for automatic conversion. Section 3.3 lists AI/ML extraction as out of scope for 3A; this work is an opt-in CAD V3 experiment and needs coordinator review. [Design note](../architecture/cad-v3/CAD_VISION_HINTS.md)

- **Corroboration only.** Detector boxes never create geometry. They stand in for one missing piece of drafting evidence: door context for the building and plan-view tests, and the leaf of an unnamed door swing. Published elements still cite only authored entities.
- **Off by default.** It runs only when `CAD_VISION_MODEL` is set, the image is built with `CAD_VISION=true`, and V3 is enabled. Without it the output is unchanged apart from the v3.5 engine fixes.
- **License gate open.** The weights were trained partly on AI-Hub 71465, whose terms are unreviewed. Do not enable this for users until that review passes or the weights are retrained from the COCO-only checkpoint.
- **Plan-view rule restored.** The integrated recognizer had dropped the experiment's room-label clauses (2 labels, or 1 label and 2 swings), contrary to its own docstring and the qualified experiment configuration. v3.5 restores them.
- **Engine identity.** `CAD_V3_ENGINE_VERSION` moves from `0.1.0-v3.4` to `0.1.0-v3.5`, because the hatch-footprint fix and the restored rule change output. v3.4 joins the historical identities.
- **Validation exposure.** Validation drawing c143fc was used to develop the detector bridge at the user's request. It should be reclassified out of validation.

### CAD V3.6 direct preview

- The requested direct 3D workflow uses the existing residential defaults for a temporary preview. It neither records confirmation on page load nor bypasses server validation. Users save dimensions explicitly.
- On tagged orthogonal plans, V denotes a ventilator represented by an editable window. Unenclosed spaces have no automatic floor. See the [supported drawing guide and limitations](../architecture/cad-v3/DIRECT_3D_IMPORT.md).

### CAD V3.7 single-face wall recovery

- Where a measured wall continues along one face, the continuation uses the existing wall thickness. A supported exterior rectangle or two aligned return walls are required. Nominal widths remain visible in the trace and direct preview.
- A labelled gate with an inset line between jambs becomes a plain opening. The preview flags rooms without a detected access opening. No stair flight, door or window is inferred from room use alone.

### CAD V3.8 local room recovery

- Five or more loose wall ends trigger the partial-model heading. This provisional display threshold does not change server validation. A partial result also includes unresolved room labels, size conflicts, skipped tags or sized-room recovery.
- The measured-room candidate uses paired straight LINE entities and clear interior dimensions within 75 mm. It accepts at most 1350 mm of continuous missing face coverage and normally requires at least 40% coverage on each side. A short side up to 1600 mm can qualify with one gap and supporting jamb evidence. Estimates require review. The comparison is limited to one selected region.
- A user may start a manual, empty layout after source review by explicitly selecting the verified CAD drawing's unit. This uses the registered floorplan version path. Automatic extraction history remains immutable.
- Box repair presents up to three local gap closures for user approval. It is limited to 64 loose ends per box and opposing walls within 10 mm of alignment. New walls use the normal editor thickness until changed.
- The optional detector remains offline for evaluation pending a training-data licence decision.

## CAD import checks and drawing workflow

- The upload guide defines the supported automatic path. Layer names, door arcs and cleanup are preparation guidance. A confidently measured footprint or paired faces can be useful even on layer 0. A symbol by itself never proves a wall or doorway.
- The existing worker checks the verified ASCII DXF and resolves scale and model region before drafting. At publication the server records scale, wall, topology, room and opening findings on the immutable origin. Only an empty findings list qualifies for automatic preview. Missing vertical dimensions still need confirmation. Older drafts without the list open in 2D.
- Reviewable geometry is saved as a draft. Its registration and extraction trace remain pinned across immutable edits. A preview is provisional and the existing review and final validation gates still apply. Visual settings are local to the editor session.
- Measured wall returns can bound a stair bay or a corner WC. A stair bay describes floor space only. Inferred passages and arch spans stay generic openings until reviewed. Printed size matches measure dimensional agreement only.
- A drawing tool with reusable fixtures is the planned step before Design Studio. This release retains the current validated route until that tool is scoped.

## Integrated CAD drawing workspace

- Extraction v3.9 and the drawing palette use the same CAD draft or registered manual floor plan. Geometry stays in absolute millimetres. CAD guides are temporary viewer data. Changing the visible layers or zoom never changes saved geometry.
- The room type enum adds outdoor. A room of that type keeps its floor and omits its ceiling. The API, worker and frontend must use the updated shared package together. Existing v3.8 records retain their producer version. A fresh extraction is required to apply new recognition.
- An outdoor space still needs a closed boundary. The engine treats a labelled open yard and veranda with no paired divider as one space. Generic openings do not imply door swings. Segmented arcs, square columns, straight beams and standard openings use the existing geometry contracts.
- The CAD wall tool measures 75 to 400 mm parallel faces. Thicker measured masonry in an assisted import requires review. Restricted drawing tools do not confer an automatic import pass. The provisional 3D sketch does not change validation status.

## Floor plan studio preview

- The requested drawing workflow extends Phase 3A with single-floor authoring. Rectangle and 1 BHK start at 8 × 6 m between wall axes and 2700 mm high. The draw project gets a logical source ID and an immutable first version in the same transaction. It has no uploaded file. Resetting it returns to upload mode.
- PixiJS 8.23.0 (MIT) supplies the 2D rendering surface in the lazy-loaded studio. Both views use the existing millimetre document and scene descriptors. The original MLightCAD source stays separate underneath. Review and validation stay in the same PixiJS workspace. Calibration and layer selection use native canvas previews. Unstyled windows use three rails, linear windows use three staggered panels and doors use dashed edges.
- A partition is a set of editable 90 mm walls. The bay projects 450 mm. A round column is a 32-sided visual approximation. Stairs, steps and ramps are schematic single-floor objects with adjustable footprints, height and rotation. They have no upper floor connection or construction code checks. A rectangular floor opening cuts one room's floor only. The net area display deducts the opening while the room boundary stays unchanged.
- The catalog excludes custom variants. Editing starts in 2D. Selecting an item in 3D opens the same properties. Preview dimensions do not confer CAD approval.
- An outdoor area is a free polygon (lawn or paving) stored in the optional level field `outdoorAreas`. It has no walls, is not a room and does not count toward net floor area. It renders as ground 5 mm below the floor so building floors cover any overlap. Corners need at least 0.25 m² and edges must not cross. Marking a room type as outdoor remains a separate room setting.
- An arc wall stays stored as a chain of short straight walls so validation and 3D are unchanged. The studio selects, moves, bends, stretches, rotates and deletes the chain as one wall and applies one thickness and height to every chord.
- Columns, beams and fixtures snap their faces, not their centres, to wall faces, CAD lines and other structure edges, for footprints square to the plan. Reshaping a CAD structure issues a fresh confirmation of user-entered heights. Source-derived heights become unknown because they described the old footprint.
- A room may store `labelPoint`, where the user dropped its name. It is carried through room recalculation like the room's name and type, and is ignored (automatic placement) when it no longer lies inside the room. Dimensions show each room's inside side lengths, merging runs split by T-junctions, plus overall plan width and depth. Walls that bound no room show their own length.
- The studio's 3D view uses one finish theme: columns and beams match the walls, doors and window frames share a charcoal finish, and glass is a light neutral. The small 2D preview beside the 3D view is view-and-select only.
- A niche is a blind recess on a straight wall. Its optional `opening.niche` data records the face, depth, arch rise, count and spacing. Face A lies to the left when looking from the start node to the end node. Face B lies to the right. The stored opening height covers the entire vertical stack, including gaps. The editor shows the height per niche, including its arch. The distance from the floor sets the lowest sill.
- The placement defaults are 400 mm wide, 400 mm high, 51 mm deep and 1000 mm above the floor. The editor allows 1 to 20 niches in a stack with 20 mm default spacing. It reserves half the wall thickness at either end and rejects overlapping opening spans. These are modeling choices, with no assessment of construction suitability. Catalog items and showpiece placement remain deferred.

## Scanner backend

- Local accounts live in this service's database, never NestLIKE's. The `users`, `authsessions` and `s2dotpchallenges` collections keep NestLIKE's names and schemas rather than the `sd_` prefix, so records can move across later. Login codes use a separate `sd_login_challenges` collection so they never overwrite a verification code. An unknown email or phone that requests a code gets an inactive account, as NestLIKE does.
- A published scan has no `sd_sources` row and no `roomplan` source kind. The project records source `scan` with the logical id `scan_<scanId>`; the capture, its digests and the audit trail stay on the `sd_scans` record, and the files under `scans/<projectId>/<scanId>/`.
- `expectedRevision` is a digest of project status, current source, floorplan version, current job and design revision, not a stored counter. Design saves take the project lock so they serialize with publication.
- A live intent that expired, or whose revision no longer matches, is replaced by the next intent.
- The server compares only the native JSON `identifier`, when present, with the DTO structure id. The native `CapturedStructure` layout is not qualified against real captures.
- Wall thickness is always 150 mm and the ceiling proposal is the median measured wall height. A phone scan applies both without confirmation; corrections happen on the web. Objects are kept as evidence only, and USDZ and thumbnails are stored but not yet shown.
- A raw Apple export needs only `walls`; doors, windows, openings, floors, objects, sections and rooms are optional. Curved walls are refused from a raw export until a real capture shows how Swift encodes them. Scanned wall faces are treated as centrelines, so a single room comes out about one wall thickness narrower each way than measured.
- Curve angle conventions, the 10 mm snap, 50 mm floor variation and 100 mm opening host limits need qualification on supported devices.
- Rate limits are kept in memory per API process. Behind the bundled proxy the per-network limits apply to all callers together.
- Tunnel testing exposes only the phone's paths (`ngrok-policy.scanner.example.yml`) and relies on the app's own sign-in, without tunnel basic auth, which would collide with `Authorization: Bearer`. The web app stays on localhost, so `console` code delivery is still accepted by configuration. Sign-in routes are public while the tunnel is up.
- The scanner app only captures and uploads: it sends `autoPublish`, the worker publishes, and the web reports failures. It lists only projects without a layout and never replaces one.
- A pairing code redeemed by a signed-out app issues a full account session, so the QR code is a sign-in credential for 5 minutes. A signed-in app of another account is refused without using the code.
- The app signs in with email and password. The web can set a first password only; change and reset are not offered.
- nginx serves the Apple association file for one app identifier, `SD_IOS_APP_ID`, and returns 404 when it is unset.

## Local DWG qualification

- LibreDWG 0.15 often exits 0 with metadata diagnostics (unstable classes, unresolved handles, reads past the final index). In qualification only, the worker tolerates those, but never messages naming entity loss, truncation or corruption, and never overruns before end of file. A tolerated conversion must keep the identical set of graphic record handles (model space and nested blocks) through ezdxf normalization, or the DWG is rejected. Dynamic block editing is outside this workflow. These checks cannot prove the converter preserved every original DWG object.

- The user approved local binary DXF conversion in addition to DWG. The local qualification stack accepts AutoCAD DWG revisions from R14 through AC1032 and converts binary DXF in the sandbox. Earlier tests found legacy geometry loss when targeting R2018 directly, so R14 and R2000 now use an R2000 intermediate. Require independent DWG/DXF comparisons before enabling production support.

## Renderer V1

- Only saved, approved Design Studio revisions are eligible. The renderer always includes ceilings and the complete architecture. The frame uses the active camera in metres and a vertical field of view at 16:9.
- The initial CPU presets use 8 samples at 512 by 288 and 48 samples at 1024 by 576. OpenImageDenoise runs for both. Catalogue repeat sizes inherit the estimates on the existing asset revisions.
- The local gallery shows the 50 most recent requests for the project. A user can submit another still after failure. No automatic image deletion is configured.
- A floor-level passage borrows the floor finish on the positive wall side when available, falling back to the opposite room. This affects rendering only. The daylight preset uses a fixed Garden Nook environment and the interactive viewport retains its existing lights.
- Straight interior wall bases use 80 by 12 mm painted skirting as visual trim. The daylight direction is an artistic preset, with no assumed geographic location or time of day.
- Daylight stills favour a well lit room over physical accuracy: softened sun, invisible ceiling fill and automatic exposure. The watermark reads NestLIKE, matching the product name, and is part of every stored image. Night lighting and 360 degree panoramas are deferred.

## Furniture placement

- The user approved furniture placement on 2026-12-22, ahead of the Phase 3A scope in AGENTS.md. Material editing and stacking are not included.
- On 2026-12-23 the user asked for snapping, a hard limit at the walls, turning and resizing handles, and height only where it makes sense, for example a mirror above a basin. Resizing other furniture comes later. An asset opts in through `mount` and `resize`.
- Items cannot cross a wall, column, fixture or floor opening. Overlap with other furniture is flagged, not rejected. Items turn about the vertical axis only. Door swings are not checked. Overlap uses the rectangular footprint, also for round items.
- Furniture belongs to a design revision and its approved floorplan version, like finishes. A new floorplan version starts without it.
- `@babylonjs/loaders` (Apache-2.0, same release as the engine) reads GLB files. The browser fetches it only when a design contains furniture.
