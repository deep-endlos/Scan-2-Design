"""CAD V3 orchestration for qualification of a verified single-floor drawing."""

from collections import defaultdict
from dataclasses import dataclass, replace
from math import isfinite
from time import perf_counter

from shapely import Point, Polygon, box

from ..contracts.records import Bounds
from ..contracts.wire import Diagnostic, IngestedDrawing, Request, ReviewCode
from ..diagnostics import EngineError
from ..ingest.normalization import (
    EvidenceRecord, NormalizedEvidence, RegionDecision, StageObservation, normalize_drawing, paths_wcs, region_status,
)
from .classification import Feature, Label, select_region, tokens
from .geometry_fallback import GeometryPlan, MIN_BASELINE_EXTENT, keep_glazing_clear
from .model import Budget, Diagnostics, SpatialIndex, XY, geometry_id, point, ref_key
from .openings import AssociateOpenings, detect_openings
from .recognition import Recognizer
from .rooms import extract_rooms, semantic_label
from .structure import StructuralEvidence, extract_structural_evidence
from .tagged_plan import tagged_graph
from .paired_plan import paired_graph, stair_markers
from .sized_rooms import dimensions, label_matches, label_reach, matches, room_graph, score, size_labels, retain_openings
from .topology_v3 import Host, materialize_hosts
from .vision import Hints, VisionHint
from .wall_opening_contract import GeometryIssue, OpeningAssociations, OpeningHypotheses, WallEvidence, support_for
from .walls import reconstruct_walls


@dataclass(frozen=True, slots=True)
class Qualification:
    evidence: NormalizedEvidence
    walls: WallEvidence
    openings: OpeningHypotheses
    associations: OpeningAssociations
    structure: StructuralEvidence
    hosts: tuple[Host, ...]
    document: dict | None
    review: tuple[ReviewCode, ...]
    issues: tuple[GeometryIssue, ...]
    diagnostics: list[Diagnostic]
    topology_complete: bool
    suggested_region: Bounds | None
    stages: dict[str, dict[str, int]]
    # Competing floor regions, best first, when region selection is ambiguous.
    candidate_regions: tuple[Bounds, ...] = ()
    strategy: str = "step1"


def _view_bounds(evidence: NormalizedEvidence, budget: Budget) -> bool:
    """Detect explicit overlapping plan and non-plan view placements."""
    views: dict[tuple[str, str], list[XY]] = defaultdict(list)
    for row in evidence.records:
        path = row.source["ref"]["insertPath"]
        if not path or row.source["space"]["kind"] != "model":
            continue
        outer = path[0]
        words = tokens(outer["block"])
        kind = "section" if words & {"SECTION", "ELEVATION"} else "plan" if "PLAN" in words else None
        if kind is None:
            continue
        vertices = views[kind, outer["handle"]]
        for segment in row.paths_mm:
            budget.spend(len(segment.points_mm))
            vertices.extend(segment.points_mm)
    plans, sections = [], []
    for (kind, _), vertices in views.items():
        if vertices:
            x, y = zip(*vertices)
            (plans if kind == "plan" else sections).append(box(min(x), min(y), max(x), max(y)))
    index = SpatialIndex(sections, budget)
    return any(plan.intersection(sections[i]).area > 0 for plan in plans for i in index.nearby(plan, 0))


