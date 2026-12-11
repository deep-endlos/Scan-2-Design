"""Encode the Agent 18 producer's evidence for the Agent 19 wire contract."""

import hashlib
import json
import struct
from collections import Counter

from . import __version__
from .contracts.wire import IngestedDrawing, Overrides, Request
from .diagnostics import EngineError
from .extraction.integration_v3 import Qualification, qualify_drawing
from .extraction.model import Budget, DEFAULT_WALL_THICKNESS, geometry_id, point, refs_union
from .ingest.metadata import drawing_metadata

# v3.5 keeps unflagged and touching hatch footprints, restores room labels as plan-view evidence
# and accepts optional plan-detector hints (see extraction/vision.py).
ENGINE_VERSION = __version__ + "-v3.5"
# Bump the profile whenever fixed producer defaults or publication decisions change.
CONFIG_PROFILE = "scan-design/cad-v3-config/1"
REF_LIMIT = 512
ISSUE_LIMIT = 2048
CANDIDATE_REGION_LIMIT = 8


def config_sha256(overrides: Overrides) -> str:
    """Use ordered ASCII records, UTF-8 hex layer names and IEEE-754 bounds."""
    region = overrides.get("regionWcs")
    bounds = "" if region is None else ",".join(
        struct.pack(">d", region[end][axis] or 0.0).hex()
        for end in ("min", "max") for axis in ("x", "y")
    )
    lines = [
        CONFIG_PROFILE,
        f"engine={ENGINE_VERSION}",
        f"budget={Budget().remaining}",
        f"nominalWallMm={DEFAULT_WALL_THICKNESS:g}",
        "wallPolicy=measured_with_authored_centerlines",
        f"unit={overrides.get('unit', '')}",
        f"wallMode={overrides.get('wallMode', '')}",
        f"region={bounds}",
        f"layerRolesPresent={int('layerRoles' in overrides)}",
    ]
    if overrides.get("manualLayerReview"):
        lines.append("manualLayerReview=1")
    roles = overrides.get("layerRoles", {})
    for name in sorted(roles, key=lambda value: value.encode("utf-8")):
        lines.append(f"layer={name.encode('utf-8').hex()}:{roles[name]}")
    return hashlib.sha256(("\n".join(lines) + "\n").encode("ascii")).hexdigest()


def _refs(refs: tuple, *, required: bool = False) -> list:
    if required and (not refs or len(refs) > REF_LIMIT or any(len(ref["insertPath"]) > 32 for ref in refs)):
        raise EngineError("LIMIT_EXCEEDED")
    return list(refs)


def _issues(run: Qualification, *, byte_budget: int, extra: tuple[str, ...]) -> list[dict]:
    """Keep individual issues until a bound is reached, then count omitted rows by code."""
    rows, omitted = [], Counter()
    for code in extra:
        rows.append({"code": code, "messageKey": code, "state": "unresolved",
                     "sourceRefs": [], "candidateIds": []})
    size = sum(len(json.dumps(row, ensure_ascii=False).encode("utf-8")) + 1 for row in rows)
    for diagnostic in run.diagnostics:
        code = diagnostic["code"]
        row = {"code": code, "messageKey": f"{code}_COUNT_{diagnostic['count']}", "state": "warning",
               "sourceRefs": diagnostic["examples"], "candidateIds": []}
        row_size = len(json.dumps(row, ensure_ascii=False).encode("utf-8")) + 1
        if size + row_size > byte_budget:
            row["sourceRefs"] = []
            row_size = len(json.dumps(row).encode("utf-8")) + 1
        rows.append(row)
        size += row_size
    for issue in run.issues:
        refs, candidates = issue.support.source_refs, issue.candidate_ids
        if len(rows) >= ISSUE_LIMIT - 256 or len(refs) > REF_LIMIT or len(candidates) > REF_LIMIT:
            omitted[issue.state, issue.code] += 1
            continue
        row = {"code": issue.code, "messageKey": issue.code, "state": issue.state,
               "sourceRefs": list(refs), "candidateIds": list(candidates)}
        if issue.point_mm is not None and run.evidence.transform is not None:
            transform = run.evidence.transform
            absolute = {axis: value * transform.mm_per_drawing_unit
                        for axis, value in transform.to_wcs(issue.point_mm).items()}
            if all(abs(value) <= 1_000_000_000 for value in absolute.values()):
                row["pointMm"] = absolute
        row_size = len(json.dumps(row, ensure_ascii=False).encode("utf-8")) + 1
        if size + row_size > byte_budget:
            omitted[issue.state, issue.code] += 1
            continue
        size += row_size
        rows.append(row)
    for (state, code), count in sorted(omitted.items()):
        rows.append({"code": code, "messageKey": f"{code}_ADDITIONAL_{count}", "state": state,
                     "sourceRefs": [], "candidateIds": []})
    if len(rows) > ISSUE_LIMIT:
        raise EngineError("LIMIT_EXCEEDED")
    return rows


