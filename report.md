# Scan to Design — CAD-to-3D feasibility review

14 December 2026 · NestLIKE · Single-floor residential CAD

**Recommendation — Continue with guided import. Keep unrestricted automatic CAD-to-3D conversion out of the product promise.** Give automatic reconstruction one bounded trial on the 33 × 33 ft house before investing in another model or parser rewrite.

The current engine found seven door swings but could attach only one to a wall. It enclosed just the 1.44 m² W.C. Removing 480 drawing entities from furniture and fixture regions reduced the number of wall segments by nine and recovered no additional openings or rooms. For this house, the most useful next step is to reconstruct wall boundaries and test how doors and windows fit them.

## What we tested

We matched the failed house to the original DXF by SHA-256, inspected the saved application trace and review validation, and replayed extraction locally with the detector off and on. The drawing declares metres. The engine selected the plan region and double-line wall mode automatically.

| DXF input | D-FINE detector | Wall segments | Attached openings | Enclosed rooms |
|---|---|---:|---:|---:|
| Original | Off | 48 | 0 | 0 |
| Original | On | 49 | 1 | 1 |
| Simplified copy | Off | 39 | 0 | 0 |
| Simplified copy | On | 40 | 1 | 1 |

The simplification removed selected entity types wholly inside five manually chosen regions around beds, seating and kitchen fixtures. It left 279 of 759 model-space entities. We also saved and reloaded an unmodified copy through the same DXF library. Its results matched the original in both detector configurations.

This was a regional cleanup test. Some furniture may remain, and the removed entities were not individually classified. The wall count alone cannot tell us whether all nine removed segments were false positives. The comparison does show that this cleanup was insufficient to recover the house.

## Where the model breaks down

The saved V3.5 trace recorded 92 detector hints. The extraction engine produced seven opening candidates, each linked to a door swing arc in the DXF. No window reached the saved draft.

| Outcome | Count | What the trace shows |
|---|---:|---|
| Attached to a wall | 1 | The W.C. door spans 750 mm. |
| No eligible wall | 4 | No available wall or supported gap fit the candidate. |
| Incompatible span | 2 | The opening extended beyond the allowed wall interval or failed the gap fit check. |

The trace separately flags six unexplained gaps. These are additional review items, not six confirmed doors. The saved model also contains short wall segments over furniture beside the hall sofa, while parts of the hall perimeter are missing.

Review validation failed with **two open room loops and 44 dangling wall warnings**. Fixing two reported loops would not establish that the absent walls, windows and rooms had been recovered. Validation can check the model it receives. A separate comparison with the drawing is needed to detect omissions.

### Why the previous fixes were insufficient

- **Source reading.** The earlier independent review found that MLightCAD and ezdxf both exposed all 759 model-space entities. The old ingestion path discarded 12 solid hatches. Revision `9eafcb76` addressed unflagged and touching hatch boundaries. The current replay still fails, so that historical defect alone cannot explain the result.
- **Recognition.** The current integration uses D-FINE exported to ONNX. Its hints can corroborate a door swing or help select a plan. The engine still requires CAD geometry to construct a wall or opening. The 92 hints are detector outputs, not 92 verified building elements. See the [vision integration notes](docs/architecture/cad-v3/CAD_VISION_HINTS.md).
- **Wall and opening reconstruction.** The [association code](cad-engine/src/cad_engine/extraction/_opening_association.py) checks alignment, lateral distance and the usable wall span. Six candidates failed here. The trace identifies the rejection point. Each candidate still needs inspection to distinguish a missing wall, an incorrect wall axis and an incorrect opening axis.

## Recommended product workflow

Keep MLightCAD for source comparison, Konva for native edits and Babylon.js for 3D. Preserve the original file and let the homeowner confirm uncertain geometry directly on the drawing.