def _region(
    evidence: NormalizedEvidence, openings: OpeningHypotheses, budget: Budget, diagnostics: Diagnostics,
    ranked: list[Bounds] | None = None,
) -> tuple[Bounds | None, bool]:
    if evidence.region.bounds_wcs is not None or evidence.transform is None:
        return evidence.region.bounds_wcs, False
    walls, connectors, labels, dimensions = [], [], [], []
    for row in evidence.records:
        budget.spend()
        record = row.source
        role = row.semantic.role
        if (row.disposition == "accepted" and role in ("wall", "window", "column", "structure")
                and row.paths_mm and row.arc_center_mm is None):
            path, *holes = row.paths_mm
            budget.spend(len(path.points_mm))
            if role == "wall" or role == "window" or (
                    path.closed and max(max(coords) - min(coords) for coords in zip(*path.points_mm)) <= 1600):
                target = walls if role == "wall" else connectors
                target.append(Feature(
                    row.id, role, record["ref"], record["entityType"], path.points_mm, path.closed,
                    tuple(hole.points_mm for hole in holes),
                ))
        if row.anchor_mm is not None and _model_annotation(row) and not record["ref"]["insertPath"]:
            if record["kind"] == "text" and semantic_label(record["text"]):
                labels.append(row.anchor_mm)
            if record["kind"] == "dimension":
                dimensions.append(row.anchor_mm)
    axes = [axis for opening in openings.candidates for axis in opening.axes]
    candidates: list[tuple[float, float, float, float]] = []
    _, bounds, competing = select_region(walls, [*walls, *connectors], axes, labels, dimensions, budget, diagnostics,
                                         include_connected_boundaries=True, ranked_out=candidates)
    if not bounds or bounds[2] <= bounds[0] or bounds[3] <= bounds[1]:
        return None, False
    margin = 600

    def wcs(extent: tuple[float, float, float, float]) -> Bounds:
        x0, y0, x1, y1 = extent
        return {"min": evidence.transform.to_wcs((x0 - margin, y0 - margin)),
                "max": evidence.transform.to_wcs((x1 + margin, y1 + margin))}

    if ranked is not None:
        ranked.extend(wcs(extent) for extent in candidates if extent[2] > extent[0] and extent[3] > extent[1])
    return wcs(bounds), competing or _view_bounds(evidence, budget)


def _model_annotation(row: EvidenceRecord) -> bool:
    return row.source["space"]["kind"] == "model" and row.semantic.role in ("annotation", "dimension")


def _scope(evidence: NormalizedEvidence, bounds: Bounds, budget: Budget) -> NormalizedEvidence:
    """Apply the frozen region disposition to cached normalized records."""
    records = []
    for row in evidence.records:
        budget.spend(1 + sum(len(path.points_mm) for path in row.paths_mm))
        if row.disposition not in ("accepted", "unresolved"):
            records.append(row)
            continue
        anchor = evidence.transform.to_wcs(row.anchor_mm) if row.anchor_mm is not None else None
        relation = region_status(paths_wcs(row.source), anchor, bounds)
        if relation is None:
            records.append(row)
        else:
            disposition = "excluded" if relation == "outside_region" else "unresolved"
            records.append(replace(row, disposition=disposition, reason=relation))
    reasons = tuple(reason for reason in evidence.review_reasons if reason != "AMBIGUOUS_REGION")
    return replace(evidence, region=RegionDecision("selected", bounds), records=tuple(records), review_reasons=reasons)


def _graph_valid(hosts: list[Host], budget: Budget) -> bool:
    lines = [host.axis.geometry() for host in hosts]
    index = SpatialIndex(lines, budget)
    for i, host in enumerate(hosts):
        if not isfinite(host.axis.length) or not isfinite(host.width) or host.width <= 0:
            return False
        for j in index.nearby(lines[i], 0):
            if j <= i:
                continue
            other = hosts[j]
            shared = {host.axis.a, host.axis.b} & {other.axis.a, other.axis.b}
            intersection = lines[i].intersection(lines[j])
            if not intersection.is_empty and not (isinstance(intersection, Point) and intersection.coords[0] in shared):
                return False
    return True


