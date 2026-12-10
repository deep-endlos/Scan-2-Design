# CAD V3 post-acceptance correction

## Save failure

The two reported projects were still present in the isolated stack. Office 704 was at version 1 with 18 walls and one room. The Apartment was at version 20 with 121 walls and zero rooms. The Apartment count reflects its saved user edits. Both current drafts passed an unchanged JSON round trip and in-memory save check on the previous runtime. There were no contract field changes or signed-zero differences in the observed BSON to HTTP to JSON round trip. Neither project was written during diagnosis.

| Project | Reproduced failing operation on a copy | Exact invariant |
| --- | --- | --- |
| Office 704 | Increased a supported wall's thickness by 5 mm | After the edit reached `prepareCadDraftEdit`, the server recomputed the room. The shared room detector omitted optional `holes` on its simple polygon. The derived V3 check rejected `level.rooms.0.holes`, which must be an array. |
| Apartment-413201 | Connected two exposed endpoints 60 mm apart in a copy of version 20 | The wall edit produced one new room. Its derived `level.rooms.0.holes` was absent and the same V3 check rejected it. Ceiling, opening dimension and first-wall thickness edits that left the draft with zero rooms passed the old check. |

The precise historical actions that triggered the two requests were unavailable. These are reproducible triggers on the original saved data. The Apartment connection was a diagnostic edit in memory. Its architectural correctness is unverified.

The Konva serializer already writes an empty list for simple rings. The incoming schema accepted the edited payload. The failure occurred when the repository replaced its room geometry with the server's derived rooms and parsed the result again. The fix normalizes the server output at that boundary, including when an edit creates the first room. The server still derives room geometry, validates the final draft, and preserves immutable draft versions, source identity and origin trace. Open loops and zero rooms remain editable. 3D validation retains independent topology checks.

The rebuilt API passed both exact triggers using the saved snapshots in a read-only Linux run. It returned one derived room with `holes: []` in each case, and unchanged saves matched the full input drafts.

## Changes

| Files | Change |
| --- | --- |
| `backend/src/repositories/cad-publication.ts`, `scan-repository.ts`, `backend/src/api/app.ts`, `shared/src/contracts/cad-v3-draft.ts` | Normalize server-derived room rings. Return categorized validation details with a field or feature reference. Check exact prior or original authored geometry when undo restores evidence. Keep source, version and immutable trace checks. |
| `frontend/src/editor2d/CadDraftFields.tsx`, `cad-dimension-suggestions.ts`, `PlanEditor.tsx`, `PlanDrawing.tsx`, `frontend/src/flow/CadDraftReview.tsx`, `frontend/src/pages/ProjectPage.tsx`, `frontend/src/state/useAutosave.ts` | Populate provisional inputs and add one opening acceptance action, individual overrides, structural review, unchanged saves, and native V3 undo and redo across server acknowledgement. |
| `backend/src/repositories/cad-validation.ts`, `shared/src/scene/{cad-structure,clipping,index}.ts`, `shared/src/geometry/{structural,index}.ts`, `shared/src/contracts/validation.ts` | Review structural suggestions before model creation. Check intersecting aperture and structure footprints against their accepted vertical intervals, including polygon holes. Emit a referenced clearance error for a clash. |
| `backend/test/cad/publication-contract.mjs`, `frontend/e2e/cad.spec.ts`, `frontend/src/editor2d/stories/editor.spec.ts` | Exercise derived-room saves, invalid data and protected evidence, edit and reload through real uploads, and house clearance and Design Studio handoff. |

The V3 draft, producer wire and evidence schemas retain their existing fields and version. No migration or re-extraction is required. The error envelope retains `CAD_V3_INVALID_DRAFT` and adds categories for schema, references, derived geometry and protected evidence. Invalid coordinates and references remain rejected. Stale bases continue to return `409 VERSION_CONFLICT`. Missing 3D dimensions remain a separate dependency error, while incomplete topology is a validation finding. Structured server diagnostics contain paths, rules and feature IDs. Raw drawings and submitted field values are excluded.

## Provisional design dimensions

The existing V2 opening values and existing 2700 mm ceiling suggestion are reused. Proposed openings are 2100 mm high for doors and 1200 mm high over a 900 mm sill for windows. Column proposals run from the floor to the proposed or confirmed ceiling. Beam proposals extend 300 mm down from the ceiling. The policy is defined centrally in the editor. Unknown source evidence remains unknown until the user accepts or overrides the proposal. Known level-relative measurements take precedence. Later ceiling edits refresh unaccepted column and beam proposals and preserve accepted values.

On the house, the old path required 12 individual opening saves, 3 individual structural elevation saves, 3 structural disposition clicks, and 1 ceiling confirmation. The default path now requires 5 actions for those decisions. Confirm the ceiling, accept all suggested openings once, and confirm each of the 3 structural suggestions with its populated range. Selection, room typing, and normal validation controls are outside this count. An individual override remains available.

## Live checks

The built application completed the house workflow from the original browser upload. The user-action test selected the source-anchored door and independent beam in Konva, accepted all 12 suggested opening dimensions, reviewed both columns and the beam, and reloaded the saved draft with its original trace. It deliberately accepted a beam bottom of 2000 mm. Validation found the clash with the 2100 mm door and blocked 3D. Accepting 2400–2700 mm restored 300 mm of clearance under the **test design assumptions**. The exact saved version produced all 12 cutouts and three structural extrusions, rendered in a WebGL canvas and reached the existing Design Studio. The retained evidence contains the canvas capture. Historical Door No. 5 still requires its source anchor.

