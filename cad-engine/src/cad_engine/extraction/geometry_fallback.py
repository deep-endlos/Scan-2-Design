"""Adapt geometry recognition to the existing V3 evidence and wall graph."""

from itertools import pairwise

from shapely import LineString, Polygon, box

from ..ingest.architecture import DECORATIVE_ROLES
from ..ingest.normalization import CoordinateTransform, NormalizedEvidence
from .classification import RoleDecision, RoleSignal
from .model import Axis, Budget, SNAP, SpatialIndex, cross, ordered_axis, rounded
from .recognition import Recognizer
from .topology_v3 import Host, _split_face
from .wall_opening_contract import GeometryIssue, OpeningHypotheses, Support, support_for

MIN_BASELINE_EXTENT = 0.6
_NAMES = {"effective_layer", "authored_layer", "insert_name"}


class GeometryPlan:
    def __init__(self, recognition: Recognizer, region: dict):
        self.recognition = recognition
        self.regions = tuple({
            "min": {"x": xmin / recognition.f, "y": ymin / recognition.f},
            "max": {"x": xmax / recognition.f, "y": ymax / recognition.f},
        } for xmin, ymin, xmax, ymax in region["candidates"])
        self.view_bounds = tuple(box(*coordinates) for coordinates in region["candidates"])
        self.by_id = {entity["id"]: i for i, entity in enumerate(recognition.entities)}
        self.boundary = {
            recognition.segs[s].entity for pair in recognition.pairs if pair.boundary for s in (pair.s, pair.t)
        }
        self.casework = {
            recognition.segs[s].entity for pair in recognition.pairs if pair.casework for s in (pair.s, pair.t)
        }
        self.envelope = recognition.mass.convex_hull.buffer(250) if self.regions else Polygon()

    def refine(self, entity: dict, base: RoleDecision) -> RoleDecision:
        """Keep reliable names and require affirmative evidence for geometry roles."""
        if entity["kind"] not in ("path", "hatch") or entity["space"]["kind"] != "model":
            return base
        if any(signal.origin == "user" for signal in base.signals):
            return base
        rec = self.recognition
        i = self.by_id[entity["id"]]
        role = rec.role.get(i)
        kind = rec.klass.get(i)
        names = {signal.role for signal in base.signals if signal.origin in _NAMES}
        is_named = base.role in names and len(names - {"structure"}) <= 1
        if (i in rec.excluded or base.role in ("furniture", "plumbing")
                or names & {"furniture", "plumbing"} and len(names) > 1
                or i in self.boundary and role != "wall"):
            return RoleDecision("decoration", "high", (*base.signals, RoleSignal("decoration", "geometry")),
                                "non_building_review")
        if base.role in DECORATIVE_ROLES or base.reason == "wall_pattern_stroke":
            return base
        if is_named and base.role in ("door", "window", "column", "beam", "structure", "stair"):
            return base
        if is_named and base.role == "wall":
            # Geometric window assemblies are positive contrary evidence.
            # An unpaired named wall can contribute within the supported building envelope.
            if not (kind == "accepted" and role in ("door", "window", "stair")) and any(
                self.envelope.covers(LineString(path)) for path in rec.pts(entity) if len(path) > 1
            ):
                return base
        if kind == "accepted" and role in ("wall", "door", "window", "column", "stair"):
            return RoleDecision(role, "high", (*base.signals, RoleSignal(role, "geometry")), "geometry_recognition")
        # Unknown drawing strokes stay reviewable; exclude them from the native
        # unknown-wall promotion path when the recognizer found no support.
        reason = ("casework_review" if i in self.casework or role == "furniture" else
                  "window_span_review" if role == "window" else "no_building_support")
        return RoleDecision(None, "unknown", base.signals, reason)

    def coverage(self, hosts: tuple[Host, ...], transform: CoordinateTransform, region_index: int) -> float:
        if not hosts:
            return 0
        positions = [transform.to_wcs(point) for host in hosts for point in (host.axis.a, host.axis.b)]
        xs, ys = zip(*((p["x"] * self.recognition.f, p["y"] * self.recognition.f) for p in positions))
        baseline = box(min(xs), min(ys), max(xs), max(ys))
        extent = self.recognition.mass.intersection(self.view_bounds[region_index]).envelope
        return extent.intersection(baseline).area / extent.area if extent.area else 1

    def review_findings(self, evidence: NormalizedEvidence) -> list[GeometryIssue]:
        issues = []
        for row in evidence.records:
            if row.reason not in ("casework_review", "non_building_review") or not row.paths_mm:
                continue
            code = "REVIEW_CASEWORK_OR_FURNITURE" if row.reason == "casework_review" else "REVIEW_NON_BUILDING_GEOMETRY"
            issues.append(GeometryIssue("warning", code, support_for(row), point_mm=row.paths_mm[0].points_mm[0]))
        return issues

    def window_spans(self, evidence: NormalizedEvidence, openings: OpeningHypotheses) -> list[tuple[Axis, Support]]:
        by_id = {row.id: row for row in evidence.records if row.disposition in ("accepted", "unresolved")
                 and row.reason != "region_boundary"}
        spans = [(axis, candidate.support) for candidate in openings.candidates if candidate.kind == "window"
                 for axis in candidate.axes]
        factor = self.recognition.f
        for a, b, members in self.recognition.windows:
            rows = [by_id.get(self.recognition.entities[i]["id"]) for i in members]
            if not all(rows) or a == b:
                continue
            points = [rounded(evidence.transform.to_mm({"x": x / factor, "y": y / factor})) for x, y in (a, b)]
            if points[0] != points[1]:
                spans.append((ordered_axis(*points), support_for(*rows)))
        return spans