def qualify_drawing(
    drawing: IngestedDrawing, request: Request, budget: Budget | None = None,
    hints: tuple[VisionHint, ...] = (),
) -> Qualification:
    """Keep source refs and unresolved evidence alongside the canonical preview.

    Optional detector hints corroborate authored geometry; they never add any (see vision.py).
    """
    if budget is None:
        budget = Budget()
    run = _select_rooms(drawing, request, budget, hints)
    if not run.document or not run.evidence.region.bounds_wcs:
        return run
    transform, bounds = run.evidence.transform, run.evidence.region.bounds_wcs
    rooms = run.document["levels"][0]["rooms"]
    shapes = [Polygon([(p["x"], p["y"]) for p in room["polygon"]],
                      [[(p["x"], p["y"]) for p in ring] for ring in room.get("holes", [])]) for room in rooms]
    unresolved = {issue.point_mm for issue in run.issues if issue.code in ("REVIEW_ROOM_LABEL", "REVIEW_ROOM_SIZE")}
    missing = []
    for row in run.evidence.records:
        if budget.remaining < len(shapes) + 1:
            break
        budget.spend()
        if (not row.anchor_mm or row.anchor_mm in unresolved or row.source["kind"] != "text"
                or not _model_annotation(row) or not semantic_label(row.source["text"])):
            continue
        wcs = transform.to_wcs(row.anchor_mm)
        if not all(bounds["min"][d] <= wcs[d] <= bounds["max"][d] for d in ("x", "y")):
            continue
        budget.spend(len(shapes))
        anchor = Point(*(wcs[d]*transform.mm_per_drawing_unit for d in ("x", "y")))
        if not any(shape.distance(anchor) <= 75 for shape in shapes):
            missing.append(GeometryIssue("unresolved", "REVIEW_ROOM_LABEL", support_for(row), point_mm=row.anchor_mm))
    return replace(run, issues=(*missing, *run.issues))


def _preserves_openings(previous, candidate, budget):
    spans = [(host.axis, opening) for host in candidate.hosts for opening in host.openings]
    for old in previous.hosts:
        for opening in old.openings:
            budget.spend(len(spans))
            ends = [old.axis.at(t) for t in opening.interval]
            if not any(opening.kind == other.kind and all(
                    abs(axis.along(point)-u) < 6 and abs(axis.across(point)) < 6
                    for point, u in zip(ends, other.interval, strict=True))
                    for axis, other in spans):
                return False
    return True


def _select_rooms(drawing, request, budget, hints):
    run = _recognize(drawing, request, budget, hints)
    choices = request.get("overrides", {})
    if run.review and run.review != ("INCOMPLETE_TOPOLOGY",):
        return run
    if len(run.evidence.records) > 12000 or not run.evidence.transform:
        return run
    if (run.strategy == "geometry" and run.document and not run.document["levels"][0]["rooms"]
            and not run.structure.candidates and not hints and not set(choices) - {"regionWcs", "unit"}
            and run.evidence.region.status == "selected"):
        # This optional pass cannot exhaust the budget reserved for the saved draft.
        allowance = budget.remaining * 3 // 4
        trial = Budget(allowance)
        try:
            graph = paired_graph(run.evidence, trial)
            if graph:
                recovered = _tagged_qualification(run, request, trial, graph_override=graph)
                if recovered and _preserves_openings(run, recovered, trial):
                    run = recovered
        except EngineError as error:
            if error.code != "LIMIT_EXCEEDED":
                raise
        finally:
            budget.spend(allowance - max(0, trial.remaining))
    labels = size_labels(run.evidence)
    if not labels or len(labels) > 128:
        return run
    missing = []
    try:
        best, missing = score(run, labels, budget)
        if (missing and not hints and not set(choices) - {"regionWcs", "unit"}
                and run.evidence.region.status == "selected"):
            candidate = _tagged_qualification(run, request, budget, labels)
            if candidate:
                count, gaps = score(candidate, labels, budget)
                if count > best:
                    run, missing = candidate, gaps
        return replace(run, issues=(*missing, *run.issues))
    except EngineError as error:
        if error.code != "LIMIT_EXCEEDED":
            raise
        return replace(run, issues=(*missing, *run.issues)) if missing else run


