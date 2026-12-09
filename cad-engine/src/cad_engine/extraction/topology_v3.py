"""Assemble a single-floor wall graph from validated wall and aperture evidence."""

from collections import defaultdict
from dataclasses import dataclass
from itertools import pairwise

from shapely import Point

from .model import MAX_WALL_THICKNESS, SNAP, Axis, Budget, SpatialIndex, XY, dot, ordered_axis
from .wall_opening_contract import (
    GeometryIssue, OpeningAssociations, OpeningHypotheses, OpeningKind, Support,
    ThicknessBasis, WallEvidence, merge_support,
)
from .walls import Run


@dataclass(frozen=True, slots=True)
class HostedOpening:
    id: str
    kind: OpeningKind
    interval: tuple[float, float]
    support: Support


@dataclass(frozen=True, slots=True)
class Host:
    axis: Axis
    width: float
    support: Support
    openings: tuple[HostedOpening, ...] = ()
    # Producer identities survive seam removal for publication.
    thickness_sources: tuple[tuple[str, ThicknessBasis], ...] = ()

    def as_run(self) -> Run:
        return Run(self.axis, self.width, self.support.source_refs)


def _coalesce(hosts: list[Host], budget: Budget) -> list[Host]:
    """Remove collinear seams without changing a junction, width or aperture."""
    ends: dict[XY, list[int]] = defaultdict(list)
    for i, host in enumerate(hosts):
        ends[host.axis.a].append(i)
        ends[host.axis.b].append(i)
    seams: dict[int, dict[XY, int]] = defaultdict(dict)
    for node, members in ends.items():
        budget.spend(len(members))
        if len(members) != 2:
            continue
        i, j = members
        left, right = hosts[i], hosts[j]
        if (left.width == right.width and dot(left.axis.direction, right.axis.direction) > 0
                and abs(left.axis.across(right.axis.a)) <= 1e-7
                and abs(left.axis.across(right.axis.b)) <= 1e-7
                and (left.axis.a == node) != (right.axis.a == node)):
            seams[i][node], seams[j][node] = j, i

    visited: set[int] = set()
    result = []
    for first in range(len(hosts)):
        if first in visited or len(seams[first]) == 2:
            continue
        path = []
        index = first
        while index not in visited:
            budget.spend()
            visited.add(index)
            path.append(hosts[index])
            children = [i for i in seams[index].values() if i not in visited]
            if not children:
                break
            index = children[0]
        if len(path) == 1:
            result.extend(path)
            continue
        path.sort(key=lambda host: host.axis.a)
        axis = ordered_axis(path[0].axis.a, path[-1].axis.b)
        apertures = []
        for host in path:
            offset = axis.along(host.axis.a)
            apertures.extend(
                HostedOpening(o.id, o.kind, (offset + o.interval[0], offset + o.interval[1]), o.support)
                for o in host.openings
            )
        result.append(Host(
            axis, path[0].width, merge_support(*(h.support for h in path)), tuple(apertures),
            tuple(dict.fromkeys(source for host in path for source in host.thickness_sources)),
        ))
    return sorted(result, key=lambda host: (host.axis.a, host.axis.b))