def keep_glazing_clear(
    hosts: list[Host], spans: list[tuple[Axis, Support]], budget: Budget,
) -> tuple[list[Host], list[GeometryIssue], bool]:
    """Retain fitted windows. Leave a physical gap at unsupported glazing spans."""
    lines = [axis.geometry() for axis, _ in spans]
    index = SpatialIndex(lines, budget)
    kept, retained = [], set()

    def findings() -> list[GeometryIssue]:
        return [GeometryIssue("unresolved", "UNRESOLVED_WINDOW_SPAN", support,
                              point_mm=axis.at(axis.length / 2))
                for i, (axis, support) in enumerate(spans) if i not in retained]

    for host in hosts:
        covered = []
        axis = host.axis
        for i in index.nearby(axis.geometry(), host.width / 2 + SNAP):
            window, _ = spans[i]
            if abs(cross(axis.direction, window.direction)) > 0.0872 or max(
                abs(axis.across(p)) for p in (window.a, window.b)
            ) > host.width / 2 + SNAP:
                continue
            start, stop = axis.interval(window)
            lo, hi = max(0, start), min(axis.length, stop)
            if hi - lo <= SNAP:
                continue
            if any(o.kind == "window" and o.interval[0] <= lo + 1 and o.interval[1] >= hi - 1
                   for o in host.openings):
                if start >= -1 and stop <= axis.length + 1:
                    retained.add(i)
                continue
            covered.append((lo, hi))
        if not covered:
            kept.append(host)
            continue
        merged = []
        for lo, hi in sorted(covered):
            if merged and lo <= merged[-1][1]:
                start, stop = merged.pop()
                merged.append((start, max(hi, stop)))
            else:
                merged.append((lo, hi))
        # Cutting across a different supported aperture would remove evidence.
        if any(max(lo, o.interval[0]) < min(hi, o.interval[1])
               for lo, hi in merged for o in host.openings):
            return [], findings(), False
        stations = {station for interval in merged for station in interval if 0 < station < axis.length}
        pieces = _split_face(host, {axis.at(s): s for s in stations}, list(host.openings), budget)
        if pieces is None:
            return [], findings(), False
        breaks = [0, *sorted(stations), axis.length]
        kept.extend(piece for piece, (lo, hi) in zip(pieces, pairwise(breaks), strict=True)
                    if not any(start <= lo and hi <= stop for start, stop in merged))
    return kept, findings(), True
