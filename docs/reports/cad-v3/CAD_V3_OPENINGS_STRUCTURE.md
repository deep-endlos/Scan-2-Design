# CAD V3 opening and structural evidence

Agent 18 can consume the V3 evidence from the verified normalization result. The existing V2 extraction entry point keeps its original behavior. All positions and lengths in this handoff use the local millimetre frame. [Frozen wall and opening interface](CAD_V3_WALL_OPENING_INTERFACE.md)

## Integration

```python
from cad_engine.extraction.model import Budget
from cad_engine.extraction.openings import AssociateOpenings, detect_openings
from cad_engine.extraction.structure import extract_structural_evidence, opening_beam_overlap

budget = Budget()
opening_hypotheses = detect_openings(evidence, budget)
structural_evidence = extract_structural_evidence(evidence, budget)
wall_evidence = produce_walls(evidence, budget)  # Agent 16's producer
associations = AssociateOpenings(evidence)(wall_evidence, opening_hypotheses, budget)
```

- `detect_openings` implements `OpeningDetector`. The callable returned by `AssociateOpenings(evidence)` implements `OpeningAssociator`. Binding the normalized evidence lets it validate both inputs and the final result with the frozen validators. Keep both `OpeningHypotheses.issues` and `OpeningAssociations.issues` for review. Association issues report host decisions, while detection issues report gaps in authored opening evidence.
- `cad_engine.extraction.structure.StructuralEvidence` contains `frame`, `decision`, `candidates`, and `issues`. Each `StructuralCandidate` contains an ID, `column` or `beam` kind, an exterior ring and zero or more hole rings in `outline_mm` and `holes_mm`, `Support`, and a frozen `VerticalEvidence`. Rings omit the repeated closing vertex. Use the exterior and holes when testing plan overlap. Preserve the source refs when projecting into any later review or trace record.
- Allocate a single `Budget` for the request. Producers charge spatial hits, geometry traversal and validation against it. `LIMIT_EXCEEDED`, invalid requests, and artifact mismatches propagate as controlled errors. Missing scale returns review with empty metric results. An unresolved region can carry diagnostic hypotheses and footprints. Attachment and role promotion require a selected region.
- Keep the selected axis, original alternatives and exact wall/gap IDs through review. An `attached` row has a host station interval. A `gap_supported` row requires Agent 18's canonical host and topology decision. A gap-only hypothesis remains generic for review. `NOMINAL_HOST_THICKNESS` and `NOMINAL_GAP_HOST_PENDING` mark provisional fit.
- Use `evidence.transform.to_wcs` to display an evidence point over the DXF. Each hypothesis retains its normalized record IDs and all source references, including handles and nested INSERT instances. Independent evidence keeps its provenance when several primitives are fitted together or normalization collapses exact duplicates.

## Door and window detection

- Authored arcs use the normalized center, authored sweep and transformed path samples. The supported sweep is 50–125°. For a nonuniform INSERT, the function uses the transformed center stored in the read metadata and verifies the samples in an affine basis from the two radial endpoints. This preserves each radial's independently scaled width. The detector rejects unstable or highly distorted geometry and keeps a named unsupported swing in diagnostics.
- A named swing needs an independent leaf or two jambs. An unnamed swing needs a matching leaf and evidence from adjacent wall strokes or a two-jamb assembly. A leaf normally fits within 35 mm. Within one INSERT instance, an illustrated thick leaf can have an endpoint up to 100 mm laterally offset if the other endpoint is within 35 mm and the station ends agree within 70 mm. This retains the two named doors sampled in 704.
- A named segmented swing polyline uses an independent leaf endpoint as a proposed hinge. The path must travel monotonically through a plausible sweep and agree radially within 3.5%, capped at 25 mm. A swing normally offers both radial alternatives. Opposing swings with a unique pair of facing radials meeting within 45 mm become a single double-leaf hypothesis from hinge to hinge.
- Windows can use a slender named footprint, a named rail with two corroborating jambs, or distinct matching glazing rails. The rail spacing is 3–300 mm, with matching window ends within 45 mm. Unnamed glazing requires at least three distinct rails, two independent end caps and nearby wall evidence. Straight door threshold evidence needs both jambs. Identifiable sliding symbols can use overlapping rails when the source label or block identifies sliding. The frozen kind remains `door` and carries no sliding sub-type.
- Admission evaluates normalized roles and evidence within the same request frame. Isolated short parallel lines, isolated swings, contradictory role signals, decorative content and region crossings supply no opening candidate. Examples with authored aperture semantics retain explicit reasons such as `MISSING_SWING_CORROBORATION`, `INCOMPLETE_OPENING_ASSEMBLY`, `COMPETING_FRAME_STROKES` or `UNSUPPORTED_OPENING_GEOMETRY`.