def _recognize(drawing, request, budget, hints):
    baseline = _qualify(drawing, request, budget, hints=hints)
    choices = request.get("overrides", {})
    transform = baseline.evidence.transform
    if transform is None or "layerRoles" in choices or choices.get("manualLayerReview"):
        return baseline

    # A unit confirmation changes scale only. Keep the same full-plan search as a declared unit.
    if (baseline.review == ("AMBIGUOUS_ROLE",) and not set(choices) - {"unit"} and not hints
            and not baseline.structure.candidates and not baseline.openings.candidates):
        tagged = _tagged_qualification(baseline, request, budget)
        if tagged:
            return tagged

    # Even a published draft can represent only a fragment. Probe the recognized
    # extent before replacing an incomplete Step 1 draft, with the same bounded job.
    confirmed_region = choices.get("regionWcs")
    try:
        if baseline.document is None and "AMBIGUOUS_ROLE" not in baseline.review:
            if confirmed_region is None or baseline.review != ("INCOMPLETE_TOPOLOGY",):
                return baseline
            # Region confirmation replays the same recognition decision. A
            # supplied region bypasses the baseline's original role decision.
            unscoped = _qualify(drawing, {**request, "overrides": {
                key: value for key, value in choices.items() if key != "regionWcs"
            }}, budget, hints=hints)
            if "AMBIGUOUS_ROLE" not in unscoped.review:
                return baseline
        recognizer = Recognizer(drawing["records"]["entities"], transform.mm_per_drawing_unit, budget, hints)
        plan = GeometryPlan(recognizer, recognizer.run())
    except EngineError as error:
        if error.code != "LIMIT_EXCEEDED":
            raise
        return baseline
    if not plan.regions or confirmed_region is not None and confirmed_region not in plan.regions:
        return baseline
    region_index = plan.regions.index(confirmed_region) if confirmed_region is not None else 0
    if baseline.document is not None and plan.coverage(baseline.hosts, transform, region_index) >= MIN_BASELINE_EXTENT:
        return baseline

    if len(plan.regions) > 1 and confirmed_region is None:
        return replace(baseline, document=None, review=("AMBIGUOUS_REGION",), suggested_region=plan.regions[0],
                       candidate_regions=plan.regions, strategy="geometry")
    try:
        fallback = _qualify(drawing, request, budget, plan=plan, hints=hints)
    except EngineError as error:
        if error.code != "LIMIT_EXCEEDED":
            raise
        fallback = None
    if fallback is not None and fallback.document is not None:
        return fallback
    return replace(fallback or baseline, document=None, review=("AMBIGUOUS_ROLE",), strategy="geometry")


def _qualify(
    drawing: IngestedDrawing, request: Request, budget: Budget, *, plan: GeometryPlan | None = None,
    hints: tuple[VisionHint, ...] = (),
) -> Qualification:
    overrides = request.get("overrides", {})
    diagnostics = Diagnostics(drawing["diagnostics"])
    stages = {}

    def stage(name: str, start: float, before: int, inputs: int, outputs: int, issues: int = 0) -> None:
        stages[name] = {"elapsedMs": round((perf_counter() - start) * 1000), "inputCount": inputs,
                        "outputCount": outputs, "issueCount": issues, "budgetUsed": before - budget.remaining}

    def observe(row: StageObservation) -> None:
        budget.spend(row.input_count + (row.candidate_count or 0))
        stages[row.name] = {"elapsedMs": row.elapsed_ms, "inputCount": row.input_count,
                            "outputCount": row.output_count, "rejectedCount": row.rejected_count,
                            "candidateCount": row.candidate_count or 0}

    evidence = normalize_drawing(drawing, overrides, observe=observe, refine_role=plan.refine if plan else None,
                                 recognized_region=plan.regions[0] if plan else None)
    local_hints = Hints(hints, evidence.transform)
    start, before = perf_counter(), budget.remaining
    openings = detect_openings(evidence, budget, local_hints)
    stage("opening_detection", start, before, len(evidence.records), len(openings.candidates), len(openings.issues))
    start, before = perf_counter(), budget.remaining
    ranked: list[Bounds] = []
    suggested, competing = _region(evidence, openings, budget, diagnostics, ranked)
    auto_selected = bool(suggested and not competing and evidence.region.status == "unresolved")
    if auto_selected:
        evidence = _scope(evidence, suggested, budget)
    selected = evidence.region.status == "selected"
    stage("region_selection", start, before, len(evidence.records), int(selected))
    if auto_selected:
        start, before = perf_counter(), budget.remaining
        openings = detect_openings(evidence, budget, local_hints)
        stage("scoped_opening_detection", start, before, len(evidence.records), len(openings.candidates), len(openings.issues))
    start, before = perf_counter(), budget.remaining
    structure = extract_structural_evidence(evidence, budget)
    stage("structure_detection", start, before, len(evidence.records), len(structure.candidates), len(structure.issues))
    start, before = perf_counter(), budget.remaining
    walls = reconstruct_walls(evidence, budget)
    stage("wall_reconstruction", start, before, len(evidence.records), len(walls.walls), len(walls.issues))
    start, before = perf_counter(), budget.remaining
    associations = AssociateOpenings(evidence)(walls, openings, budget)
    stage("opening_association", start, before, len(openings.candidates),
          sum(a.state in ("attached", "gap_supported") for a in associations.attachments), len(associations.issues))

    bridged = {row.gap_id: row.hypothesis_id for row in associations.attachments if row.gap_id is not None}
    issues = [*walls.issues, *openings.issues, *structure.issues]
    if plan:
        issues.extend(plan.review_findings(evidence))
    hosts: list[Host] = []
    document = None
    complete = False
    review: list[ReviewCode] = []
    if evidence.transform is None:
        review.append("AMBIGUOUS_UNITS")
    elif competing:
        review.append("AMBIGUOUS_REGION")
    elif not selected:
        review.append("AMBIGUOUS_ROLE")
    else:
        start, before = perf_counter(), budget.remaining
        hosts, host_issues = materialize_hosts(walls, openings, associations, budget)
        issues.extend(host_issues)
        if plan:
            hosts, glazing_issues, clear = keep_glazing_clear(hosts, plan.window_spans(evidence, openings), budget)
            issues.extend(glazing_issues)
            if not clear:
                hosts = []
        complete_graph = bool(hosts) and _graph_valid(hosts, budget)
        stage("validation", start, before, len(hosts), len(hosts) if complete_graph else 0)
        if hosts:
            start, before = perf_counter(), budget.remaining
            document, complete = _project(request, evidence, hosts, budget, diagnostics,
                                          polygonize=complete_graph)
            stage("room_polygonization", start, before, len(hosts), len(document["levels"][0]["rooms"]))
        else:
            review.append("INCOMPLETE_TOPOLOGY")
    hosted = {opening.id for host in hosts for opening in host.openings}
    issues = [issue for issue in issues if issue.code != "UNEXPLAINED_WALL_GAP" or not any(
        bridged.get(candidate) in hosted for candidate in issue.candidate_ids)]
    issues.extend(issue for issue in associations.issues
                  if issue.code != "CANONICAL_HOST_PENDING" or not hosted.intersection(issue.candidate_ids))
    return Qualification(evidence, walls, openings, associations, structure, tuple(hosts), document,
                         tuple(review), tuple(issues), diagnostics.result(), complete, suggested, stages,
                         tuple(ranked) if competing else (),
                         ("confirmed" if "regionWcs" in overrides else "geometry") if plan else "step1")


