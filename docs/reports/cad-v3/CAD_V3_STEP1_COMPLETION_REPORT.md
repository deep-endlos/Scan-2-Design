# CAD V3 step 1 completion report

Branch `fix/cad-v3-step1-completion`, based on `integration/cad-v3` at `fdbe68ba`. Unmerged and unpushed. Step 1 was conditionally accepted; this report includes the closeout. Assumptions are in [ASSUMPTIONS.md](../../sd/ASSUMPTIONS.md#cad-v3-step-1-assumptions). The `residential_defaults_v1` values are unchanged provisional development defaults pending product-owner approval.

Final code commit: `e79558f9`. The 8083 images are built from `03447484`; the only later code change is the e2e test file `frontend/e2e/cad.spec.ts`, which no image contains. The commit that updates this report and ASSUMPTIONS follows `e79558f9`.

## Outcome

| Goal                                                                 | Result                                                                                                                                                                                                  |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| House reaches Design Studio by confirming suggestions                | Yes. 3 decisions after upload (baseline: 5).                                                                                                                                                            |
| Apartment-413201 reaches the editor in ≤ 2 actions after upload      | Yes. 2 actions: click the suggested floor plan, then Continue.                                                                                                                                          |
| Courtyard house: same, or a clear message                            | Same: 2 actions to the editor. Its recognition is weak (see [recognition issues](#unfixed-recognition-issues)).                                                                                         |
| Ranch reaches the editor automatically; approximate links noted once | Yes. 0 actions; the notice appears exactly once.                                                                                                                                                        |
| Authored-handle drawings unchanged                                   | Yes. Published drafts and traces of all 12 editor-reaching drawings are byte-identical before and after.                                                                                                |
| RC beam layout gives a plain message and offers                      | Yes. After the closeout: "We couldn't tell what this drawing shows", with "Choose the layers myself" and "Upload another file". It no longer claims the file is not a floor plan.                       |
| 8082 data reads under this branch                                    | Yes. 111 projects, 295 versions and 255 traces load, parse and validate. At closeout, on the final images, all 188 projects, 739 versions and 661 traces in the 8083 database (copied plus new) do too. |

## Closeout

| Task                     | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Engine identity       | `CAD_V3_ENGINE_VERSION` is now `0.1.0-v3.3` in [cad-v3-config.ts](../../../backend/src/worker/source/cad-v3-config.ts) and [publication_v3.py](../../../cad-engine/src/cad_engine/publication_v3.py). `0.1.0-v3.2` is recorded as a historical identity. Stored records keep their own identity; the 8083 database now holds evidence from both (104 at v3.2, 30 at v3.3), and all of it loads. [cad-v3-compare-publications.mjs](../../../scripts/cad-v3-compare-publications.mjs) treats `engineVersion` and `configSha256` as version metadata and compares everything else byte for byte. |
| 2. Ceiling changes       | Unaccepted suggestions follow the ceiling. Accepted column and beam defaults that no longer match become proposals, which block 3D and are marked "Suggested default, needs reconfirming". One "Reconfirm suggested dimensions" click stores the new values under a new shared confirmation id. Door and window defaults stay unless they no longer fit. Measured and entered values are never proposed or changed. Nothing stored is rewritten. New `STRUCTURE_ABOVE_CEILING` validation; beam/opening clash detection is the existing check.                                                |
| 3. Typed values          | Any value submitted through the feature form is `user_confirmed` ("Entered by you"), even when it equals the default. Only the bulk action records `assumed`.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 4. Unrecognised drawings | `AMBIGUOUS_ROLE` now reads "We couldn't tell what this drawing shows" and says the file may still be a floor plan. The engine has no positive drawing-type classification, so nothing is labelled structural.                                                                                                                                                                                                                                                                                                                                                                                 |
| 5. Omitted suites        | Phase 3A browser 7 + 1 restart-resume passed; CAD V2 browser 4 passed; `test:infra` 7 passed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 6. Defaults              | `residential_defaults_v1` values unchanged, recorded as provisional.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 7. 8083                  | Rebuilt at `03447484` and reverified (below). 8080 and 8082 untouched.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

### 1. Engine identity and regression comparison

Running the comparison tool on engine snapshots from `fdbe68ba` (v3.2) and the closeout (v3.3) gave:

- **Content identical, only `engineVersion` and `configSha256` changed:**
  - all 12 editor-reaching development drawings;
  - apartment-metre-region-probe;
  - the courtyard and RC-beam reviews;
  - all 7 intake files.

  The run used `--require-identical` for the 12 drawings, and its exit code was 0.

- **Content changed, as intended:** the ranch (now extracts, with derived refs), and Apartment and apartment-metre-probe (added `candidateRegionsWcs`).
- No geometry or evidence ID depends on the engine identity; `configSha256` changes only because it includes the engine version. The config profile is unchanged.

### 2. Ceiling-change behaviour

- [cad-design-defaults.ts](../../../shared/src/contracts/cad-design-defaults.ts) offers no default that would reach above the ceiling.
- In [cad-v3-draft.ts](../../../shared/src/contracts/cad-v3-draft.ts), `needsCadReconfirmation` is true for an `assumed` value that no longer equals its policy at the current ceiling. Such features join the existing `openingElevationIds` / `structuralElevationIds` dependencies, so the dependency payload's shape is unchanged.
- In [cad-structure.ts](../../../shared/src/scene/cad-structure.ts), `cadCeilingIssues` reports any active column or beam above the ceiling, whatever its origin. [cad-validation.ts](../../../backend/src/repositories/cad-validation.ts) adds it to CAD validation.
- [CadDraftFields.tsx](../../../frontend/src/editor2d/CadDraftFields.tsx) and [cad-dimension-suggestions.ts](../../../frontend/src/editor2d/cad-dimension-suggestions.ts) provide the reconfirm panel, the stale marker and the typed-value rule.
- The existing editor guard already refuses a ceiling below any opening top ("The ceiling would be below the top of an opening."). So in the UI, door and window defaults cannot be made invalid by a ceiling change; the shared rule covers drafts that arrive another way.
- Live house run on 8083:
  - after accepting at 2700 mm, raising the ceiling to 2800 mm kept every stored value and flagged only the 3 structures (1 beam, 2 columns);
  - one click reconfirmed them at 0–2800 and 2500–2800 under a new batch id;
  - 2000 mm was refused by the guard;
  - lowering to 2400 mm again flagged only the 3 structures;
  - doors and windows were never touched.

### 4. Unrecognised drawings

The engine raises `AMBIGUOUS_ROLE` when it selects no architectural wall group. The review payload has layer names and unresolved-evidence codes, but no classification of the kind of drawing. Deriving one would be new recognition logic, which is out of scope. The copy therefore treats every `AMBIGUOUS_ROLE` as uncertain recognition and offers the layer picker first.

## Changes by item

### A. Assumed vertical evidence

- [cad-v3-draft.ts](../../../shared/src/contracts/cad-v3-draft.ts) adds `status: "assumed"`, which carries `policyId`, datum, `bottomMm`, `topMm`, `confirmationId` and `sourceRefs`. Readiness, dependencies and scene projection treat it as known, like `user_confirmed`. `matchesCadDesignDefault` checks a value against its policy.
- [cad-v3-publication.ts](../../../shared/src/contracts/cad-v3-publication.ts) stops an extraction from publishing `assumed`.
- [cad-publication.ts](../../../backend/src/repositories/cad-publication.ts) enforces three rules:
  - A saved assumption with the same confirmation id must be unchanged.
  - A new assumption must equal the policy value for its feature kind at the current ceiling.
  - An assumption may not replace measured evidence on unchanged geometry.

  Violations return `CAD_V3_INVALID_DRAFT` with category `protected_evidence`, the feature id and the field.

- In the editor ([CadDraftFields.tsx](../../../frontend/src/editor2d/CadDraftFields.tsx), [PlanEditor.tsx](../../../frontend/src/editor2d/PlanEditor.tsx), [cad-dimension-suggestions.ts](../../../frontend/src/editor2d/cad-dimension-suggestions.ts), [app.css](../../../frontend/src/app.css)):
  - "Accept all suggested dimensions" stores all openings and non-dismissed structures under one shared confirmation id.
  - "Confirm all structural alerts" sits in a "Structural alerts" region.
  - Each value carries a marker: "Suggested default", "Measured from drawing", "Entered by you" or "Not in the drawing".
  - A typed value is always `user_confirmed` (closeout; it previously became `assumed` when it equalled the default).
  - A ceiling edit refreshes unaccepted proposals. Accepted ceiling-dependent assumptions need one bulk reconfirmation (closeout).

### B. Shared defaults policy

[cad-design-defaults.ts](../../../shared/src/contracts/cad-design-defaults.ts) defines the frozen `residential_defaults_v1`:

| Feature             | Default                                   |
| ------------------- | ----------------------------------------- |
| Ceiling             | 2700 mm (`DEFAULT_CEILING_HEIGHT_MM`)     |
| Door, arch, opening | 0–2100 mm                                 |
| Window              | sill 900 mm, height 1200 mm (900–2100 mm) |
| Column              | floor to ceiling                          |
| Beam                | 300 mm deep below the ceiling             |

- `suggestedRange(kind, ceiling, policy)` is pure, and `cadDesignDefaultsPolicy(id)` looks a policy up by id.
- With the ceiling at or below 300 mm, beams get no default; below 2100 mm, doors, arches, openings and windows get none (closeout). With no ceiling, the policy's own ceiling is used.
- The frontend imports this policy and keeps no copy of its own.
- Tests in [cad-v3-step1.test.ts](../../../shared/src/contracts/cad-v3-step1.test.ts) cover every kind, a ceiling below the beam depth, and ceiling changes.

### C. One-step region review

- Engine changes:
  - [classification.py](../../../cad-engine/src/cad_engine/extraction/classification.py) and [integration_v3.py](../../../cad-engine/src/cad_engine/extraction/integration_v3.py) return the ranked candidate groups `select_region` already computes. Its decisions are unchanged.
  - [publication_v3.py](../../../cad-engine/src/cad_engine/publication_v3.py) publishes `inspection.candidateRegionsWcs`, at most 8 and suggested first. It does so only for an `AMBIGUOUS_REGION` review with more than one candidate.
- Frontend ([CadV3Review.tsx](../../../frontend/src/flow/CadV3Review.tsx), [CadDrawingPanel.tsx](../../../frontend/src/flow/CadDrawingPanel.tsx), [ProjectPage.tsx](../../../frontend/src/pages/ProjectPage.tsx)):
  - The review says "Choose the floor plan" and "We found more than one drawing on this sheet. Click the floor plan to use."
  - Candidates are outlined on the source drawing, with the suggested one preselected. Clicking a box or its "Floor plan N" button selects it.
  - "Draw the area" drags a rectangle as a fallback.
  - Continue sends the region as the user override `regionWcs`.
  - Internal codes are not shown. Units, wall style, layers and the previous importer sit under "More options".

### D. Drawings without handles

- **Where the ranch was rejected.** In `ingest/source.py` (`inspect_source`), entities without group-5 handles were counted as `unhandled` and never indexed. `ingest/reader.py` (`Reader.draw`) then skipped every entity whose handle was not indexed. The ranch (AC1009, 236 entities, none with handles) therefore produced no records and ended in `AMBIGUOUS_ROLE`.
- **Fix.** [source.py](../../../cad-engine/src/cad_engine/ingest/source.py) keeps handle-less records with their file ordinal and block. [reader.py](../../../cad-engine/src/cad_engine/ingest/reader.py) pairs each one with its parsed entity, only where the container and entity type agree in file order. Each paired entity gets a derived reference:
  - The handle is `"~" + sha256("scan-design/cad-derived-ref/1\n{file sha256}\n{ordinal}\n{type}\n")[:16]`.
  - It carries `provenance: "derived"` and the ordinal.
  - `~` cannot occur in an authored hex handle, so a derived reference never looks authored.
  - Unpaired records keep the old behaviour.
- **Contracts.** [cad.ts](../../../shared/src/contracts/cad.ts), [cad-v3-draft.ts](../../../shared/src/contracts/cad-v3-draft.ts), [records.py](../../../cad-engine/src/cad_engine/contracts/records.py) and [wire.py](../../../cad-engine/src/cad_engine/contracts/wire.py) accept a derived variant beside the authored one.
- **UI.** [CadDraftReview.tsx](../../../frontend/src/flow/CadDraftReview.tsx) says once: "This drawing has no entity handles, so links to the source drawing are approximate."
- **Tests.** [test_v3_derived_refs.py](../../../cad-engine/tests/test_v3_derived_refs.py) covers the token format, determinism, dependence on the file bytes, the unchanged authored shape, ranch publication and Apartment candidates.

### E. Plain terminal reviews

[CadV3Review.tsx](../../../frontend/src/flow/CadV3Review.tsx) gives each terminal review state a plain heading:

| Review state          | Heading                                               |
| --------------------- | ----------------------------------------------------- |
| `AMBIGUOUS_ROLE`      | "We couldn't tell what this drawing shows" (closeout) |
| `AMBIGUOUS_UNITS`     | "Which unit was this drawing made in?"                |
| `AMBIGUOUS_WALL_MODE` | "How are the walls drawn?"                            |
| `INCOMPLETE_TOPOLOGY` | "We couldn't find the walls"                          |
| Any other             | "We need a little help with this drawing"             |

- For `AMBIGUOUS_ROLE`, the text says the walls could not be recognised and the file may still be a floor plan. It offers "Choose the layers myself", and "Upload another file" for other drawings such as structural or services layouts.
- Every review offers "Upload another file", which asks for confirmation before resetting the source.
- Errors are plain sentences.

## Contract additions and compatibility

Every addition is an optional field, a new union member or a new enum value. No existing field or value changed, and no migration is needed. The engine identity moved to `0.1.0-v3.3`; stored records keep theirs.

| Addition                                                                                                                                          | Why old data still reads                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Vertical evidence `status: "assumed"`                                                                                                             | A new union member. Stored versions never contain it.                                                                          |
| Entity and source refs: derived variant `{handle: "~hex16", provenance: "derived", ordinal}`, also allowed in insert-path steps                   | The authored variant is unchanged, so authored refs parse as before.                                                           |
| `inspection.candidateRegionsWcs` (optional, at most 8)                                                                                            | Optional. Old reviews omit it.                                                                                                 |
| `CadDesignDefaultsPolicy`, `suggestedRange`, `matchesCadDesignDefault`, `needsCadReconfirmation`, `isCeilingDependentDefault`, `cadCeilingIssues` | New exports only.                                                                                                              |
| Validation issue code `STRUCTURE_ABOVE_CEILING`                                                                                                   | New enum value. Stored reports never contain it.                                                                               |
| Producer identity `0.1.0-v3.3`                                                                                                                    | Only new extractions are checked against it. Stored drafts and traces keep `0.1.0-v3.2` and its `configSha256` and still load. |

- Stale-assumption gating reuses the existing dependency lists, so the `CAD_V3_3D_DEPENDENCIES` details keep their three keys. The copied 8082 data contains no `assumed` values, so no stored version gains a new dependency.
- **Proof on real data:** the 8082 database was copied read-only with `mongodump` and restored into the 8083 Mongo. This branch's repository code and schemas were then run against it:

| Check                      | Result                                                                                                                                                                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Projects                   | 111 / 111 load and match `projectDetailsSchema`                                                                                                                                                                                                    |
| Floorplan versions         | 295 / 295 load, match `floorplanVersionSchema`, parse and run review validation without error (121 pass validation; the others report their own geometry issues)                                                                                   |
| CAD V3 versions            | 255, all with traces that load and match `cadStoredEvidenceSchema`                                                                                                                                                                                 |
| HTTP reads on 8083 vs 8082 | Identical status counts: project 111×200, versions 111×200, floorplan 88×200 + 23×404 (no floorplan on 8082 either), latest trace 75×200                                                                                                           |
| Closeout, final images     | All 188 projects, 739 versions and 661 traces now in the 8083 database load, parse and validate. This includes 16 versions with derived refs and 402 assumed verticals. HTTP: 188 projects ×200, latest trace 134×200, floorplan 158×200 + 30×404. |

## Action counts

| Drawing                                                         | Before (fdbe68ba)                                                                        | After                                                                                                                                    |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| House, decisions after upload (the earlier report's definition) | 5: ceiling, accept openings, confirm each of 3 structures                                | **3**: confirm height, accept all suggested dimensions, confirm all structural alerts                                                    |
| House, full path to Design Studio                               | not counted earlier                                                                      | 3 decisions + 0 room typings (all 5 rooms arrive typed) + 4 flow clicks (layout validation, generate 3D, final validation, continue) = 7 |
| Apartment-413201, upload → editor                               | Stopped at region review. The matrix reached the editor only via an API region override. | **2** (click Floor plan 1, Continue)                                                                                                     |
| Courtyard house, upload → editor                                | Stopped at region review                                                                 | **2**                                                                                                                                    |
| Native-inch ranch, upload → editor                              | Stopped at `AMBIGUOUS_ROLE`; no path to the editor                                       | **0** (automatic)                                                                                                                        |

## Development matrix (Edge, 8083, fresh uploads)

The closeout reran all 18 trials on the final images, and all passed. Every count is identical to the first step-1 run; times are from the closeout run. For each drawing that reaches the editor, the test:

1. saved unchanged and confirmed a new ceiling;
2. edited an opening, reviewed a structure and changed a room type, where present;
3. edited a wall, then undid and redid the edit;
4. reloaded, and checked node, wall, opening and structural IDs plus the immutable trace.

| Trial                                            | End state                                  | Actions | Walls | Doors | Windows | Rooms | Findings | Worker ms | Upload→editor ms |
| ------------------------------------------------ | ------------------------------------------ | ------- | ----- | ----- | ------- | ----- | -------- | --------- | ---------------- |
| rectangle                                        | editor                                     | 0       | 4     | 0     | 0       | 1     | 4        | 1158      | 2843             |
| house                                            | editor                                     | 0       | 15    | 5     | 7       | 5     | 1        | 1389      | 2729             |
| office-704                                       | editor                                     | 0       | 18    | 0     | 1       | 1     | 57       | 5168      | 6569             |
| apartment                                        | editor via region                          | 2       | 48    | 5     | 0       | 0     | 63       | 1831      | 6281             |
| compact-house                                    | editor                                     | 0       | 24    | 5     | 6       | 4     | 50       | 1423      | 2704             |
| furnished-house                                  | editor                                     | 0       | 60    | 5     | 8       | 5     | 26       | 1880      | 3014             |
| studio-apartment                                 | editor                                     | 0       | 12    | 2     | 2       | 0     | 4        | 1359      | 2796             |
| two-bedroom-apartment                            | editor                                     | 0       | 42    | 6     | 8       | 5     | 15       | 2071      | 3735             |
| three-bedroom-apartment                          | editor                                     | 0       | 19    | 6     | 7       | 6     | 8        | 1619      | 3146             |
| multi-unit-apartment                             | editor                                     | 0       | 50    | 9     | 16      | 7     | 64       | 2320      | 4128             |
| four-bedroom-villa                               | editor                                     | 0       | 69    | 11    | 13      | 8     | 63       | 2311      | 4050             |
| small-office                                     | editor                                     | 0       | 23    | 7     | 7       | 5     | 11       | 1619      | 2703             |
| larger-office                                    | editor                                     | 0       | 33    | 6     | 16      | 4     | 73       | 2737      | 3814             |
| courtyard-house                                  | editor via region                          | 2       | 13    | 0     | 0       | 0     | 12       | 1826      | 6323             |
| native-inch-ranch                                | editor, derived-link notice                | 0       | 38    | 5     | 5       | 2     | 22       | 1510      | 2644             |
| reinforced-concrete-beam-layout                  | "We couldn't tell what this drawing shows" | —       |       |       |         |       |          | 1751      |                  |
| apartment-metre-probe (API unit override)        | "Choose the floor plan"                    | —       |       |       |         |       |          | 2035      |                  |
| apartment-metre-region-probe (API region + unit) | editor                                     | 0       | 116   | 12    | 0       | 0     | 119      | 1890      | 5893             |

The two region rows' upload→editor times include the user's two clicks. Saved edits produced versions v6–v9 from v1. Reload matched in every case.

**Byte-for-byte check.** See [Closeout §1](#1-engine-identity-and-regression-comparison). Version metadata is separated from content; all 12 editor-reaching drawings are content-identical to `fdbe68ba`.

## Intake smoke (holdout; observed only, nothing tuned)

The closeout uploaded every file in `datasets/cad/intake/innerscene/raw/` fresh on 8083 in Edge, on the final images. All 7 reached the editor automatically and passed the same edit, save and reload checks. Counts match the engine snapshot and the first step-1 run exactly. Files are identified by the last 8 characters of their names.

| File      | End state | Actions | Walls | Doors | Windows | Rooms | Findings | Worker ms | Upload→editor ms |
| --------- | --------- | ------- | ----- | ----- | ------- | ----- | -------- | --------- | ---------------- |
| …965393cc | editor    | 0       | 113   | 26    | 22      | 25    | 113      | 2699      | 4404             |
| …7cf75b90 | editor    | 0       | 16    | 2     | 0       | 0     | 216      | 1957      | 2772             |
| …23ff71fb | editor    | 0       | 27    | 7     | 10      | 4     | 41       | 1736      | 3014             |
| …9ca8fb14 | editor    | 0       | 13    | 3     | 1       | 2     | 30       | 1870      | 2813             |
| …be438ccd | editor    | 0       | 9     | 1     | 1       | 1     | 27       | 1611      | 2587             |
| …975d7242 | editor    | 0       | 85    | 26    | 19      | 14    | 132      | 2780      | 3762             |
| …6fc66143 | editor    | 0       | 10    | 0     | 0       | 0     | 274      | 2672      | 3805             |

## Tests

Closeout results at the final commit. Host commands run on Windows; Linux runs use the step-1 images built at `03447484`.

| Suite                    | Command                                                                                                                                                                                                                                                                                                                                                     | Result                                                                                                                                                                                                                                                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared                   | `cd shared && npm run typecheck && npm run lint && npx vitest run --maxWorkers=1 && npm run test:property`                                                                                                                                                                                                                                                  | 86 unit + 2 property passed (5 new ceiling tests). With default parallel workers, vitest twice failed to start its workers ("failed to find the runner") before running any test; the same flake hit the backend earlier. With one worker the suite is stable.                                                          |
| Backend                  | `cd backend && npm run typecheck && npm run lint && npx vitest run --maxWorkers=1`                                                                                                                                                                                                                                                                          | 43 passed (4 new ceiling tests)                                                                                                                                                                                                                                                                                         |
| Backend review           | `npx vitest run --config vitest.review.config.ts`                                                                                                                                                                                                                                                                                                           | 7 passed                                                                                                                                                                                                                                                                                                                |
| Backend infra            | `npm --prefix backend run test:infra` in a QA image built from my copy of the Agent 22 `linux-tests.Dockerfile` (shared and backend only), on `sd-step1-v3-8083_sd`, with the 8083 API environment minus `S3_BROWSER_ENDPOINT` (so storage uses `rustfs:9000` inside the network)                                                                           | 7 passed. The first attempt kept `S3_BROWSER_ENDPOINT=127.0.0.1:8083`, which is unreachable from a container: 6 failed with `ECONNREFUSED`.                                                                                                                                                                             |
| Publication (real Mongo) | `node --test test/cad/publication-contract.mjs` in a fresh `sd-step1/api:03447484…` container on the 8083 network (own random database, dropped)                                                                                                                                                                                                            | 11 passed                                                                                                                                                                                                                                                                                                               |
| Comparison tool          | `node --test scripts/cad-v3-compare-publications.test.mjs`                                                                                                                                                                                                                                                                                                  | 3 passed                                                                                                                                                                                                                                                                                                                |
| Frontend                 | `cd frontend && npm run typecheck && npm run lint && npm test && npm run build`                                                                                                                                                                                                                                                                             | 10 passed; build ok                                                                                                                                                                                                                                                                                                     |
| Editor stories           | `SD_EDITOR_BROWSER_EXECUTABLE=<Chrome> npm run test:editor`                                                                                                                                                                                                                                                                                                 | 7 passed. The CAD story now checks that a typed default stays "Entered by you", and that the stale-beam reconfirm keeps the window and the typed door.                                                                                                                                                                  |
| Viewer                   | `npm run test:viewer`                                                                                                                                                                                                                                                                                                                                       | 9 passed                                                                                                                                                                                                                                                                                                                |
| CAD source viewer        | `CAD_CHROME=<Chrome> node src/cad-source/test/run-browser-tests.mjs`                                                                                                                                                                                                                                                                                        | 8 passed (step-1 run; the closeout did not change this code)                                                                                                                                                                                                                                                            |
| Linux CAD engine         | `/opt/sd-cad/bin/python -B -m unittest discover -s cad-engine/tests -q` in `sd-step1/worker:03447484…`, read-only source, tmpfs copy, `CAD_REQUIRE_DATASETS=1 CAD_EXTRACTION_REAL=1 CAD_VALIDATE_WIRE=1`                                                                                                                                                    | 143 ran, OK                                                                                                                                                                                                                                                                                                             |
| Linux worker adapter     | `node --test backend/test/cad/worker-faults.mjs`, same container (image's own v3.3 producer)                                                                                                                                                                                                                                                                | 2 passed                                                                                                                                                                                                                                                                                                                |
| CAD V2 browser (Edge)    | 8083 restarted with `CAD_V3_ENABLED=false CAD_V2_ENABLED=true` (copy of my env file); `SD_CAD_ACCEPTANCE=1 npx playwright test --config e2e/playwright.config.ts --grep '@cad '`                                                                                                                                                                            | 4 passed                                                                                                                                                                                                                                                                                                                |
| Phase 3A browser (Edge)  | 8083 restarted with both CAD flags off, `PRESIGN_TTL_SECONDS=25`, and my ignored copy of the Agent 22 storage-fault override on 127.0.0.1:18083. Ran with `SD_E2E_STORAGE_FAULT_URL` and `SD_COMPOSE_CHECKPOINT` set, `--grep-invert '@compose-resume'`; then stopped and started only `sd-step1-v3-8083` (volumes kept) and ran `--grep '@compose-resume'` | 7 passed, then 1 passed                                                                                                                                                                                                                                                                                                 |
| Live CAD V3 (Edge)       | 8083 back in V3 mode; `SD_CAD_ACCEPTANCE=1 SD_CAD_V3_ACCEPTANCE=1 ... --grep '@cad-v3 '`                                                                                                                                                                                                                                                                    | 7 passed after one fix. The new ceiling-change test first expected a 2000 mm ceiling to save, but the existing opening-height guard refuses it. I changed the test to assert the refusal and lower to 2400 mm instead (`e79558f9`), and it passed. The other 6 passed first time; house minimal path still 3 decisions. |
| Matrix (Edge)            | same, plus `SD_CAD_V3_MATRIX=<private 18-trial file>` and `--grep '@cad-v3-matrix'`                                                                                                                                                                                                                                                                         | 18 passed                                                                                                                                                                                                                                                                                                               |
| Intake smoke (Edge)      | same, with the private 7-file intake trials                                                                                                                                                                                                                                                                                                                 | 7 passed                                                                                                                                                                                                                                                                                                                |

## Runtime on 8083

- Compose project `sd-step1-v3-8083`, with env file `../sd-v3-step1-local/.env.step1` (`CAD_V3_ENABLED=true`, `CAD_V2_ENABLED=false`, `PRESIGN_TTL_SECONDS=120`) and the ignored override `../sd-v3-step1-local/compose.step1.yaml` (a copy of the `.agent22/compose.post-fix.yaml` pattern; the original was not edited).
- Final images, each labelled `org.opencontainers.image.revision=03447484adba7e88a3b16492dd039df4d32ebe10`:

| Image                                                                       | Image ID                                                                  |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `sd-step1/api:03447484adba7e88a3b16492dd039df4d32ebe10` (also storage-init) | `sha256:83559bfc116e968a33f795c2379d3070209e1e67f69199c9f6688097b1cb769a` |
| `sd-step1/worker:03447484adba7e88a3b16492dd039df4d32ebe10`                  | `sha256:ac4fc6941a09c9057223d5ad34077a13fa873922c6682ef525ac648172540123` |
| `sd-step1/frontend:03447484adba7e88a3b16492dd039df4d32ebe10`                | `sha256:b0bf7c3574c1dd274937b349d87d390b858b1d668195707129bf72f598c65fb4` |

- The worker image reports `CAD_V3_ENGINE_VERSION = "0.1.0-v3.3"`. The QA image `sd-step1/qa:03447484…` was used only for `test:infra`.
- The V2 and Phase 3A runs temporarily restarted the same project with copies of the env file and, for Phase 3A, a `storage-fault` service. The stack was then returned to V3 with `--remove-orphans`, removing the fault service.
- After all runs, read-only GET checks showed that 8080 (`sd-cad-local`, 9 projects) and 8082 (`sd-agent22-v3-8082`, 111 projects) serve exactly as before, and their containers have been up for 5 hours. I touched no containers, images, volumes or env files of either stack.

## Unfixed recognition issues

These are recorded only; no extraction heuristics were changed.

- **Apartment-413201.** The sheet holds two mirrored dwelling units and a shared core, and the ranked candidates are the two halves plus a sliver. The suggested region gives 48 walls, 5 doors, no windows and no rooms, with 63 findings. No candidate spans the whole plate. Even with the API unit and region override, the result has 0 windows and 0 rooms.
- **Courtyard house.** It reaches the editor in 2 actions, but with 13 walls, no openings and no rooms. Its ambiguity comes from an overlapping plan and section view, so it has no ranked alternatives.
- **Ranch.** It extracts, but leaves 22 findings, including `INCOMPLETE_TOPOLOGY`, `MISSING_WALL_FACE` and `NO_ELIGIBLE_HOST`. It has 2 rooms.
- **Office 704.** 18 walls, no doors, 1 room, 57 findings.
- **Studio.** No rooms. Studio and small office still have partitions that end at glazing, as in the earlier report.
- **Intake holdouts.** …6fc66143 (10 walls, no openings or rooms, 274 findings) and …7cf75b90 (16 walls, no rooms, 216 findings) are weak.

## Not verified and remaining limitations

- The derived-ref pairing has been tested on one real handle-less drawing (the ranch) and on synthetic R12 files only.
- No drawing is positively classified as structural; the engine has no such classification. Telling a structural drawing from an unrecognised floor plan would need recognition work.
- Through the UI, a door or window default cannot become invalid by a ceiling change, because the existing guard refuses the ceiling first. The shared and backend rules for that case are unit-tested only.
- Clearance between reconfirmed beams and doors was exercised on the house and in unit tests, not on other drawings.
- Under default parallel workers, vitest on Windows sometimes fails to start its workers. Suites were run with one worker.
- The defaults remain provisional pending product-owner approval.
- Recognition issues above are unchanged.

## Commits

```
e79558f9 test(cad): cover ceiling changes against the opening-height guard
03447484 fix(frontend): stop calling unrecognised drawings "not a floor plan"
dff3443b feat(frontend): reconfirm stale defaults in one step and keep typed values as entered
027c989c feat(shared): reconfirm ceiling-dependent defaults and flag structure above ceiling
73538696 feat(cad-engine): bump CAD V3 engine identity to 0.1.0-v3.3
411ee39c docs(cad): report CAD V3 step 1 completion and record its assumptions
a8fcdc91 test(cad): count only untyped rooms on the house minimal path
5c35d096 test(cad): cover assumed defaults, region step and plain review copy
f86525d2 feat(frontend): say once when source links are approximate
c0840117 feat(frontend): turn CAD review states into plain-language steps
e3153606 style(frontend): format the vertical origin type
60379c93 feat(frontend): keep accepted defaults identifiable as assumptions
813f5967 feat(backend): verify accepted design defaults against their policy
0d4a578c feat(cad-engine): expose ranked candidate regions on region review
df36238e feat(cad-engine): derive honest source refs for handle-less entities
88e0fec2 feat(shared): add CAD defaults policy and additive V3 contract variants
```

The commit that updates this report and ASSUMPTIONS follows `e79558f9`.