def _lineage(kind: str, key: str, candidates: list[str], refs: tuple, **details) -> dict:
    if len(candidates) > REF_LIMIT:
        raise EngineError("LIMIT_EXCEEDED")
    return {"kind": kind, "id": key, "relation": "derived_from" if kind == "room" else "supported_by",
            "candidateIds": candidates, "sourceRefs": _refs(refs, required=kind != "room"), **details}


def _canonical(run: Qualification, selected: dict, common: dict, request: Request, read_ms: int) -> dict:
    level = run.document["levels"][0]
    transform = run.evidence.transform
    factor = transform.mm_per_drawing_unit
    ox, oy = transform.origin_wcs

    def registered(p: tuple[float, float]) -> dict:
        return point((p[0] + ox * factor, p[1] + oy * factor))

    attachments = {row.hypothesis_id: row for row in run.associations.attachments}
    elements = []
    for wall, host in zip(level["walls"], run.hosts, strict=True):
        wall["source"] = {"kind": "dxf"}
        support = dict(host.thickness_sources)
        candidates = list(support)
        refs = host.support.source_refs
        for opening in host.openings:
            attachment = attachments[opening.id]
            if attachment.gap_id and attachment.gap_id not in candidates:
                candidates.append(attachment.gap_id)
        # A nominal span prevents the combined width being considered measured.
        basis = next((value for value in ("nominal", "paired_faces", "footprint") if value in support.values()), None)
        if basis is None:
            raise EngineError("ENGINE_FAILURE")
        elements.append(_lineage("wall", wall["id"], candidates, refs, thicknessBasis=basis,
                                 **({"origin": "geometry"} if run.strategy != "step1" else {})))

    associations = []
    hosted = set()
    for opening in level["openings"]:
        key = opening["id"]
        hosted.add(key)
        attachment = attachments[key]
        refs = _refs(attachment.support.source_refs, required=True)
        opening.pop("heightMm")
        opening.pop("sillHeightMm")
        opening["vertical"] = {"status": "unknown", "reason": "source_is_planar", "sourceRefs": refs}
        elements.append(_lineage("opening", key, [key], attachment.support.source_refs))
        row = {"state": attachment.state, "hypothesisId": key, "openingId": key, "wallId": opening["wallId"],
               "selectedAxisMm": {"a": registered(attachment.selected_axis.a), "b": registered(attachment.selected_axis.b)},
               "sourceRefs": refs}
        row.update({"gapId": attachment.gap_id} if attachment.state == "gap_supported"
                   else {"wallCandidateId": attachment.wall_id})
        associations.append(row)
    for key, attachment in attachments.items():
        if key in hosted:
            continue
        dropped = attachment.state in ("attached", "gap_supported")
        competitors = list(dict.fromkeys(
            item for item in (*attachment.competing_host_ids, attachment.wall_id, attachment.gap_id) if item
        ))
        if len(competitors) > REF_LIMIT or len(attachment.support.source_refs) > REF_LIMIT:
            raise EngineError("LIMIT_EXCEEDED")
        associations.append({
            "state": "unresolved" if dropped else attachment.state, "hypothesisId": key,
            "reason": "CANONICAL_HOST_CONFLICT" if dropped else attachment.reason,
            "competingHostIds": competitors, "sourceRefs": _refs(attachment.support.source_refs),
        })

    for item in run.structure.candidates:
        key = geometry_id(item.kind + "_", item.id)
        vertical = item.elevation
        refs = refs_union(item.support.source_refs, vertical.refs)
        evidence = {"status": vertical.status, "sourceRefs": _refs(vertical.refs)}
        if vertical.status == "unknown":
            evidence["reason"] = vertical.reason
        elif vertical.status == "measured":
            evidence.update(datum=vertical.datum, bottomMm=vertical.bottom_mm, topMm=vertical.top_mm)
        else:
            raise EngineError("ENGINE_FAILURE")
        elements.append(_lineage("structural", key, [item.id], refs))
        level["structural"].append({
            "id": key, "kind": item.kind, "status": "suggested", "detectedBy": "heuristic", "vertical": evidence,
            "geometry": {"shape": "polygon", "outline": list(map(registered, item.outline_mm)),
                         "holes": [list(map(registered, ring)) for ring in item.holes_mm]},
        })
    for room in level["rooms"]:
        room.setdefault("holes", [])
        elements.append(_lineage("room", room["id"], room["boundaryWallIds"], ()))

    trace = {
        **common,
        "stages": [{"name": "read", "elapsedMs": read_ms, "inputCount": 1,
                    "outputCount": len(run.evidence.records)},
                   *({"name": name, **counts} for name, counts in run.stages.items())],
        "elements": elements,
        "openingAssociations": associations,
    }
    return {
        "status": "ok", "diagnostics": run.diagnostics,
        "registration": {"sourceId": request["context"]["sourceId"], "dxfSha256": common["sourceSha256"],
                         "space": "model", "measurement": {"unit": selected["unit"], "mmPerDrawingUnit": factor}},
        "draft": {"schemaVersion": 1, "units": "mm", "frame": "absolute_wcs_mm", "level": level},
        "trace": trace,
    }


