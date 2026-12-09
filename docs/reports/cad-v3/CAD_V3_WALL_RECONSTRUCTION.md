# CAD V3 wall reconstruction

## Python handoff

```python
from cad_engine.extraction.model import Budget
from cad_engine.extraction.wall_opening_contract import WallEvidence
from cad_engine.extraction.walls import reconstruct_walls
from cad_engine.ingest.normalization import NormalizedEvidence

def produce(evidence: NormalizedEvidence, budget: Budget) -> WallEvidence:
    return reconstruct_walls(evidence, budget)
```

`cad_engine.extraction.walls.reconstruct_walls` implements the frozen `WallProducer` protocol. Pass the verified `NormalizedEvidence` directly and reuse the caller's request-scoped `Budget`. The producer reads its metric paths, semantic decisions, source references and frame. It performs no source file I/O. The resulting `WallEvidence` carries wall spans, junctions, gap hypotheses, issues and promotions. The frozen validator checks every successful return using the same budget. [Frozen wall-to-opening interface](CAD_V3_WALL_OPENING_INTERFACE.md)

The producer copies the verified frame with `frame_for`. Missing scale returns `AMBIGUOUS_UNITS` and empty metric results. Unresolved region returns `AMBIGUOUS_REGION` and can retain provisional metric geometry. A normalized evidence search limit remains a review reason and disables promotion. The request budget throws `EngineError("LIMIT_EXCEEDED")` without a partial result. The V2 wall entry points continue to use their existing `Run` and `Feature` logic.

## Fitting straight spans

1. Read model geometry already admitted as wall evidence by normalization. Authored centerline terminology can occur on the effective layer, authored layer or enclosing block. It identifies the representation of a wall already admitted by normalization. Arbitrary names are supported through Agent 15's semantic evidence or user role map. An exact isolated, sufficiently large single-stroke perimeter can produce a nominal centerline interpretation with `CENTERLINE_INTERPRETATION_UNCONFIRMED`. The perimeter check tests the drawn strokes for degree two and intersections.
2. Fit nearly rectangular closed footprints from their oriented bounds, reusing the existing footprint geometry rule. The bounds' long axis supplies the centerline and the cross dimension supplies the width. Open paths, other closed polylines and unqualified hatch rings contribute individual observed edges, including ring boundaries.
3. Consolidate collinear overlapping face strokes against a fixed reference. Use an STRtree to query neighbouring faces and compute their projected overlap. Compute the center at each end of the shared interval from the two faces and the width from their average separation. An intervening face can rule out an outside pair. Matching transverse end caps increase support for a pair. Score by coverage of both faces and by alignment at the shared interval ends. Disjoint portions of one face can pair with different fragments.
4. Retain near-tied pairs that share face coverage as incomplete hypotheses. Emit unmatched face intervals with unknown thickness. A unique cap or a matching outline stroke can add provenance to its measured span. Reconcile overlapping spans by projected interval. Keep co-located width alternatives on one record and preserve material-width transitions as separate spans.
5. Node eligible spans at evidenced intersections. Emit reciprocal junctions using exact shared endpoint coordinates. Then query terminals for collinear, unobstructed gap intervals.

The score ranks local interpretations. It provides no probability of a real-world wall. Nominal width uses the existing 150 mm editing default and remains nominal. `paired_faces` and `footprint` retain their measurement basis and witnesses. `COMPETING_FACE_PAIRS` keeps competing lateral interpretations incomplete. Distinct measured thicknesses on the same span generate `CONFLICTING_WALL_THICKNESS`, retaining the alternatives and making the span ineligible for hosting. `MISSING_WALL_FACE` retains the observed linework with unknown width and an explicit review reason.

## Tolerances

