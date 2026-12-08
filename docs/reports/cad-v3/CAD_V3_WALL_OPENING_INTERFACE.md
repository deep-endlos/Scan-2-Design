# CAD V3 wall-to-opening interface

The approved Python handoff is importable from `cad_engine.extraction.wall_opening_contract`. It builds on the existing `NormalizedEvidence`, `CoordinateTransform`, `RegionDecision` and `SourceIdentity` in `cad_engine.ingest.normalization`, `Axis` and `Budget` in `cad_engine.extraction.model`, and `EntityRef` in `cad_engine.contracts.records`. The handoff is local to Python. Agent 18 owns projection into the existing CAD worker and canonical floorplan boundaries. [Normalized evidence](CAD_V3_NORMALIZED_EVIDENCE.md) · [Frozen architecture contracts](CAD_V3_CONTRACTS.md)

## Producer and consumer interfaces

| Protocol | Input | Output |
|---|---|---|
| `WallProducer` | Normalized evidence and request budget | `WallEvidence` with wall spans, junctions, gaps, issues and promotions |
| `OpeningDetector` | The same normalized evidence and request budget | `OpeningHypotheses` with independent aperture candidates and issues |
| `OpeningAssociator` | Wall evidence, opening hypotheses and the same budget | `OpeningAssociations` with one disposition per hypothesis, any gap-only hypotheses, issues and promotions |

Opening detection can run before wall reconstruction. One `OpeningHypothesis` carries one or more alternative axes, its `OpeningKind` and its source support. A door swing can have two plausible radial axes. Wall and gap support enter at association time. The detector's independent candidates have no gap link.

Each stage carries a `Frame` from `frame_for(evidence)`. The frame includes the complete verified `SourceIdentity`, the transform or unresolved scale, and the WCS region decision. Validators compare frame values exactly against the source normalization. They take the same `Budget` instance as the producers and consumer. The caller creates it once per request, charges candidate generation to it, validates both inputs before association and validates the result before handing it onward.

## Geometry, identity and ordering

- Coordinates use Agent 15's local millimetre frame, with X right and Y up. Use `CoordinateTransform.to_wcs` for source overlays. `metric_axis(a, b)` returns an existing `Axis` with finite, distinct endpoints ordered lexicographically. `validate_axis` enforces the same conditions for an axis supplied by a stage. Stations increase from `a` toward `b`.
- Use `wall_candidate_id`, `junction_id`, `wall_gap_id`, `opening_hypothesis_id` and `gap_hypothesis_id`. Every seed includes the verified artifact identity, unit, explicit metric factor, WCS origin and region identity. `region_identity` distinguishes an unresolved region from selected WCS bounds. Frame numbers use their exact binary64 values, with signed zero canonicalized. Metric endpoints and junction positions are rounded to **six decimal places in mm** using Python's `round`. IDs reuse the existing truncated SHA-256 `geometry_id` helper.
- A wall ID identifies one centerline span. Added source witnesses preserve the ID. A junction ID identifies its position. A gap ID uses the unordered pair of terminal wall IDs and endpoint labels. An independent opening ID uses the kind, sorted normalized record IDs and unordered alternative axes. A generic gap-only opening ID uses its gap ID. ID helpers tolerate input permutation.
- Stage validation recomputes IDs and rejects duplicate candidate IDs, including conflicts introduced by rounding. Multiple aperture hypotheses may share an identical alternative axis. Different raw aperture axes sharing a rounded identity are rejected. Competing thicknesses for the same centerline belong on one wall record. A split or material change to a span can change its ID. These IDs are scoped to the current handoff frame.
- Producers emit walls, junctions, gaps and hypotheses by ID, incidents by wall ID and endpoint, alternatives by endpoints, attachments by hypothesis ID, and issues by code, supporting record IDs and candidate IDs. `support_for` and `merge_support` sort and deduplicate provenance. Validators are insensitive to valid input permutations. Display ordering conveys no preference between physically ambiguous candidates.

## Wall and opening records