The rectangle continued to reach Babylon and Design Studio. A separate read-only browser check reopened the two reported projects after deployment. The full draft responses matched their pre-update snapshots and the immutable trace endpoints resolved. The Office window displayed a suggested 1200 mm height. The Apartment door displayed a suggested 2100 mm height.

Edge passed the five live workflow cases and the 18-case development matrix. For each editable upload the test clicked the unchanged save, confirmed a new ceiling, edited an opening, reviewed a structure and changed a room type where applicable, edited a supported wall, undid and redid the wall edit, and reloaded the latest save. The test checked node, wall, opening and structural IDs together with the original trace.

| Fixture | Browser result | Saved versions |
| --- | --- | --- |
| Rectangle | Automatic editor | 1 → 7 |
| House | Automatic editor | 1 → 9 |
| Office 704 | Automatic editor | 1 → 9 |
| Apartment-413201 | Automatic region review | — |
| Compact house | Automatic editor | 1 → 9 |
| Furnished house | Automatic editor | 1 → 8 |
| Studio apartment | Automatic editor | 1 → 7 |
| Two-bedroom apartment | Automatic editor | 1 → 8 |
| Three-bedroom apartment | Automatic editor | 1 → 8 |
| Multi-unit apartment | Automatic editor | 1 → 8 |
| Four-bedroom villa | Automatic editor | 1 → 8 |
| Small office | Automatic editor | 1 → 8 |
| Larger office | Automatic editor | 1 → 8 |
| Courtyard house | Automatic region review | — |
| Native-inch ranch | Automatic evidence review | — |
| Reinforced-concrete beam layout | Automatic architectural-role review | — |
| Apartment, explicit metres | Region review | — |
| Apartment, explicit metres and region | Editor, zero-room draft | 1 → 7 |

Linux verification passed 138 CAD cases, 2 worker fault cases, 63 shared unit and 2 property cases, 28 backend unit cases, 7 backend review cases and 11 Mongo publication cases. Frontend type checks and 10 Linux editor unit cases passed. Chrome passed seven editor stories, nine Babylon cases and eight source-viewer cases. An initial publication assertion expected the previous generic error wording. The updated assertion passed with the new guidance. The first matrix attempt also supplied a 2000 mm window height over a 900 mm sill with a 2800 mm ceiling. The editor blocked that invalid edit. The replay used a valid individual window override.

The isolated Compose deployment remains healthy at `http://127.0.0.1:8082` with its existing volumes. The existing application remains healthy on port 8080, and its services and volumes were preserved. These are the running image digests for application revision `97a7de141496e85f9d77caa237138352997a544a`.

| Service | Manifest digest |
| --- | --- |
| Frontend | `sha256:b07519a636ef663c52d86c9287799183ab3eb27ed8313b5d9b8d5823cb62c994` |
| API | `sha256:02bdd095589a60f60a3160819f53dfb38117e7728a23f46717a02e671438c0c5` |
| Worker | `sha256:730530ed676e08681eade89302e8a2af36d0893a1464fde5dd946a414863ffcf` |

### Replay

Run from the retained ignored verification checkout with Node 24.22.3, Docker Desktop Linux and local Edge or Chrome. The Compose override tags frontend, API and worker with application revision `97a7de141496e85f9d77caa237138352997a544a`. The existing disposable env file contains the verification project's credentials. It stays private.

```powershell
$out = 'C:/Users/marke/Workspace/S2D/sd-v3-final/datasets/cad/.agent22'
Set-Location "$out/source"
$compose = @('-p','sd-agent22-v3-8082','--env-file','../.env.agent22','-f','compose.yaml','-f','../compose.post-fix.yaml')
docker compose @compose config --images
docker compose @compose build frontend api worker
docker compose @compose up -d --no-build --pull never --wait

npm --prefix shared ci
npm --prefix shared run build
npm --prefix frontend ci
$env:SD_PRODUCT_URL = 'http://127.0.0.1:8082'
$env:SD_PRODUCT_BROWSER = 'msedge'
$env:SD_CAD_ACCEPTANCE = '1'
$env:SD_CAD_V3_ACCEPTANCE = '1'
$env:SD_CAD_V3_MATRIX = "$out/matrix.trials.json"
$env:SD_PRODUCT_OUTPUT_DIR = "$out/browser-post-fix-replay"
Push-Location frontend
npx playwright test --config e2e/playwright.config.ts --grep '@cad-v3'
Pop-Location
```

See the [Agent 22 report](CAD_V3_AGENT22_REPORT.md#runtime-and-reproduction) for the locked Linux test image, preservation of fixture bytes and the isolated MongoDB and worker invocation. Local artifacts include `browser-post-fix`, `browser-post-fix-matrix`, `post-fix-existing-projects.log`, `post-fix-exact-reproduction.log` and the app, persistence, and CAD build and test logs.

## Extraction handoff

- Office 704 still produces 18 wall hosts, zero doors, one window, one provisional room and two open-loop findings. The south glazing run and door candidates lack eligible hosts. Office scale remains supported by the authored dimensions in the Agent 22 audit.
- Apartment-413201 still resolves metres and reaches automatic region review. The explicit full-floor trial still publishes 116 wall hosts, 12 doors and zero rooms with unresolved opening candidates and gaps. Its distinct plan wings and circulation still need an independently reviewed region and supported aperture hosts.
- The studio and small office still expose partitions terminating at glazing. Authoring an extra wall or choosing a window junction from the extraction alone would exceed the evidence. The affected drafts remain saveable and the relevant geometry warnings remain visible.
- The correction leaves the producer and source recognition logic unchanged. No additional independent architectural truth or production DWG qualification was established. Full CAD release remains on hold.