def _project(request: Request, evidence: NormalizedEvidence, hosts: list[Host],
             budget: Budget, diagnostics: Diagnostics, *, polygonize: bool,
             measured=False) -> tuple[dict, bool]:
    transform = evidence.transform
    level_id = geometry_id("level_", request["context"]["sourceId"])
    wall_ids = [geometry_id("wall_", level_id, evidence.source.sha256, h.axis.a, h.axis.b) for h in hosts]
    bounds = evidence.region.bounds_wcs
    lower, upper = transform.to_mm(bounds["min"]), transform.to_mm(bounds["max"])
    labels = [
        Label(row.source["text"], row.anchor_mm, row.source["ref"])
        for row in evidence.records
        if row.source["kind"] == "text" and _model_annotation(row) and row.anchor_mm is not None
        and not (measured and label_reach(row) > 75 and dimensions(row.source["text"]))
        and all(lo <= p <= hi for lo, p, hi in zip(lower, row.anchor_mm, upper))
    ]
    if polygonize:
        rooms, _, complete = extract_rooms([host.as_run() for host in hosts], wall_ids, level_id, labels,
                                           budget, diagnostics, retain_valid_faces=True)
    else:
        diagnostics.add("INCOMPLETE_TOPOLOGY", stage="topology")
        rooms, complete = [], False
    factor = transform.mm_per_drawing_unit
    ox, oy = transform.origin_wcs

    def registered(p: XY) -> dict:
        # V1 camera registration expects absolute WCS millimetres.
        return point((p[0] + ox * factor, p[1] + oy * factor))

    nodes = {p: geometry_id("node_", level_id, p) for p in sorted({p for h in hosts for p in (h.axis.a, h.axis.b)})}
    level = {"id": level_id, "name": "Ground Floor", "index": 0, "elevationMm": 0, "ceilingHeightMm": None,
             "nodes": [{"id": key, **registered(p)} for p, key in nodes.items()],
             "walls": [], "openings": [], "rooms": rooms, "structural": []}
    for host, key in zip(hosts, wall_ids):
        level["walls"].append({
            "id": key, "startNodeId": nodes[host.axis.a], "endNodeId": nodes[host.axis.b], "thicknessMm": host.width,
            "loadBearing": None, "source": {"kind": "dxf", "ref": "+".join(map(ref_key, host.support.source_refs))},
        })
        for opening in host.openings:
            lo, hi = opening.interval
            window = opening.kind == "window"
            level["openings"].append({
                "id": opening.id, "kind": opening.kind, "wallId": key, "offsetMm": lo, "widthMm": hi - lo,
                "heightMm": 1200 if window else 2100, "sillHeightMm": 900 if window else 0,
            })
            diagnostics.add("MISSING_DIMENSION", opening.support.source_refs)
    for room in rooms:
        room["polygon"] = [registered((p["x"], p["y"])) for p in room["polygon"]]
        if "holes" in room:
            room["holes"] = [[registered((p["x"], p["y"])) for p in ring] for ring in room["holes"]]
    return {"schemaVersion": 1, "units": "mm", "levels": [level]}, complete


