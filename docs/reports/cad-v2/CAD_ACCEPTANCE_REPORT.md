# CAD V2 independent acceptance

## Exact fixtures

| Fixture | Bytes | Verified SHA-256 |
| --- | ---: | --- |
| Rectangle | 15,859 | `4379b022a0dd9ce3a61e68d5d832f510b381a0c67ddbbd84e04192a3c47b4484` |
| House | 24,773 | `593dcd633a85fab38684d77cb5be550410a42c213bbbd615637a433d2c5acf7b` |
| Office 704 | 5,706,041 | `ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759` |

- **Rectangle.** The exact-file architectural scorer accepted four centerline walls and one room.
- **House.** The exact-file scorer accepted 15 walls, seven junctions, five doors, seven windows, two columns, one beam and five rooms with matched room labels. The wall endpoint and thickness errors were zero and room IoU was 1.00.
- **Office 704.** The original AC1014 drawing resolves to inches from dimension evidence. Extraction automatically selects the working area and recovers a provisional office enclosure with glazing and structural boundary evidence. The false wall pairing, remote structural footprints and known sheet geometry are excluded. See the [Office 704 correction report](CAD_OFFICE_704_CORRECTION.md) for the baseline and candidate comparison. Architectural accuracy requires an approved region and an independent geometric reference.
- **Unseen drawings.** An independently selected generalization set was unavailable.

## Application acceptance

The production Compose gateway serves the CAD frame, signed bytes and application API through trusted loopback. The CAD V2 browser controls cover the rectangle through Design Studio, the house through Babylon review, Office 704 in the provisional editor, and repair of an open DXF. Before the Office correction, the independent source view opened and extraction stopped at a second typed review after region selection. A cross-project artifact request returned `SOURCE_NOT_FOUND`. The signed native bytes matched the exact fixture digests received by the Python bridge. The legacy Phase 3A path remains selectable with `CAD_V2_ENABLED=false`.

The five Phase 3A Compose browser cases passed across DXF, PNG, PDF and a full graceful restart with persisted data. The CAD fault drills passed duplicate intake, signed GET CORS, actual signature expiration and renewal, reset and replacement during inspection and extraction, hard worker exit and retry, and RustFS outage and retry. Both worker recovery cases completed on attempt two with original source identity preserved. Reset to a valid replacement took 1.79 s during inspection and 4.99 s during extraction in the isolated run. These include replacement processing.

The offline Linux LibreDWG suite passed all ten adapter tests. The worker harness converted generated R2007 and R2018 rectangle and house controls, retained the exact verified derivative bytes, matched native architecture by stable IDs and geometry, and produced the same digest on retry. Comparison excludes original handle references and opening array order, both of which can change when a drawing is converted. The product browser test then sent the four exact derivatives through signed RustFS storage and Python extraction and supplied the verified provenance to MLightCAD through the test harness. At fitted Model zoom, each had 100% measured ink overlap with the corresponding native view and at most 0.084% differing pixels by the test's color threshold. This is generated-control evidence. The release allowlist remains empty.

## Suites executed before Office boundary correction

| Suite | Result |
| --- | --- |
| Shared TypeScript | 57 unit tests and 2 property tests passed. |
| Backend | 28 unit tests, 3 benchmark contract tests, and 7 infrastructure API tests passed. The compiled production smoke passed DXF, PNG, PDF, job-generation replay, version edits and RustFS reclamation. |
| Exact-fixture Linux Python | 42 tests passed with both required dataset gates enabled. |
| Konva editor | 10 unit tests and 5 browser tests passed. |
| Babylon | 7 browser tests passed, including the Windows scene snapshots. |
| CAD viewer | 8 browser tests passed. |
| Product | 3 native CAD and 5 Phase 3A browser cases passed, plus CAD fault drills and 1 generated DWG derivative browser case covering four conversions. |
| Linux DWG | 10 adapter tests and 3 offline worker qualification tests passed. The latter exercised generated legacy and dense control rejection before retention. |
| Builds, typecheck and lint | Shared, backend, and frontend checks passed. Vite reported its large-chunk warning for the CAD frame and Babylon bundle. |

## Integrated performance before Office boundary correction

Windows 11 Pro, Intel Core i5-10400 (12 logical processors), 16 GiB RAM, Docker Desktop 4.76.0 Linux x86-64, Node 24.22.3, Python 3.12, RustFS 1.0.7, Chrome 158.0.8127.108 with SwiftShader. The application measurements exclude project creation and begin before the upload reservation. Single-worker control used existing BullMQ normalization concurrency of one. Concurrent runs submitted one of each fixture together. A queue measurement uses persisted job timestamps, and end-to-end includes the polling interval. Values below are median / maximum in milliseconds. The 3- and 7-run samples are too small for a defensible tail percentile.