| Import path | When to use it | What the homeowner does |
|---|---|---|
| Automatic | One identifiable floor, reliable scale, consistent walls and supported openings | Review the overlay and confirm missing heights or dimensions. |
| Guided | A small number of local ambiguities remain | Choose between highlighted wall or opening positions and review the resulting rooms. |
| Assisted | Major boundaries are missing or the drawing is ambiguous throughout | Supply a cleaner plan or use a calibrated tracing workflow when available. |

For an initial supported subset, prioritize single-floor, model-space ASCII DXF files with verifiable units, clear wall faces or footprints, conventional opening symbols and complete room boundaries. Keep DWG conversion qualification separate. This review did not test DWG or raster recognition.

Coohom also publishes [CAD drawing requirements](https://www.coohom.com/helpcenter/requirements-and-faq-for-uploading-cad-floor-plan-files) covering paired wall lines, conventional symbols and closed rooms. It supports some furniture symbols and recommends hiding unnecessary detail. Its [import guide](https://www.coohom.com/helpcenter/guide-for-uploading-cad-floor-plan-files) offers automatic generation and manual tracing. These are useful workflow references. NestLIKE should set its own supported limits from measured results.

## Next engineering trial

1. **Establish a reference for the house.** Mark the exterior perimeter, partitions, intended rooms, openings and uncertain structural symbols on the source. Check scale against written dimensions. Record unknown heights for confirmation.
2. **Preserve wall footprints.** Retain authored hatch boundaries and closed outlines with source handles. Derive editable wall axes only where the geometry supports them. Compare the reconstructed perimeter with the drawing before generating rooms.
3. **Resolve the six rejected swings.** Check both possible swing axes against the adjacent wall faces and jambs. Inspect windows separately. Ask for confirmation when multiple interpretations fit. Keep unsupported gaps visible.
4. **Verify the full browser flow.** Upload the original, compare the native editor with the source, edit a wall and its opening, save, reload, generate 3D and enter Design Studio. Check that the opening remains correctly positioned in both views and that validation still blocks incomplete geometry.
5. **Test generalization.** Select five additional real residential drawings before tuning. Keep blind holdouts separate and run the controlled rectangle and house as regression checks. Record failed imports alongside successful ones.

### Proposed decision criteria

The original house must first yield a usable editable home. Then require at least three of the five additional drawings to meet **all** of the following conditions before offering automatic import for the tested subset.

- Scale agrees with source dimensions. No major wall or room is silently missing.
- Doors and windows have correct positions and wall connections. Uncertain structural elements and vertical dimensions are explicitly reviewed.
- Native edits survive save and reload and produce consistent 2D and 3D geometry.
- The user reaches Design Studio with a passing model in under five minutes and fewer than ten meaningful corrections.

These are proposed targets. This review established no passing end-to-end result for the failed house. If the trial misses the targets, proceed with guided import and publish the supported drawing requirements. Defer further detector training until a measured recognition failure justifies it.

## Evidence and limits

| Item | Reference |
|---|---|
| Checkout | `feat/cad-vision-hints` at `274f2a65`, with the existing untracked local comparison script |
| Engine | `0.1.0-v3.5`, geometry strategy, no saved overrides |
| Saved application evidence | [Test 33](http://localhost:8080/scan-design/projects/a085e191-925a-475d-a682-c5a6470f342a), user-saved version 3, ID `557ffee6-a118-4bb1-811f-9b04367d84d7` |
| Source SHA-256 | `e832f59d8286b6754b305069cc6239439480c008a9960529466e312e3231bb53` |
| D-FINE ONNX SHA-256 | `5cbbc5e55d0bd47ca1b7d7884b7c70770cea5c00df99d215a1696c958596a0bc` |
| Earlier experiment | `7739c39f`, `docs/reports/cad-v3-experiment/CAD_FINAL_EXPERIMENT_EVALUATION.md` on `experiment/cad-semantic-reconstruction` |

The four runs were offline extraction comparisons checked against an existing saved project. We did not run a new browser acceptance test, measure homeowner effort or establish accuracy across drawing styles. The detector remains experimental, and the project's training-data license review is open. Private drawings and the diagnostic overlay remain outside version control.
