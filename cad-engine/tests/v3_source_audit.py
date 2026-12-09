"""Write opt-in local evidence and a WCS-aligned overlay for a qualification trial."""

import json
from collections import Counter
from dataclasses import asdict
from html import escape

from cad_engine.ingest.normalization import paths_wcs


def write_source_audit(output, fixture_id, drawing, result):
    evidence = result.evidence
    transform = evidence.transform
    hosted = {opening.id for host in result.hosts for opening in host.openings}

    def axis_wcs(axis):
        return [transform.to_wcs(p) for p in (axis.a, axis.b)]

    rows = [
        {"ref": row.source["ref"], "layer": row.source["effectiveLayer"],
         "authoredLayer": row.source["authoredLayer"], "role": row.semantic.role,
         "type": row.source["entityType"], "disposition": row.disposition,
         "reason": row.reason, "paths": paths_wcs(row.source),
         **({key: row.source[key] for key in ("displayedText", "measuredDrawingUnits")}
            if row.source["kind"] == "dimension" else {}),
         **({"text": row.source["text"], "anchor": row.source["anchorWcs"]}
            if row.source["kind"] == "text" else {}),
         **({"dimension": asdict(row.details)} if row.source["kind"] == "dimension" and row.details else {})}
        for row in evidence.records if row.source["space"]["kind"] == "model"
    ]
    choices = {row.hypothesis_id: row for row in result.associations.attachments}
    walls = [{"axisWcs": axis_wcs(w.axis), "id": w.id, "eligible": w.host_eligible,
              "thickness": asdict(w.thickness), "support": asdict(w.support),
              "alternatives": [asdict(t) for t in w.competing_thicknesses]} for w in result.walls.walls]
    apertures = [
        {"id": o.id, "kind": o.kind, "axesWcs": [axis_wcs(axis) for axis in o.axes],
         "support": asdict(o.support), "hosted": o.id in hosted, "association": asdict(choices[o.id])}
        for o in (*result.openings.candidates, *result.associations.gap_hypotheses)
    ]
    region = evidence.region.bounds_wcs or result.suggested_region
    audit = {
        "sourceSha256": evidence.source.sha256, "insunits": drawing["records"]["insunits"],
        "unit": asdict(evidence.unit), "modelBoundsWcs": drawing["records"]["modelBoundsWcs"],
        "selectedRegionWcs": evidence.region.bounds_wcs, "suggestedRegionWcs": result.suggested_region,
        "layers": Counter(row["layer"] for row in rows),
        "blocks": Counter(step["block"] for row in rows for step in row["ref"]["insertPath"]),
        "records": rows, "wallCandidates": walls, "openings": apertures,
        "diagnostics": result.diagnostics,
        "issues": [asdict(issue) for issue in result.issues],
        "hosts": [{"axisWcs": axis_wcs(host.axis), "support": asdict(host.support)} for host in result.hosts],
    }
    (output / f"{fixture_id}.audit.json").write_text(json.dumps(audit), encoding="utf-8")
    bounds = drawing["records"]["modelBoundsWcs"]
    if bounds:
        write_overlay(output / f"{fixture_id}.svg", bounds, audit)
    if region:
        write_overlay(output / f"{fixture_id}.region.svg", region, audit)


def write_overlay(path, bounds, audit):
    x, y = bounds["min"]["x"], bounds["max"]["y"]
    width, height = bounds["max"]["x"] - x, y - bounds["min"]["y"]
    if min(width, height) <= 0:
        return
    pen = max(width, height) / 1200
    vectors = []

    def line(points, color, width=1, title="", closed=False):
        if not points:
            return
        if closed:
            points = [*points, points[0]]
        coords = " ".join(f'{p["x"]:.10g},{-p["y"]:.10g}' for p in points)
        vectors.append(f'<polyline points="{coords}" stroke="{color}" stroke-width="{width * pen}">'
                       f'<title>{escape(title)}</title></polyline>')

    for row in audit["records"]:
        color = {"wall": "#687580", "door": "#828938", "window": "#6a6da0"}.get(row["role"], "#ccd1d5")
        title = " / ".join([row["layer"], *(step["handle"] for step in row["ref"]["insertPath"]),
                            row["ref"]["handle"]])
        for candidate in row["paths"]:
            line(candidate["pointsWcs"], color, title=title, closed=candidate["closed"])
    for candidate in audit["wallCandidates"]:
        if not candidate["eligible"]:
            line(candidate["axisWcs"], "#de9338", 2, candidate["id"])
    for host in audit["hosts"]:
        line(host["axisWcs"], "#168a8b", 2.5, " / ".join(ref["handle"] for ref in host["support"]["source_refs"]))
    for aperture in audit["openings"]:
        for axis in aperture["axesWcs"]:
            color = "#4b37d0" if aperture["hosted"] else "#bd375a"
            line(axis, color, 3, f'{aperture["kind"]} {aperture["association"]["reason"]}')
    for key in ("selectedRegionWcs", "suggestedRegionWcs"):
        if region := audit[key]:
            a, b = region["min"], region["max"]
            line([a, {"x": b["x"], "y": a["y"]}, b, {"x": a["x"], "y": b["y"]}],
                 "#476fa3", 2, key, closed=True)
    path.write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{x} {-y} {width} {height}" width="1400" height="1000">'
        '<title>WCS overlay. Gray source, teal hosts, amber incomplete faces, purple hosted apertures, red alternatives.</title>'
        f'<g fill="none">{"".join(vectors)}</g></svg>', encoding="utf-8")
