from collections import Counter

from ..contracts.wire import Diagnostic, IngestedDrawing, Inspection, InspectionReady, LayerInventory, Request, ReviewRequired
from .metadata import drawing_metadata
from .units import resolve_units


def inspect_drawing(drawing: IngestedDrawing, request: Request) -> InspectionReady | ReviewRequired:
    """Surface source inventory and decisions that can be made at ingestion."""
    units = resolve_units(drawing, request.get("overrides", {}).get("unit"))
    metadata = drawing_metadata(drawing)
    if metadata is None:
        counts: dict[str, Counter[str]] = {}
        for entity in drawing["records"]["entities"]:
            if not entity["ref"]["insertPath"]:
                counts.setdefault(entity["authoredLayer"], Counter())[entity["space"]["kind"]] += 1
        layers: list[LayerInventory] = [
            {"name": name, "modelEntityCount": count["model"], "paperEntityCount": count["paper"]}
            for name, count in sorted(counts.items())
        ]
    else:
        layers = metadata.layers

    inspection: Inspection = {
        "modelBoundsWcs": drawing["records"]["modelBoundsWcs"], "layers": layers,
        "suggestedUnits": units.candidates, "suggestedWallMode": None, "suggestedRegionWcs": None,
    }
    if units.unit is None:
        ambiguity: Diagnostic = {
            "code": "AMBIGUOUS_UNITS", "stage": "ingestion", "severity": "warning",
            "count": max(1, len(units.dimension_refs)), "examples": units.dimension_refs,
        }
        return {"status": "review_required", "diagnostics": [*drawing["diagnostics"], ambiguity],
                "inspection": inspection, "reasons": ["AMBIGUOUS_UNITS"]}
    return {"status": "ok", "diagnostics": drawing["diagnostics"], "inspection": inspection}