| Fixture and load | Runs | Signed PUT | Completion and immutable staging | Queue wait | Worker job | End-to-end |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Rectangle, serial | 7 | 11 / 36 | 65 / 124 | 50 / 90 | 997 / 1,198 | 1,128 / 1,342 |
| House, serial | 7 | 12 / 14 | 68 / 75 | 48 / 53 | 1,103 / 1,447 | 1,251 / 1,601 |
| Office review, serial | 3 | 93 / 113 | 200 / 209 | 64 / 67 | 5,294 / 5,657 | 5,649 / 6,023 |
| Rectangle, concurrent | 3 | 20 / 20 | 108 / 146 | 75 / 111 | 1,011 / 1,051 | 1,243 / 1,247 |
| House, concurrent | 3 | 17 / 20 | 122 / 140 | 1,125 / 1,130 | 1,098 / 1,102 | 2,280 / 2,343 |
| Office review, concurrent | 3 | 117 / 122 | 200 / 208 | 1,987 / 2,034 | 5,451 / 5,931 | 7,781 / 8,184 |

Integrated browser observations from one run per fixture were 3.07 s to rectangle layout and 3.12 s to source readiness, 2.56 s to house layout and 2.62 s to source readiness, and 8.01 s to the first Office review and 8.04 s to source readiness. A rectangle run reached its 3D canvas in 0.93 s from the review-validation request. Office region reprocessing took 4.22 s and returned another review decision. The sampled worker container peak was 286 MiB (cgroup `memory.peak`), including Node, Python and accounted cache. A separate Linux process-control sample observed 5 ms from abort to cleanup.

The final instrumented browser run passed all three cases. Chromium reported used JavaScript heap at source readiness of 26.8 MiB for the rectangle, 35.6 MiB for the house and 72.5 MiB for Office 704. These CDP samples describe JavaScript heap. GPU and browser-process memory were outside that measurement. Chrome reported ANGLE Vulkan on SwiftShader. An earlier simultaneous test run took about 22 s for the Office worker stages and exceeded the browser test's original 20-second expectation, so the Office test now allows the worker's configured stage budgets.

Representative cold-stack worker stage observations were 234/1,958/780 ms for rectangle read and digest verification, Python inspection, and Python extraction, respectively. House stages were 59/789/739 ms. Office stages were 189/3,527/3,317 ms to the review decision. These individual samples include Python interpreter startup. The CAD browser frame is about 5.45 MB minified and 1.42 MB gzip.

The isolated browser pan probe collected 44 frame intervals per sample on Chrome with SwiftShader at DPR 2. Median/p95 were 50/50 ms for the rectangle, 67/100 ms for the house, 83/100 ms for Office 704, and 117/133 ms for a 50,000-line synthetic drawing. The tested one-worker CAD queue and loopback access are the limits of this trial. Sustained load, hardware-device rendering, high-percentile multi-user latency, and broader file-size and memory headroom require further qualification.

## Annotation controls

The executed browser controls covered Windows-1252 and Unicode fractions, stacked MTEXT fractions, literal question marks, missing glyph fallback, rotation, and authored SHX mapping. The exact office image rendered in Model and the supported paper layout. Existing local landmark and text probes locate reproduced geometry and expose differences in some stacked-text anchors. Office annotation sign-off requires the original licensed fonts, the authored style mapping and CAD-author reference views at the affected zoom levels. The source keeps its authored encoding.

## Manual acceptance checklist

- Start the loopback CAD V2 stack and check `/health/ready`. Use the exact local fixtures and leave all captures on the workstation.
- Upload the rectangle as ASCII DXF. Check that the source opens, that four walls and one closed room appear automatically, and that the Model and plan views track each other when you pan, zoom and resize. Disable linking to inspect independently.
- Upload the house. Check doors, windows, two columns, beam, and room labels against the source. Change a room label and a wall, then reload and check saved identities. Edit a structural footprint and confirm the renewed structural decision. Review heights, sill heights and elevations, set ceiling height, and confirm dimension review.
- Run layout validation, check wall thickness, apertures, ceiling, structures and floors in Babylon, and run final validation. Confirm the Design Studio handoff uses the passing saved version.
- Upload Office 704. Confirm that the independent CAD source and provisional 2D layout open automatically. If an existing project is still in extraction review with incomplete topology, use **Edit extracted layout** for the selected floor.
- Compare the draft with the DXF. Open **Wall junctions to inspect** when available, or click an issue in the layout validation report to locate it in the editor. Use **Add wall** or move existing endpoints to close the intended rooms. Confirm ceiling height and review CAD dimensions, then run layout validation. Use **Generate 3D model** after it passes. Check room types and structural suggestions before final validation. The office geometry still needs comparison with the approved reference.
- In an isolated test, an edited version of the exact Office 704 DXF retained the main Office enclosure, passed layout validation, and rendered in Babylon. The original DXF stayed linked to the saved layout.
- Try an unowned source with the artifact route, then replace the current source and confirm the editor and CAD camera use the new source. Confirm that signed access can be renewed and that a DWG upload is rejected.
- With the Phase 3A setting, verify the compatibility layer picker, PNG calibration and tracing, and PDF page selection.