def materialize_hosts(
    walls: WallEvidence, openings: OpeningHypotheses, associations: OpeningAssociations, budget: Budget,
) -> tuple[list[Host], list[GeometryIssue]]:
    """Use gap terminals as new edges only where independent openings resolve them."""
    spans = {w.id: w for w in walls.walls if w.host_eligible}
    hosts = {
        key: Host(w.axis, w.thickness.value_mm, w.support, thickness_sources=((key, w.thickness.basis),))
        for key, w in spans.items()
    }
    gaps = {g.id: g for g in walls.gaps}
    hypotheses = {h.id: h for h in openings.candidates}
    assignments: dict[str, list[HostedOpening]] = defaultdict(list)
    gap_hosts: dict[str, Host] = {}
    issues = []
    for attachment in associations.attachments:
        budget.spend()
        if attachment.state not in ("attached", "gap_supported"):
            continue
        hypothesis = hypotheses[attachment.hypothesis_id]
        if attachment.state == "attached":
            key = attachment.wall_id
            interval = attachment.interval_mm
        else:
            gap = gaps[attachment.gap_id]
            key = gap.id
            left, right = (hosts[end.wall_id] for end in gap.ends)
            # The noded graph keeps the exact pre-existing terminals. Width uses
            # the narrower supported side at a material transition.
            narrower = left if left.width <= right.width else right
            tied_sources = right.thickness_sources if left.width == right.width else ()
            gap_hosts[key] = Host(
                gap.axis, narrower.width, attachment.support,
                thickness_sources=tuple(dict.fromkeys((*narrower.thickness_sources, *tied_sources))),
            )
            lo, hi = gap.axis.interval(attachment.selected_axis)
            interval = max(0.0, lo), min(gap.axis.length, hi)
        assignments[key].append(HostedOpening(hypothesis.id, hypothesis.kind, interval, attachment.support))

    # Compare all proposed edges to the supported graph and to one another.
    # A crossing at an interior station would require a new, unproved junction.
    keys = [*hosts, *gap_hosts]
    lines = [host.axis.geometry() for host in (*hosts.values(), *gap_hosts.values())]
    index = SpatialIndex(lines, budget)
    rejected = set()
    for i in range(len(hosts), len(keys)):
        host = gap_hosts[keys[i]]
        for j in index.nearby(lines[i], 0):
            if i == j:
                continue
            other = hosts.get(keys[j]) or gap_hosts[keys[j]]
            crossing = lines[i].intersection(lines[j])
            shared_ends = {host.axis.a, host.axis.b} & {other.axis.a, other.axis.b}
            if not crossing.is_empty and not (isinstance(crossing, Point) and crossing.coords[0] in shared_ends):
                rejected.add(keys[i])
                if keys[j] in gap_hosts:
                    rejected.add(keys[j])
    combined = []
    for key, host in (*hosts.items(), *gap_hosts.items()):
        apertures = sorted(assignments[key], key=lambda o: (o.interval, o.id))
        if key in rejected or any(a.interval[1] - b.interval[0] > 1e-7 for a, b in pairwise(apertures)):
            issues.append(GeometryIssue(
                "unresolved", "CANONICAL_HOST_CONFLICT",
                merge_support(host.support, *(o.support for o in apertures)),
                (key, *(o.id for o in apertures)),
            ))
            if key in gap_hosts:
                continue
            apertures = []
        combined.append(Host(host.axis, host.width, host.support, tuple(apertures), host.thickness_sources))
    result = _coalesce(combined, budget)
    degrees = defaultdict(int)
    for host in result:
        degrees[host.axis.a] += 1
        degrees[host.axis.b] += 1
    apertures = [(host, opening) for host in result for opening in host.openings]
    aperture_lines = [
        ordered_axis(host.axis.at(opening.interval[0]), host.axis.at(opening.interval[1])).geometry()
        for host, opening in apertures
    ]
    aperture_index = SpatialIndex(aperture_lines, budget)
    for host in result:
        for endpoint in (host.axis.a, host.axis.b):
            if degrees[endpoint] != 1:
                continue
            tip = Point(endpoint)
            for index in aperture_index.nearby(tip, MAX_WALL_THICKNESS / 2 + SNAP):
                other, opening = apertures[index]
                crossing = host.axis.intersection(other.axis)
                if other is host or crossing is None:
                    continue
                source_station, aperture_station = crossing
                extension = max(-source_station, source_station - host.axis.length)
                if (0 < extension <= other.width / 2 + SNAP
                        and abs(host.axis.along(endpoint) - source_station) <= other.width / 2 + SNAP
                        and opening.interval[0] + SNAP < aperture_station < opening.interval[1] - SNAP):
                    issues.append(GeometryIssue("unresolved", "WALL_TERMINATES_AT_OPENING",
                                                merge_support(host.support, opening.support), (opening.id,)))
    return result, issues
