# CAD benchmark report

The baseline uses production CAD and geometry code at `4894ee8b` plus observational callbacks. Node 24.22.3 on Windows. The source renderer and architectural interpretation are scored separately. [Audit](../reports/cad-v2/CAD_EXTRACTION_AUDIT.md) · [Reproduction commands](../testing/CAD_DATASET_GUIDE.md)

## Architecture results

| Drawing and mode | Walls / rooms | Doors / windows | Structural suggestions | Review after 2,700 mm ceiling | Final with no edits |
| --- | --- | --- | --- | --- | --- |
| Rectangle, centerline | 4 / 1 | 0 / 0 | 0 | Pass | 1 error, room untyped |
| Rectangle, default double-line | Extraction rejects the input because it finds no wall pairs | — | — | — | — |
| House, double-line | 19 / 0 | 5 / 0 | 2 columns, 1 beam | 1 open-loop error, 13 dangling warnings | 4 errors, including unresolved structure |
| House, centerline control | 38 / 0 | 0 / 0 | 3 columns, 1 beam | 8 open-loop errors, 76 dangling warnings | 12 errors |
| Office, guessed mm double-line | 3 / 0 | 0 / 0 | 20 columns, 9 repeat footprints | 1 open-loop error, 7 warnings | 21 errors |
| Office, inches double-line | 20 / 0 | 1 / 0 | 20 columns, 9 repeat footprints | 2 open-loop errors, 17 warnings | 22 errors |
| Office, guessed mm centerline control | 18 / 0 | 0 / 0 | 20 columns | 9 errors, including 6 overlaps | 29 errors |
| Office, inches centerline control | 47 / 1 | 1 / 0 | 20 columns | 4 errors, including 2 overlaps. The only room is 0.033 m². | 25 errors |

| Reference measure | Rectangle | House |
| --- | --- | --- |
| Source geometry handles in representation and preview | 4/4 | 65/65 |
| Text verified in source and available in preview | 0 applicable | 5 source labels, 0 preview labels |
| Wall endpoint precision / recall | 100% / 100% | 21.1% / 26.7% (4 matched of 19 actual and 15 expected) |
| Wall thickness mean/max error, matched full runs | 0/0 mm | 0/0 mm on four matched runs |
| Non-degree-two junction precision / recall | 0 applicable | 27.8% / 71.4% |
| Door aperture precision / recall and attachment | 0 applicable | 5/5 position and width, 5/5 on intended host axis |
| Window recall | 0 applicable | 0/7 |
| Structural footprint precision / recall | 0 applicable | 3/3, zero duplicates |
| Room polygon/labels | 1/1 at IoU 1.0, label unspecified | 0/5 rooms, 0/5 labels |

Walls use unoriented endpoints within 15 mm and one-to-one maximum-cardinality assignment. Exact endpoints deliberately penalize gaps and fragment counts. Report thickness error separately against 5 mm tolerance. Junctions match within 15 mm with the same incident degree, omitting degree-two nodes. Openings match by kind and both absolute endpoints within 25 mm, with host-axis agreement within 15 mm and width error reported separately. Structures match by kind, center within 25 mm and unoriented dimensions within 25 mm. An unmatched second footprint near a matched expectation is counted as a duplicate. Rooms use intersection over union ≥ 0.95 including holes, and labels/types match exactly. Undefined precision or accuracy is recorded as null when the denominator is zero. Office results are diagnostic counts pending the independent reference. [Scoring implementation](../../backend/test/cad/score.mjs)

## Rendering and runtime

The office source preview contains 460 vector primitives from 436 expanded shapes with no preview cap hit. It omits every supported-in-library text and dimension explicitly audited, and leaves seven white primitives against a near-white background. Konva showed the false filled wall and external structural hints. Babylon reproduced the false wall as a solid. With inches, the far-right hints remain and there are no floor or ceiling meshes because no enclosed room was detected. The house scene represents five door apertures and zero window apertures or room floors. The rectangle scene contains one floor and one ceiling from the expected polygon. Captures are local in the ignored results directory. Browser captures establish reproduced rendering behavior, while office visual parity and geometry accuracy remain awaiting reference review.

Representative instrumented runs were about 6–8 ms for parsing the synthetic drawings, 12–20 ms for normalization, and about 60–90 MB process RSS across stages. Office default double-line took about 250 ms parse, 267 ms inspect, 323 ms normalization, and roughly 360 MB process RSS at the end of the detailed multi-stage measurement. The office audit retains raw and parsed inventories and invokes parsing independently for inspection and normalization. These are single-process diagnostic figures, inclusive of the harness and held objects, with neither peak native allocation nor concurrency measured. Track true isolated-worker RSS, p95 and browser frame time on dense plans before setting production limits.

## Verification executed

- Existing suites passed 54 shared unit cases, two shared property checks, 28 backend cases, seven independent backend review cases and nine editor cases. Three new benchmark tests passed. Package type checks and lint passed for touched code, including a standalone type check for the capture UI.
- Inspection and normalization matched the compiled, resource-limited source worker for the rectangle, house and both office unit choices. Office worker inspection took about 626–764 ms, and normalization about 513–546 ms, including worker startup. Chrome captured the source picker, Konva layout and Babylon view for all four runs.
- Tests used file inputs and isolated worker threads. The live deployment and long-running services were left untouched. Production DWG equivalence and office author sign-off remain release gates.

For acceptance, rerun the original DXF unit golden, both synthetic scores, the private office review, equivalent supported DWG coverage and a geometry-based browser comparison with original, extracted and combined modes. Confirm the existing versioned flow and review/final validation gates with no corrections required for supported unambiguous inputs.