def _matches_room_dimensions(shape: Polygon, text: str) -> bool:
    return matches(shape, dimensions(text))


def _tagged_qualification(baseline: Qualification, request: Request, budget: Budget,
                          sizes=None, graph_override=None) -> Qualification | None:
    evidence = baseline.evidence
    started, before = perf_counter(), budget.remaining
    unmatched = []
    graph = room_graph(evidence, sizes, budget) if sizes else graph_override or tagged_graph(evidence, budget, unmatched)
    if not graph:
        return None
    hosts, attachments = graph
    if not _graph_valid(hosts, budget):
        return None
    x, y = zip(*(p for host in hosts for p in (host.axis.a, host.axis.b)))
    if max(max(x)-min(x), max(y)-min(y)) > 60_000:
        return None
    transform = evidence.transform
    bounds = {"min": transform.to_wcs((min(x)-600, min(y)-600)),
              "max": transform.to_wcs((max(x)+600, max(y)+600))}
    if sizes:
        bounds = evidence.region.bounds_wcs
        if not retain_openings(hosts, baseline.hosts, budget):
            return None
        attachments = (*attachments, *baseline.associations.attachments)
    else:
        evidence = _scope(evidence, bounds, budget)
    # The original polygonization diagnostics describe a discarded graph.
    diagnostics = Diagnostics([d for d in baseline.diagnostics
                               if not graph_override or d["code"] != "INCOMPLETE_TOPOLOGY"])
    stages = {k: v for k, v in baseline.stages.items()
              if k in ("unit_inference", "normalization", "classification", "structure_detection")}
    stages["region_selection"] = {"inputCount": len(evidence.records), "outputCount": 1, "elapsedMs": 0}
    stages["wall_reconstruction"] = {"inputCount": len(evidence.records), "outputCount": len(hosts),
                                     "budgetUsed": before - budget.remaining,
                                     "elapsedMs": int((perf_counter()-started)*1000)}
    for name in ("opening_detection", "opening_association"):
        stages[name] = {"inputCount": len(evidence.records) if name == "opening_detection" else len(attachments),
                        "outputCount": len(attachments), "elapsedMs": 0}
    started = perf_counter()
    document, complete = _project(request, evidence, hosts, budget, diagnostics, polygonize=True,
                                  measured=bool(sizes))
    rooms = document["levels"][0]["rooms"]
    if not rooms or (not sizes and not any(room["type"] for room in rooms)):
        return None
    # Independent clusters of enclosed rooms can indicate multiple plans.
    connected = {hosts[0].axis.a}
    for host in hosts:
        if host.openings:
            connected = {host.axis.a}
            break
    for _ in hosts:
        prior = len(connected)
        for host in hosts:
            if host.axis.a in connected or host.axis.b in connected:
                connected.update((host.axis.a, host.axis.b))
        if len(connected) == prior:
            break
    if not sizes and any(h.axis.a not in connected and (h.openings or h.axis.b in {
        p for other in hosts if other is not h for p in (other.axis.a, other.axis.b)
    }) for h in hosts):
        return None
    issues = [] if sizes else [
        GeometryIssue("unresolved", "REVIEW_OPENING_TAG", support_for(row), point_mm=row.anchor_mm)
        for row in unmatched
    ]
    if sizes or graph_override:
        issues.append(GeometryIssue("unresolved", "REVIEW_PARTIAL_PLAN", hosts[0].support,
                                    point_mm=hosts[0].axis.a))
    for host in hosts:
        inferred = tuple(key for key, basis in host.thickness_sources if basis == "nominal")
        if inferred:
            issues.append(GeometryIssue("warning", "REVIEW_INFERRED_WALL", host.support,
                                        inferred, host.axis.at(host.axis.length / 2)))
    # Text insertion points sometimes sit in the jamb. Accept a nearby label
    # only for a unique unlabelled room and keep the inference in the trace.
    shapes = [Polygon([(p["x"], p["y"]) for p in room["polygon"]],
                      [[(p["x"], p["y"]) for p in ring] for ring in room.get("holes", [])]) for room in rooms]
    labels = defaultdict(list)
    outdoors = set()
    steps = stair_markers(evidence, budget) if graph_override else set()
    for row in evidence.records:
        if row.source["kind"] != "text" or not _model_annotation(row) or row.anchor_mm is None:
            continue
        wcs = transform.to_wcs(row.anchor_mm)
        if not all(bounds["min"][d] <= wcs[d] <= bounds["max"][d] for d in ("x", "y")):
            continue
        value = semantic_label(row.source["text"])
        if id(row) in steps:
            value = ("Stairwell", "staircase")
        exterior = graph_override and row.source["text"].strip().upper() in {"OPEN", "OPEN AREA", "YARD"}
        if not value and not exterior:
            continue
        anchor = Point(*(v * transform.mm_per_drawing_unit for v in transform.to_wcs(row.anchor_mm).values()))
        budget.spend(len(shapes))
        near = [i for i, shape in enumerate(shapes) if shape.distance(anchor) <= 75]
        if sizes and (size := dimensions(row.source["text"])):
            measured = [i for i, shape in enumerate(shapes) if label_matches(shape, anchor, row, size)]
            if measured or label_reach(row) > 75:
                near = measured
        if exterior:
            if len(near) == 1 and shapes[near[0]].contains(anchor):
                outdoors.add(near[0])
            continue
        if len(near) > 1 and not any(shapes[i].covers(anchor) for i in near):
            near = [i for i in near if _matches_room_dimensions(shapes[i], row.source["text"])]
        if len(near) == 1 and not rooms[near[0]]["type"]:
            labels[near[0]].append(value)
        if len(near) > 1:
            issues.append(GeometryIssue("warning", "REVIEW_ROOM_LABEL", support_for(row), point_mm=row.anchor_mm))
    if sizes:
        issues.extend(baseline.issues)
    for i, matches in labels.items():
        if len(matches) == 1:
            rooms[i]["label"], rooms[i]["type"] = matches[0]
        elif graph_override and {kind for _, kind in matches} <= {"living", "kitchen", "dining"}:
            # Preserve a shared zone without fabricating a separating wall or choosing a room type.
            rooms[i]["label"] = " / ".join(dict.fromkeys(label for label, _ in matches))[:60]
    for index in outdoors:
        if rooms[index]["type"] in (None, "balcony"):
            rooms[index].update(label="Open area", type="outdoor")
    stages["room_polygonization"] = {"inputCount": len(hosts), "outputCount": len(rooms),
                                     "elapsedMs": int((perf_counter()-started)*1000)}
    associations = replace(baseline.associations, attachments=attachments, issues=(),
                           frame=replace(baseline.associations.frame, region=evidence.region))
    return replace(baseline, evidence=evidence, review=(), issues=tuple(issues), hosts=tuple(hosts), associations=associations,
                   document=document, topology_complete=complete, diagnostics=diagnostics.result(),
                   stages=stages, suggested_region=bounds, strategy="geometry")