| Operation | Value and rationale |
|---|---|
| Minimum emitted wall piece | 20 mm. Suppresses micro-fragments at the frozen 20 mm endpoint matching scale. |
| Straight-line fitting | Direction sine difference at most 0.015, about 0.86°. Endpoints must stay within 10 mm of the fixed reference when consolidating collinear evidence. The fixed reference limits drift over chained fragments. |
| Face pairing | Spacing 50–600 mm. Shared interval at least 100 mm, 65% of the shorter stroke and 1.2 times the width. End-to-end width drift at most 10 mm. These thresholds keep very short overlaps and noticeable tapers weak or unpaired. |
| Pair ambiguity | Score difference at most 0.08 and competing face overlap greater than 10 mm and 25% of the shorter disputed interval. Adjacent intervals and geometry outside the overlap can supply different evidence. |
| Footprint recognition | At least 92% filled oriented rectangle, 50–600 mm width and axis length at least 2.25 times width. A compact footprint stays out of the rectangular-wall shortcut. |
| Compatible measurements | 5 mm width grouping, matching the existing thickness tolerance. Nominal width yields to a measurement on a coincident supported interval. |
| Drafting discontinuity | Consecutive compatible supported intervals can merge across up to 10 mm of collinear gap. Incomplete intervals need contiguous or overlapping observed support. |
| Junction extension | 10 mm for nominal spans and shallow intersections. At a crossing with sine angle at least 0.25, a terminal can reach the other measured wall's axis across half its measured thickness plus 10 mm. The allowance is capped at that distance even on an oblique approach. |
| Near-coincident intersections | Prefer intersections with the least extension and reuse a shared point within 10 mm. Intersections less than 20 mm apart along a span compete to avoid micro-fragments. |
| Gap search | Intervals over 10 mm and up to 4,000 mm, between outward-facing aligned terminals within 10 mm lateral fit. The potential aperture width range is 450–1,800 mm. Other retained intervals carry `UNEXPLAINED_WALL_GAP`. |
| Promotion | Pair overlap at least 500 mm and 70% of the longer stroke. Transverse witness sine angle at least 0.25 and intersection near a terminal of the proposed centerline. This demands a plausible architectural connection in addition to parallelism. |

All distances are in local millimetres. Frozen geometry IDs use six decimal places for metric identity. The producer normalizes endpoint ordering with `metric_axis`, sorts witnesses and output records by stable keys, and builds reciprocal endpoint references after noding. Input record permutation produces the same handoff.

## Gaps and junctions

A T or X intersection splits a continuous span at the shared point. An L junction connects two terminal endpoints. The noder uses intersections of fitted lines and bounded extension consistent with drafting noise or a measured opposite face. Incomplete or contested spans do not create junctions through supported spans.

A gap uses pre-existing wall terminals and their combined provenance. A transverse junction at a gap endpoint can coexist with the gap. A wall running through the open interval or crossing its interior blocks the hypothesis. Mutual nearest matching keeps a local gap when several farther endpoints line up, with ties within 10 mm retained as alternatives. An aperture-sized gap carries no door or window class. The producer makes no room-closure inference.

## Promotion and provenance

A promotable row must have normalized disposition `unresolved` with reason `no_role_evidence` or `uncorroborated_geometry`. The current rule admits only an open, single straight stroke in a selected region. Require a unique free pairing with an already accepted face and a separate, already supported transverse wall. Competing unresolved partners for the same face interval stay under review. No promotion seeds another promotion. Decorative exclusions, rejected geometry, boundary crossings and conflicting roles keep their normalization dispositions.

Witness independence uses authored leaf handles and enclosing block identities, including duplicate source refs. Repeated INSERT instances of a block cannot vote twice. In metric fitting, nested INSERT geometry uses the WCS-evaluated paths supplied by normalization, including mirrors, rotations and nonuniform transforms. Promotions retain the source row and witness IDs. Span evidence retains the original references, including nested INSERT paths and duplicate authored references. Duplicate normalized rows remain represented by their normalizer-selected representative and its duplicate source refs.

## Curves and unsupported geometry

Authored `ARC`, `CIRCLE`, `ELLIPSE`, `SPLINE` paths and records with circular-arc metadata have no supported centerline representation here. The reader flattens bulges and hatch edges at 0.01 WCS drawing units after applying INSERT transforms. When the normalized interface has no per-vertex curve metadata, three consecutive same-direction shallow deflections signal a sampled curve. The producer reports `UNSUPPORTED_CURVED_WALL` and retains the whole source record for review. No curved wall is fitted as a single chord. The sampled-turn rule can conservatively flag authored shallow faceting and cannot certify whether every mixed or nearly straight path has an authored curve. A piecewise wall reconstruction with a guaranteed centerline and thickness error would need curve evidence for both faces.

The current fitting rules leave complex tapered, irregularly hatched or densely competing wall faces under review. A centerline mode choice made through a legacy V2 request is not present in the frozen normalized evidence. V3 uses the authored representation signal or provisional perimeter rule described above. An encoding whose role or representation remains ambiguous needs review.

## Integration for Agents 17 and 18

- Agent 17 can run independent opening detection on the same evidence before or alongside wall fitting. Validate association inputs with the shared budget. Use supported spans and gap endpoints from this producer, preserving issues, widths, junctions and source refs. A selected region remains a host-association prerequisite. Keep gap-only hypotheses provisional until independently supported by opening geometry.
- Agent 18 owns materializing canonical opening hosts, reindexing affected junctions, room topology and final validation. Use the upstream review decision when deciding whether geometry can progress. Use `frame.transform.to_wcs` for comparisons with the original drawing and carry the source lineage through any later split or materialization. For V1 response, trace and worker integration, use the frozen projection and size limits.

[Agent 16 verification and limitations](CAD_V3_AGENT16_REPORT.md)