## Association and promotion

| Check | Policy |
|---|---|
| Physical width | Door 450–2,600 mm. Window or generic aperture 350–4,000 mm. Candidates whose alternatives are all outside the range receive `unsupported`. |
| Lateral fit and direction | Both endpoints must lie within half the supported wall thickness plus 25 mm, capped at 350 mm. The angle tolerance is 5°. |
| Continuous wall | Positive station overlap, with at most 15 mm overhang. The selected interval is clipped to the actual wall stations. An eligible nominal span can host provisionally. |
| Gap | Both wall fragments must be eligible and extend away from their terminals. Each fragment must align with the gap. Measured thicknesses may differ by at most 25 mm or 25% of the thinner wall, whichever is greater. Both aperture ends must match the gap ends within 90 mm or 15% of gap length, whichever is smaller. A pair with several aperture claimants remains unresolved. |
| Choosing an interpretation | Rank by maximum lateral error plus endpoint error. Retain all fits within 35 mm of the best. More than one plausible wall or gap yields `COMPETING_HOSTS` and all eligible competing IDs. Several plausible axes on the same span yield `COMPETING_APERTURE_AXES`. Row ordering never decides either case. |
| Unexplained gap | Keep a generic `opening` hypothesis with the gap axis and provenance. If a distinct raw gap axis collides with an existing rounded aperture identity, cite the exact frozen gap ID in `GAP_AXIS_IDENTITY_COLLISION` so review can still resolve its source geometry. |

Only original rows unresolved for `no_role_evidence` or `uncorroborated_geometry` can be proposed for promotion. A promotion requires an unambiguous interpretation on a non-nominal host or gap and a distinct authored aperture witness. Duplicate handles or rows reused by several candidates do not count as independent support. Host and wall ref records remain unchanged, and each promotion keeps the supporting geometry refs.

## Structure and elevation

Structural semantics come from the normalized layer, block or user role. A valid closed loop can supply a rectangle or polygon with holes. Open named outlines are noded and polygonized within their layer or INSERT ownership group. Compact outlines use column dimensions of 120–1,800 mm and aspect ratio at most 2.25. Beam footprints require a 100–1,200 mm short side, a 700–30,000 mm long side, and an aspect ratio of at least 2.8. The footprint must cover at least 45% of its minimum rotated rectangle. Coincident geometry of the same structural kind is consolidated when centers are within 15 mm and polygon intersection over union is at least 0.88. The polygon and all contributing refs survive. A column and beam can overlap independently.

The normalized 2D paths carry no legible vertical range and datum for these footprints. Extraction supplies validated `UnknownElevation` with footprint refs. A later source measurement or review can supply a `MeasuredElevation` with authored refs or a `UserConfirmedElevation` with its confirmation ID and footprint refs. `opening_beam_overlap(aperture, opening_elevation, beam, budget)` returns a `BeamOverlap` for a positive-length XY intersection. It calls the frozen `clearance_mm`, so an unknown extent or different datum gives `clearance_mm=None`. Matched datums give the signed difference between the beam bottom and opening top. Numeric visualization defaults provide no clearance evidence.

Door hypotheses and beams are extracted independently. XY overlap alone does not suppress the door. The original house regression retained the audited middle-west arc and leaf and the beam footprint, with clearance unresolved. Browser behavior and the user-facing Door No. 5 identity remain integration acceptance items. [Agent 17 results](CAD_V3_AGENT17_REPORT.md)