| Type | Contract |
|---|---|
| `Support` | Normalized record IDs and the full corresponding source refs, including duplicate records' authored handles and nested INSERT paths. An attachment preserves the hypothesis refs and its host, gap or competing host refs. |
| `WallCandidate`, `Thickness`, `ThicknessBasis` | One centerline, thickness value and basis, provenance, and junction IDs for its two endpoints. `state="incomplete"`, unknown thickness and competing thicknesses make a span ineligible as a host and require an unresolved issue with its reason and refs. A supported span with positive nominal thickness is eligible for provisional plan association and keeps its nominal basis. Independent verification of thickness requires reviewed evidence. |
| `Junction`, `WallEnd` | An exact metric point and at least two incident wall endpoints. The endpoint position equals the junction position, and both directions of the references agree. |
| `WallGap` | A nondegenerate interval between two distinct wall terminals with provenance from both sides. The first and last terminals match the ordered gap axis endpoints exactly. This record represents a gap hypothesis. |
| `OpeningHypothesis`, `OpeningAttachment` | One candidate plus its association disposition. `attached` records one eligible continuous wall, the chosen aperture axis and a finite host interval within that wall. `gap_supported` carries a valid gap between two eligible fragments and the selected aperture axis. The axis must be an offered alternative with positive station overlap on the named span or gap. Lateral fit, geometric confidence and ambiguity margins are Agent 17's decisions. |
| `OpeningAssociations.gap_hypotheses` | Optional generic `opening` hypotheses keyed by `gap_hypothesis_id`, each with the original gap axis and gap provenance. The result can resolve their IDs even if opening detection produced zero candidates. A gap-only hypothesis stays unresolved or unsupported until independently supported opening evidence exists. |
| `GeometryIssue`, `Promotion` | An issue keeps its unresolved or unsupported state, stable reason code, source refs and any relevant candidate IDs. A promotion records one original unresolved record, its proposed role and supporting input provenance. |

A confirmed opening requires one physically supported interpretation. Keep multiple plausible hosts in an unresolved attachment with explicit `competing_host_ids`. A gap alone carries no door or window classification. A gap-supported door retains its geometry for Agent 18, who owns canonical host materialization, aperture preservation, affected junction reindexing and final topology validation. An open gap can remain unexplained. Room closure supplies no evidence for bridging.

## Validation and review

- `validate_wall_evidence(evidence, walls, budget)` checks IDs, axis geometry, thickness, provenance, junction reciprocity and gap terminals.
- `validate_opening_hypotheses(evidence, openings, budget)` checks independent hypotheses, alternatives and provenance.
- `validate_association_inputs(evidence, walls, openings, budget)` validates both stages against the verified source before association. `validate_opening_associations(evidence, walls, openings, result, budget)` validates the complete handoff, including the submitted alternatives, issue references, result dispositions and provenance.
- A missing scale returns `review_required` with `AMBIGUOUS_UNITS` and empty metric candidates. An unresolved region also returns `AMBIGUOUS_REGION` and may retain metric candidates. Hosting requires a selected region. Unknown and unsupported records preserve their reason and source evidence. Global review issues can use empty support.
- An artifact mismatch raises `EngineError("ARTIFACT_MISMATCH")`. Incompatible frames, identities, geometry or cross-references raise `EngineError("INVALID_REQUEST")`. Exhausting the shared budget raises `EngineError("LIMIT_EXCEEDED")`.
- Promote only a record unresolved for missing or uncorroborated role evidence, using distinct authored evidence and one physically supported interpretation. Keep conflicting roles and region crossings under review until resolved. Exact duplicates and repetitions of one motif give one vote. Keep input records intact and record promotions in the stage result, with both original and witness refs.

## Structural elevation

`VerticalEvidence` is the union of `MeasuredElevation`, `UserConfirmedElevation` and `UnknownElevation`. Measured and user-confirmed ranges require finite millimetre values with bottom below top and a declared datum. Measured evidence retains authored refs. User confirmation retains its explicit confirmation ID and footprint refs.

`validate_elevation(value, budget)` verifies the evidence. `clearance_mm(opening, beam, budget)` returns signed beam-bottom minus opening-top when both values share the exact datum, and returns `None` for unknown elevations or mismatched datums. A beam footprint may overlap an opening in XY independently of vertical evidence. Existing numeric canonical defaults are for provisional visualization. The canonical floorplan and worker wire contracts remain at their current versions. Agent 18 owns the projection of these internal elevation states. [Frozen vertical evidence](CAD_V3_CONTRACTS.md#structural-vertical-evidence-blocker)

## Shared executable fixtures

The deterministic mock bundle is `contract_example()` in `cad-engine/tests/fixtures/extraction/wall_opening_mocks.py`. Agent 17 can consume its wall evidence before Agent 16's implementation is available. The contract tests use the same bundle to verify continuous hosts, gap-supported apertures, unexplained gaps, unsupported geometry, ambiguity, provenance, frames, elevations and budget exhaustion. [Verification and downstream ownership](CAD_V3_CONTRACT_FREEZE.md)
