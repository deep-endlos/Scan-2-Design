# CAD V3 step 1 completion report

Branch `fix/cad-v3-step1-completion`, based on `integration/cad-v3` at `fdbe68ba`. Unmerged and unpushed. Assumptions are in [ASSUMPTIONS.md](../../sd/ASSUMPTIONS.md#cad-v3-step-1-assumptions); every product default in them is pending product-owner confirmation.

## Outcome

| Goal                                                                 | Result                                                                                                          |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| House reaches Design Studio by confirming suggestions                | Yes. 3 decisions after upload (baseline: 5).                                                                    |
| Apartment-413201 reaches the editor in ≤ 2 actions after upload      | Yes. 2 actions: click the suggested floor plan, then Continue.                                                  |
| Courtyard house: same, or a clear message                            | Same: 2 actions to the editor. Its recognition is weak (see [recognition issues](#unfixed-recognition-issues)). |
| Ranch reaches the editor automatically; approximate links noted once | Yes. 0 actions; the notice appears exactly once.                                                                |
| Authored-handle drawings unchanged                                   | Yes. Published drafts and traces of all 12 editor-reaching drawings are byte-identical before and after.        |
| RC beam layout gives a plain message and offers                      | Yes. "This doesn't look like a floor plan", with "Upload another file" and "Choose the layers myself".          |
| 8082 data reads under this branch                                    | Yes. 111 projects, 295 versions and 255 traces load, parse and validate.                                        |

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
  - A typed override stays `user_confirmed` unless it equals the policy default.
  - A ceiling edit refreshes unaccepted proposals; accepted assumptions carry forward unchanged.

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
- With the ceiling at or below 300 mm, beams get no default. With no ceiling, the policy's own ceiling is used.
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

| Review state          | Heading                                   |
| --------------------- | ----------------------------------------- |
| `AMBIGUOUS_ROLE`      | "This doesn't look like a floor plan"     |
| `AMBIGUOUS_UNITS`     | "Which unit was this drawing made in?"    |
| `AMBIGUOUS_WALL_MODE` | "How are the walls drawn?"                |
| `INCOMPLETE_TOPOLOGY` | "We couldn't find the walls"              |
| Any other             | "We need a little help with this drawing" |

- For `AMBIGUOUS_ROLE`, the text explains that the drawing looks like a structural or other non-floor-plan drawing. It offers "Upload another file" and "Choose the layers myself".
- Every review offers "Upload another file", which asks for confirmation before resetting the source.
- Errors are plain sentences.

## Contract additions and compatibility

Every addition is an optional field or a new union member. No existing field, enum value or version changed, and no migration is needed.

| Addition                                                                                                                        | Why old data still reads                                             |
| ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Vertical evidence `status: "assumed"`                                                                                           | A new union member. Stored versions never contain it.                |
| Entity and source refs: derived variant `{handle: "~hex16", provenance: "derived", ordinal}`, also allowed in insert-path steps | The authored variant is unchanged, so authored refs parse as before. |
| `inspection.candidateRegionsWcs` (optional, at most 8)                                                                          | Optional. Old reviews omit it.                                       |
| `CadDesignDefaultsPolicy`, `suggestedRange`, `matchesCadDesignDefault`                                                          | New exports only.                                                    |

- `CAD_V3_ENGINE_VERSION` (`0.1.0-v3.2`) and the V3 config hash are deliberately unchanged, so authored outputs stay byte-identical. The coordinator should decide whether to bump the version for handle-less lineage; see ASSUMPTIONS.
- **Proof on real data:** the 8082 database was copied read-only with `mongodump` and restored into the 8083 Mongo. This branch's repository code and schemas were then run against it:

| Check                      | Result                                                                                                                                                           |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Projects                   | 111 / 111 load and match `projectDetailsSchema`                                                                                                                  |
| Floorplan versions         | 295 / 295 load, match `floorplanVersionSchema`, parse and run review validation without error (121 pass validation; the others report their own geometry issues) |
| CAD V3 versions            | 255, all with traces that load and match `cadStoredEvidenceSchema`                                                                                               |
| HTTP reads on 8083 vs 8082 | Identical status counts: project 111×200, versions 111×200, floorplan 88×200 + 23×404 (no floorplan on 8082 either), latest trace 75×200                         |

## Action counts

| Drawing                                                         | Before (fdbe68ba)                                                                        | After                                                                                                                                    |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| House, decisions after upload (the earlier report's definition) | 5: ceiling, accept openings, confirm each of 3 structures                                | **3**: confirm height, accept all suggested dimensions, confirm all structural alerts                                                    |
| House, full path to Design Studio                               | not counted earlier                                                                      | 3 decisions + 0 room typings (all 5 rooms arrive typed) + 4 flow clicks (layout validation, generate 3D, final validation, continue) = 7 |
| Apartment-413201, upload → editor                               | Stopped at region review. The matrix reached the editor only via an API region override. | **2** (click Floor plan 1, Continue)                                                                                                     |
| Courtyard house, upload → editor                                | Stopped at region review                                                                 | **2**                                                                                                                                    |
| Native-inch ranch, upload → editor                              | Stopped at `AMBIGUOUS_ROLE`; no path to the editor                                       | **0** (automatic)                                                                                                                        |

## Development matrix (Edge, 8083, fresh uploads)

All 18 trials passed. For each drawing that reaches the editor, the test:

1. saved unchanged and confirmed a new ceiling;
2. edited an opening, reviewed a structure and changed a room type, where present;
3. edited a wall, then undid and redid the edit;
4. reloaded, and checked node, wall, opening and structural IDs plus the immutable trace.

| Trial                                            | End state                             | Actions | Walls | Doors | Windows | Rooms | Findings | Worker ms | Upload→editor ms |
| ------------------------------------------------ | ------------------------------------- | ------- | ----- | ----- | ------- | ----- | -------- | --------- | ---------------- |
| rectangle                                        | editor                                | 0       | 4     | 0     | 0       | 1     | 4        | 1217      | 2372             |
| house                                            | editor                                | 0       | 15    | 5     | 7       | 5     | 1        | 1284      | 2688             |
| office-704                                       | editor                                | 0       | 18    | 0     | 1       | 1     | 57       | 4797      | 6287             |
| apartment                                        | editor via region                     | 2       | 48    | 5     | 0       | 0     | 63       | 1673      | 6140             |
| compact-house                                    | editor                                | 0       | 24    | 5     | 6       | 4     | 50       | 1602      | 2983             |
| furnished-house                                  | editor                                | 0       | 60    | 5     | 8       | 5     | 26       | 1742      | 3607             |
| studio-apartment                                 | editor                                | 0       | 12    | 2     | 2       | 0     | 4        | 1565      | 2743             |
| two-bedroom-apartment                            | editor                                | 0       | 42    | 6     | 8       | 5     | 15       | 1903      | 3287             |
| three-bedroom-apartment                          | editor                                | 0       | 19    | 6     | 7       | 6     | 8        | 1648      | 2912             |
| multi-unit-apartment                             | editor                                | 0       | 50    | 9     | 16      | 7     | 64       | 2368      | 3675             |
| four-bedroom-villa                               | editor                                | 0       | 69    | 11    | 13      | 8     | 63       | 2455      | 3697             |
| small-office                                     | editor                                | 0       | 23    | 7     | 7       | 5     | 11       | 1924      | 3229             |
| larger-office                                    | editor                                | 0       | 33    | 6     | 16      | 4     | 73       | 2398      | 3656             |
| courtyard-house                                  | editor via region                     | 2       | 13    | 0     | 0       | 0     | 12       | 1669      | 5972             |
| native-inch-ranch                                | editor, derived-link notice           | 0       | 38    | 5     | 5       | 2     | 22       | 1703      | 2855             |
| reinforced-concrete-beam-layout                  | "This doesn't look like a floor plan" | —       |       |       |         |       |          | 1355      |                  |
| apartment-metre-probe (API unit override)        | "Choose the floor plan"               | —       |       |       |         |       |          | 2023      |                  |
| apartment-metre-region-probe (API region + unit) | editor                                | 0       | 116   | 12    | 0       | 0     | 119      | 1721      | 5826             |

The two region rows' upload→editor times include the user's two clicks. Saved edits produced versions v6–v9 from v1. Reload matched in every case.

**Byte-for-byte check.** I compared engine snapshots of the published draft, trace, registration and diagnostics at `fdbe68ba` and at this branch, using the Linux worker image.

- Identical: all 12 editor-reaching drawings (rectangle, house, office-704, compact-house, furnished-house, studio, two-bedroom, three-bedroom, multi-unit, villa, small-office, larger-office), plus apartment-metre-region-probe, the courtyard and RC-beam reviews, and all 7 intake files.
- Changed, as intended:
  - **Ranch:** review became `ok`. All 527 of its refs are derived.
  - **Apartment and apartment-metre-probe:** only `candidateRegionsWcs` was added (3 candidates). The rest is deep-equal.

## Intake smoke (holdout; observed only, nothing tuned)

Every file in `datasets/cad/intake/innerscene/raw/` was uploaded fresh on 8083 in Edge. All of them reached the editor automatically, and all passed the same edit, save and reload checks. Counts match the engine snapshot exactly. Files are identified by the last 8 characters of their names.

| File      | End state | Actions | Walls | Doors | Windows | Rooms | Findings | Worker ms | Upload→editor ms |
| --------- | --------- | ------- | ----- | ----- | ------- | ----- | -------- | --------- | ---------------- |
| …965393cc | editor    | 0       | 113   | 26    | 22      | 25    | 113      | 3084      | 4419             |
| …7cf75b90 | editor    | 0       | 16    | 2     | 0       | 0     | 216      | 1677      | 2683             |
| …23ff71fb | editor    | 0       | 27    | 7     | 10      | 4     | 41       | 1843      | 2891             |
| …9ca8fb14 | editor    | 0       | 13    | 3     | 1       | 2     | 30       | 1709      | 2806             |
| …be438ccd | editor    | 0       | 9     | 1     | 1       | 1     | 27       | 2141      | 3559             |
| …975d7242 | editor    | 0       | 85    | 26    | 19      | 14    | 132      | 2804      | 3702             |
| …6fc66143 | editor    | 0       | 10    | 0     | 0       | 0     | 274      | 2049      | 2842             |

## Tests

All run on this branch. Host commands run on Windows; Linux runs use the step-1 images.

| Suite                    | Command                                                                                                                                                                                                                    | Result                                                                                                                                                                                                                                         |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared                   | `cd shared && npm run typecheck && npm run lint && npm test`                                                                                                                                                               | 81 unit + 2 property tests passed                                                                                                                                                                                                              |
| Backend                  | `cd backend && npm run typecheck && npm run lint && npm test`                                                                                                                                                              | 39 passed (includes 11 new in `cad-assumed.test.ts`)                                                                                                                                                                                           |
| Backend review           | `cd backend && npm run test:review`                                                                                                                                                                                        | 7 passed                                                                                                                                                                                                                                       |
| Publication (real Mongo) | `node --test test/cad/publication-contract.mjs` in a fresh `sd-step1/api` container on `sd-step1-v3-8083_sd`, with `SD_CAD_PUBLICATION_TEST_MONGO` set to the 8083 Mongo (the test uses and drops its own random database) | 11 passed                                                                                                                                                                                                                                      |
| Frontend                 | `cd frontend && npm run typecheck && npm run lint && npm test && npm run build`                                                                                                                                            | 10 passed; build ok                                                                                                                                                                                                                            |
| Editor stories           | `SD_EDITOR_BROWSER_EXECUTABLE=<Chrome> npm run test:editor`                                                                                                                                                                | 7 passed                                                                                                                                                                                                                                       |
| Viewer                   | `npm run test:viewer`                                                                                                                                                                                                      | 9 passed                                                                                                                                                                                                                                       |
| CAD source viewer        | `npm run build:cad-source && npm run audit:cad-source && CAD_CHROME=<Chrome> node src/cad-source/test/run-browser-tests.mjs`                                                                                               | 8 passed                                                                                                                                                                                                                                       |
| Linux CAD engine         | `/opt/sd-cad/bin/python -B -m unittest discover -s cad-engine/tests -q` in `sd-step1/worker`, read-only source, tmpfs copy, `CAD_REQUIRE_DATASETS=1 CAD_EXTRACTION_REAL=1 CAD_VALIDATE_WIRE=1`                             | 143 ran, OK                                                                                                                                                                                                                                    |
| Linux worker adapter     | `node --test backend/test/cad/worker-faults.mjs`, same container                                                                                                                                                           | 2 passed                                                                                                                                                                                                                                       |
| Live CAD V3 (Edge)       | `SD_PRODUCT_URL=http://127.0.0.1:8083 SD_PRODUCT_BROWSER=msedge SD_CAD_ACCEPTANCE=1 SD_CAD_V3_ACCEPTANCE=1 npx playwright test --config e2e/playwright.config.ts --grep '@cad-v3 '`                                        | 6 passed: house with clearance, house minimal path, rectangle, unknown scale, open graph, stale fence. The house minimal path first failed on a test defect (it selected a room type the room already had) and passed after commit `a8fcdc91`. |
| Matrix (Edge)            | same, plus `SD_CAD_V3_MATRIX=<private 18-trial file>` and `--grep '@cad-v3-matrix'`                                                                                                                                        | 18 passed                                                                                                                                                                                                                                      |
| Intake smoke (Edge)      | same, with the private 7-file intake trials                                                                                                                                                                                | 7 passed                                                                                                                                                                                                                                       |

I also checked the RC beam review page in Edge on 8083. It shows the heading, the structural-drawing text, one "Upload another file" button and "Choose the layers myself". No internal codes appear.

## Runtime on 8083

- Compose project `sd-step1-v3-8083`, using env file `../sd-v3-step1-local/.env.step1` and the ignored override `../sd-v3-step1-local/compose.step1.yaml`. The override copies the `.agent22/compose.post-fix.yaml` pattern; the original was not edited.
- Images, with the `org.opencontainers.image.revision` label set:
  - `sd-step1/frontend:5c35d0965f5abfa0ea1ed834ee303972e7884925`
  - `sd-step1/api:5c35d0965f5abfa0ea1ed834ee303972e7884925` (also used by storage-init)
  - `sd-step1/worker:5c35d0965f5abfa0ea1ed834ee303972e7884925`
- Later commits change only the e2e test and docs, which are not shipped in any image.
- After the runs, read-only GET checks showed that 8080 (`sd-cad-local`, 9 projects) and 8082 (`sd-agent22-v3-8082`, 111 projects) still serve their projects. I touched no containers, images, volumes or env files of either stack. The 8082 copy came from `mongodump` only.

## Unfixed recognition issues

These are recorded only; no extraction heuristics were changed.

- **Apartment-413201.** The sheet holds two mirrored dwelling units and a shared core, and the ranked candidates are the two halves plus a sliver. The suggested region gives 48 walls, 5 doors, no windows and no rooms, with 63 findings. No candidate spans the whole plate. Even with the API unit and region override, the result has 0 windows and 0 rooms.
- **Courtyard house.** It reaches the editor in 2 actions, but with 13 walls, no openings and no rooms. Its ambiguity comes from an overlapping plan and section view, so it has no ranked alternatives.
- **Ranch.** It extracts, but leaves 22 findings, including `INCOMPLETE_TOPOLOGY`, `MISSING_WALL_FACE` and `NO_ELIGIBLE_HOST`. It has 2 rooms.
- **Office 704.** 18 walls, no doors, 1 room, 57 findings.
- **Studio.** No rooms. Studio and small office still have partitions that end at glazing, as in the earlier report.
- **Intake holdouts.** …6fc66143 (10 walls, no openings or rooms, 274 findings) and …7cf75b90 (16 walls, no rooms, 216 findings) are weak.

## Not verified

- The Phase 3A and CAD V2 browser runs, and `npm --prefix backend run test:infra`, were not rerun on this branch.
- Measured clearance between accepted default beams and doors on other drawings. Only the house clearance case was exercised.
- Whether validation flags an accepted default that ends up above a later, lowered ceiling.
- The derived-ref pairing has been tested on one real handle-less drawing (the ranch) and on synthetic R12 files only.
- The product defaults themselves still await product-owner confirmation.

## Commits

```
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

The commit that adds this report and the assumptions follows these.