def extract_publication(
    drawing: IngestedDrawing, request: Request, read_ms: int, *, hints: tuple = (), vision: dict | None = None,
) -> dict:
    if request["context"]["artifact"]["sourceKind"] != "dxf":
        raise EngineError("UNSUPPORTED_FORMAT")
    run = qualify_drawing(drawing, request, hints=hints)
    choices = request.get("overrides", {})
    evidence = run.evidence
    region = evidence.region.bounds_wcs
    selected = {}
    if evidence.unit.unit:
        selected.update(unit=evidence.unit.unit, unitEvidence={
            "user_override": "user", "declared_unit": "header",
            "explicit_dimension": "dimension", "corroborated_geometry": "geometry",
        }[evidence.unit.reason])
    if region:
        selected.update(regionWcs=region, regionDecision="user" if "regionWcs" in choices else "automatic")

    # The mixed producer keeps explicit centerlines and measured faces in one
    # graph. The frozen mode summarizes the established policy, per-wall bases
    # retain the actual evidence.
    bases = {basis for host in run.hosts for _, basis in host.thickness_sources}
    observed_mode = ("double_line" if bases & {"paired_faces", "footprint"} else
                     "centerline" if bases == {"nominal"} else None)
    mode = choices.get("wallMode", observed_mode)
    if mode:
        selected.update(wallMode=mode, wallModeDecision="user" if "wallMode" in choices else "automatic")

    reasons = list(run.review)
    if choices.get("manualLayerReview"):
        reasons = ["AMBIGUOUS_ROLE", *[reason for reason in reasons if reason == "AMBIGUOUS_UNITS"]]
    extra = []
    if run.document is not None:
        if not run.topology_complete or "INCOMPLETE_TOPOLOGY" in reasons:
            extra.append("INCOMPLETE_TOPOLOGY")
        reasons = [reason for reason in reasons if reason != "INCOMPLETE_TOPOLOGY"]
    if observed_mode and mode != observed_mode:
        reasons.append("AMBIGUOUS_WALL_MODE")
        extra.append("WALL_POLICY_CONFLICT")
    if not region and not reasons:
        reasons.append("AMBIGUOUS_REGION")
    if not mode and not reasons:
        reasons.append("AMBIGUOUS_WALL_MODE")
    if run.document is None and not reasons:
        reasons.append("INCOMPLETE_TOPOLOGY")
    if region and evidence.transform:
        factor = evidence.transform.mm_per_drawing_unit
        if any(abs(region[end][axis] * factor) > 1_000_000_000
               for end in ("min", "max") for axis in ("x", "y")) or any(
            (region["max"][axis] - region["min"][axis]) * factor > 10_000_000 for axis in ("x", "y")
        ):
            if "AMBIGUOUS_REGION" not in reasons:
                reasons.append("AMBIGUOUS_REGION")
            extra.append("REGION_OUTSIDE_METRIC_BUDGET")

    common = {"schemaVersion": 1, "sourceSha256": evidence.source.sha256,
              "configSha256": config_sha256(choices), "overrides": choices, "selected": selected,
              "strategy": run.strategy}
    if vision:
        # Detector hints change which evidence corroborates; record the exact model.
        common["vision"] = vision
    # Reserve space for per-code totals after detailed review rows are capped.
    budget = 208 * 1024 - len(json.dumps(common, ensure_ascii=False).encode("utf-8")) if reasons else 1024 * 1024
    common["unresolved"] = _issues(run, byte_budget=budget, extra=tuple(extra))
    if reasons:
        metadata = drawing_metadata(drawing)
        inspection = {
            "modelBoundsWcs": drawing["records"]["modelBoundsWcs"], "layers": metadata.layers,
            "suggestedUnits": evidence.unit.candidates, "suggestedWallMode": observed_mode,
            "suggestedRegionWcs": run.suggested_region or region,
        }
        # Additive: ranked competing regions so the user can pick one floor plan.
        candidates = list(run.candidate_regions[:CANDIDATE_REGION_LIMIT])
        if "AMBIGUOUS_REGION" in reasons and len(candidates) > 1 and candidates[0] == inspection["suggestedRegionWcs"]:
            inspection["candidateRegionsWcs"] = candidates
        return {
            "status": "review_required", "diagnostics": run.diagnostics, "reasons": reasons,
            "inspection": inspection,
            "reviewEvidence": common,
        }
    return _canonical(run, selected, common, request, read_ms)
