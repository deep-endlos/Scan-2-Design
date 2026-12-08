"""Architectural extraction operation for the frozen CAD CLI."""

from copy import deepcopy

from shapely import box

from ..contracts.records import Unit
from ..contracts.wire import ExtractionReady, IngestedDrawing, MM_PER_UNIT, Request, ReviewCode, ReviewRequired
from ..ingest.inspection import inspect_drawing
from ..ingest.metadata import drawing_metadata
from .boundaries import boundary_features, recover_source_rooms
from .classification import classify, metric_bounds, metric_xy, select_region, source_bounds
from .model import Budget, Diagnostics, geometry_id, point, ref_key
from .openings import aperture_hints, attach_apertures, bridge_apertures, bridge_drawn_thresholds
from .rooms import extract_rooms, semantic_label
from .structure import extract_structure
from .walls import infer_wall_runs, merge_runs, split_junctions


def extract_drawing(
    drawing: IngestedDrawing, request: Request, *, editable_draft: bool = False,
) -> ExtractionReady | ReviewRequired:
    """Return a registered, editable candidate once the material choices are resolved."""
    inspected = inspect_drawing(drawing, request)
    inspection = deepcopy(inspected["inspection"])
    diagnostics = Diagnostics(inspected["diagnostics"])
    overrides = request.get("overrides", {})
    inspection_reasons = inspected["reasons"] if inspected["status"] == "review_required" else []

    def review(*reasons: ReviewCode) -> ReviewRequired:
        return {"status": "review_required", "inspection": inspection, "diagnostics": diagnostics.result(),
                "reasons": list(dict.fromkeys(reasons))}

    unit: Unit | None = overrides.get("unit")
    options = inspection["suggestedUnits"]
    if unit is None:
        if "AMBIGUOUS_UNITS" in inspection_reasons or not options:
            return review("AMBIGUOUS_UNITS")
        unit = options[0]["unit"]
    factor = MM_PER_UNIT[unit]
    budget = Budget()
    features, labels = classify(drawing["records"], unit, overrides, diagnostics)
    boundary = boundary_features(features)
    hints = aperture_hints(features, budget)
    selected_region = overrides.get("regionWcs")
    if selected_region is None:
        metadata = drawing_metadata(drawing)
        dimensions = [
            metric_xy(details.dimension_anchor_wcs, unit)
            for entity in drawing["records"]["entities"]
            if entity["kind"] == "dimension" and entity["space"]["kind"] == "model"
            and not entity["ref"]["insertPath"] and metadata
            and (details := metadata.entities.get(entity["id"])) and details.dimension_anchor_wcs
        ]
        selected_ids, bounds, competing_regions = select_region(
            features, boundary, [hint.axis for hint in hints if hint.strength > 1],
            [label.anchor for label in labels if not label.ref["insertPath"] and semantic_label(label.text)],
            dimensions, budget, diagnostics,
        )
    else:
        selected_ids = {feature.record_id for feature in features if feature.role == "wall"}
        bounds, competing_regions = metric_bounds(selected_region, unit), False
    if not selected_ids or bounds is None:
        diagnostics.add("AMBIGUOUS_ROLE", stage="classification")
        return review("AMBIGUOUS_ROLE")
    x0, y0, x1, y1 = bounds
    # Leave sufficient context around the selected axes for nearby footprints
    # and annotations when the reviewer reuses the suggested bounds.
    padded = x0 - 350, y0 - 350, x1 + 350, y1 + 350
    inspection["suggestedRegionWcs"] = selected_region or source_bounds(padded, factor)
    if competing_regions:
        return review("AMBIGUOUS_REGION")

    region = box(x0 - 600, y0 - 600, x1 + 600, y1 + 600)
    hints = [hint for hint in hints if region.covers(hint.axis.geometry())]
    scoped_features = [feature for feature in features if region.covers(feature.geometry())]
    wall_features = [feature for feature in features if feature.record_id in selected_ids]
    runs, mode = infer_wall_runs(wall_features, overrides.get("wallMode"), budget, diagnostics)
    inspection["suggestedWallMode"] = mode
    if not runs:
        diagnostics.add("AMBIGUOUS_WALL_MODE", (feature.ref for feature in wall_features))
        return review("AMBIGUOUS_WALL_MODE")
    runs = merge_runs(runs, budget)
    runs, hints = bridge_apertures(runs, hints, budget, diagnostics)
    runs, hints = bridge_drawn_thresholds(runs, hints, scoped_features, budget)
    walls = split_junctions(merge_runs(runs, budget), budget)

    source_id = request["context"]["sourceId"]
    digest = request["context"]["artifact"]["sha256"]
    level_id = geometry_id("level_", source_id)
    node_ids = {p: geometry_id("node_", level_id, p) for p in sorted({p for wall in walls for p in (wall.axis.a, wall.axis.b)})}
    wall_ids = [geometry_id("wall_", level_id, wall.axis.a, wall.axis.b) for wall in walls]
    openings = attach_apertures(walls, wall_ids, hints, budget, diagnostics)
    rooms, room_polygons, complete = extract_rooms(walls, wall_ids, level_id, labels, budget, diagnostics)
    recovered = []
    if not complete:
        scoped_boundary = [
            feature for feature in boundary
            if (feature.record_id in selected_ids if feature.role == "wall" else region.covers(feature.geometry()))
        ]
        recovered, footprints = recover_source_rooms(
            scoped_boundary, hints, walls, wall_ids, level_id, labels, room_polygons, budget,
        )
        rooms.extend(recovered)
        room_polygons.extend(footprints)
    structural = extract_structure(scoped_features, walls, room_polygons, budget, diagnostics)
    if not complete and not recovered and (not editable_draft or not walls):
        reasons: list[ReviewCode] = ["INCOMPLETE_TOPOLOGY"]
        for code in ("AMBIGUOUS_ROLE", "AMBIGUOUS_OPENING"):
            if any(row["code"] == code for row in diagnostics.result()):
                reasons.append(code)
        if not rooms and not any(row["code"] == "INCOMPLETE_TOPOLOGY" for row in diagnostics.result()):
            diagnostics.add("INCOMPLETE_TOPOLOGY", (ref for wall in walls for ref in wall.refs))
        return review(*reasons)

    level = {
        "id": level_id, "name": "Ground Floor", "index": 0, "elevationMm": 0, "ceilingHeightMm": None,
        "nodes": [{"id": key, **point(p)} for p, key in node_ids.items()],
        "walls": [
            {"id": key, "startNodeId": node_ids[wall.axis.a], "endNodeId": node_ids[wall.axis.b],
             "thicknessMm": wall.thickness, "loadBearing": None,
             "source": {"kind": "dxf", "ref": "+".join(ref_key(ref) for ref in wall.refs)}}
            for wall, key in zip(walls, wall_ids)
        ],
        "openings": openings, "rooms": rooms, "structural": structural,
    }
    return {
        "status": "ok", "diagnostics": diagnostics.result(),
        "registration": {"sourceId": source_id, "dxfSha256": digest, "space": "model",
                         "measurement": {"unit": unit, "mmPerDrawingUnit": factor}},
        "document": {"schemaVersion": 1, "units": "mm", "levels": [level]},
    }
