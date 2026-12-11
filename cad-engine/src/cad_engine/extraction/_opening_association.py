"""Fit aperture hypotheses to immutable V3 wall evidence."""

from collections import Counter, defaultdict
from dataclasses import dataclass

from ..ingest.normalization import NormalizedEvidence
from ._opening_evidence import _different_authorship, _frame_issues, _ordered_issues, _PROMOTABLE_REASONS, _valid_width
from .model import MAX_WALL_THICKNESS, SNAP, Axis, Budget, SpatialIndex, cross, rounded
from .wall_opening_contract import (
    GeometryIssue, OpeningAssociations, OpeningAttachment, OpeningHypotheses, OpeningHypothesis,
    Promotion, Support, TerminalGap, WallEnd, WallEvidence, gap_hypothesis_id, merge_support, metric_axis,
    terminal_gap_id, validate_association_inputs, validate_opening_associations,
)

_ANGLE_SINE = 0.0872  # Five degrees.
_END_OVERHANG_MM = 15.0
_GAP_END_FIT_MM = 90.0
_LATERAL_PAD_MM = 25.0
_AMBIGUITY_COST_MM = 35.0
_TERMINAL_REACH_MM = 1800.0 + MAX_WALL_THICKNESS / 2  # Widest valid aperture plus half the widest wall.
_TRANSVERSE_SINE = 0.866  # A transverse wall meets the terminal axis at 60 degrees or more.


@dataclass(frozen=True, slots=True)
class _Host:
    id: str
    axis: Axis
    width_mm: float
    support: Support
    gap: bool
    nominal: bool
    # Gap hosts: the clear aperture along the axis. A terminal gap stops at the transverse face.
    clear: tuple[float, float] | None = None
    terminal: TerminalGap | None = None


@dataclass(frozen=True, slots=True)
class _Fit:
    host: _Host
    axis: Axis
    interval: tuple[float, float]
    cost: float


def _hosts(walls: WallEvidence, budget: Budget) -> list[_Host]:
    by_id = {wall.id: wall for wall in walls.walls}
    result = []
    for wall in walls.walls:
        if wall.host_eligible:
            result.append(_Host(wall.id, wall.axis, wall.thickness.value_mm, wall.support, False,
                                wall.thickness.basis == "nominal"))
    for gap in walls.gaps:
        budget.spend()
        first, last = (by_id[end.wall_id] for end in gap.ends)
        if not (first.host_eligible and last.host_eligible):
            continue
        if any(abs(cross(wall.axis.direction, gap.axis.direction)) > _ANGLE_SINE for wall in (first, last)):
            continue
        if gap.axis.interval(first.axis)[1] > 0.000001 or gap.axis.interval(last.axis)[0] < gap.axis.length - 0.000001:
            continue
        widths = first.thickness.value_mm, last.thickness.value_mm
        nominal = any(wall.thickness.basis == "nominal" for wall in (first, last))
        if abs(widths[0] - widths[1]) > max(25, min(widths) * 0.25) and not nominal:
            continue
        result.append(_Host(gap.id, gap.axis, min(widths), gap.support, True, nominal))
    return sorted(result, key=lambda host: host.id)


def _fit(axis: Axis, host: _Host) -> tuple[_Fit | None, bool]:
    span = host.axis
    if abs(cross(span.direction, axis.direction)) > _ANGLE_SINE:
        return None, False
    lateral = max(abs(span.across(axis.a)), abs(span.across(axis.b)))
    if lateral > min(350, host.width_mm / 2 + _LATERAL_PAD_MM):
        return None, False
    lo, hi = span.interval(axis)
    if max(lo, 0) >= min(hi, span.length):
        return None, False
    if host.gap:
        start, stop = host.clear or (0.0, span.length)
        end_error = max(abs(lo - start), abs(hi - stop))
        if end_error > min(_GAP_END_FIT_MM, 0.15 * (stop - start)):
            return None, True
        cost = lateral + end_error
    else:
        overhang = max(0, -lo, hi - span.length)
        if overhang > _END_OVERHANG_MM:
            return None, True
        cost = lateral + overhang
    return _Fit(host, axis, (max(0, lo), min(span.length, hi)), cost), False


def _attach(
    candidate: OpeningHypothesis, hosts: list[_Host], index: SpatialIndex, *, terminal: bool = False,
) -> OpeningAttachment:
    fits = []
    invalid_interval = False
    available = candidate.terminal_axes if terminal and candidate.kind == "door" else candidate.axes
    axes = [axis for axis in available if _valid_width(axis, candidate.kind)]
    if not axes:
        return OpeningAttachment(candidate.id, "unsupported", candidate.support, reason="UNSUPPORTED_APERTURE_WIDTH")
    for axis in sorted(axes, key=lambda axis: (axis.a, axis.b)):
        for i in index.nearby(axis.geometry(), 350):
            fit, out_of_range = _fit(axis, hosts[i])
            invalid_interval |= out_of_range
            if fit:
                fits.append(fit)
    if not fits:
        return OpeningAttachment(candidate.id, "unresolved", candidate.support,
                                 reason="INVALID_HOST_INTERVAL" if invalid_interval else "NO_ELIGIBLE_HOST")

    best = min(fit.cost for fit in fits)
    plausible = [fit for fit in fits if fit.cost <= best + _AMBIGUITY_COST_MM]
    competing = {fit.host.id: fit.host.support for fit in plausible}
    if len(plausible) != 1:
        multiple = len(competing) > 1
        return OpeningAttachment(
            candidate.id, "unresolved", merge_support(candidate.support, *competing.values()),
            reason="COMPETING_HOSTS" if multiple else "COMPETING_APERTURE_AXES",
            competing_host_ids=tuple(sorted(competing)) if multiple else (),
        )
    fit = plausible[0]
    support = merge_support(candidate.support, fit.host.support)
    if fit.host.gap:
        return OpeningAttachment(candidate.id, "gap_supported", support, selected_axis=fit.axis, gap_id=fit.host.id,
                                 reason="NOMINAL_GAP_HOST_PENDING" if fit.host.nominal else "CANONICAL_HOST_PENDING")
    return OpeningAttachment(candidate.id, "attached", support, selected_axis=fit.axis, wall_id=fit.host.id,
                             interval_mm=fit.interval, reason="NOMINAL_HOST_THICKNESS" if fit.host.nominal else None)


def _terminal_hosts(walls: WallEvidence, budget: Budget) -> list[_Host]:
    """Offer each wall terminal's unobstructed continuation up to the first transverse wall.

    These are candidates only. associate() uses one solely for a door or window hypothesis that
    has no other host and that fits the clear span from the terminal to that wall's face.
    """
    frame = walls.frame
    lines = [wall.axis.geometry() for wall in walls.walls]
    index = SpatialIndex(lines, budget)
    result = []
    for wall in walls.walls:
        if not wall.host_eligible:
            continue
        for label, tip in (("a", wall.axis.a), ("b", wall.axis.b)):
            sign = 1 if label == "b" else -1
            outward = wall.axis.direction[0] * sign, wall.axis.direction[1] * sign
            reach = Axis(tip, (tip[0] + outward[0] * _TERMINAL_REACH_MM, tip[1] + outward[1] * _TERMINAL_REACH_MM))
            hits = []
            blocked = False
            for i in index.nearby(reach.geometry(), SNAP):
                other = walls.walls[i]
                if other.id == wall.id:
                    continue
                sine = abs(cross(reach.direction, other.axis.direction))
                if sine <= _ANGLE_SINE:
                    # A collinear wall ahead makes a two-terminal gap, never a terminal one.
                    lo, hi = reach.interval(other.axis)
                    if abs(reach.across(other.axis.a)) <= SNAP and hi > SNAP and lo < _TERMINAL_REACH_MM:
                        blocked = True
                    continue
                stations = reach.intersection(other.axis)
                if stations is None:
                    continue
                along, station = stations
                if not -SNAP <= station <= other.axis.length + SNAP or not -SNAP <= along <= _TERMINAL_REACH_MM:
                    continue
                # A terminal already meeting a transverse wall is a junction, not an aperture.
                blocked |= along <= SNAP
                hits.append((along, other.id, i, station, sine))
            if blocked or not hits:
                continue
            hits.sort()
            along, _, i, station, sine = hits[0]
            face = walls.walls[i]
            # Anything else crossing before the transverse face would obstruct the aperture.
            if not face.host_eligible or sine < _TRANSVERSE_SINE or any(hit[0] < along + SNAP for hit in hits[1:]):
                continue
            clear = along - face.thickness.value_mm / 2 / sine
            if clear <= SNAP:
                continue
            # A hit within the snap tolerance of an end meets that end; elsewhere the face is split.
            station = 0.0 if station <= SNAP else face.axis.length if station >= face.axis.length - SNAP else station
            far = face.axis.at(station)
            if abs(wall.axis.across(far)) > SNAP:
                continue
            axis = metric_axis(tip, far)
            end = WallEnd(wall.id, label)
            near = axis.along(tip)
            span = (near, near + clear) if near < axis.length / 2 else (near - clear, near)
            support = merge_support(wall.support, face.support)
            gap = TerminalGap(terminal_gap_id(frame, end, face.id), axis, end, face.id, station, clear, support)
            result.append(_Host(gap.id, axis, wall.thickness.value_mm, support, True,
                                wall.thickness.basis == "nominal", span, gap))
    return sorted(result, key=lambda host: host.id)


def _promotions(
    evidence: NormalizedEvidence, openings: OpeningHypotheses, attachments: list[OpeningAttachment], budget: Budget,
) -> tuple[Promotion, ...]:
    rows = {row.id: row for row in evidence.records}
    by_id = {candidate.id: candidate for candidate in openings.candidates}
    proposals: dict[str, list[Promotion]] = defaultdict(list)
    uses = Counter(key for candidate in openings.candidates for key in candidate.support.record_ids)
    for attachment in attachments:
        candidate = by_id[attachment.hypothesis_id]
        if candidate.kind == "opening" or attachment.state not in ("attached", "gap_supported"):
            continue
        if attachment.reason in ("NOMINAL_HOST_THICKNESS", "NOMINAL_GAP_HOST_PENDING"):
            continue
        # Host/context refs corroborate an aperture but do not acquire its role.
        # Require a distinct aperture primitive among the independent witnesses.
        aperture_rows = [rows[key] for key in candidate.support.record_ids
                         if rows[key].semantic.role in (None, candidate.kind)]
        for row in aperture_rows:
            if row.disposition != "unresolved" or row.reason not in _PROMOTABLE_REASONS or uses[row.id] != 1:
                continue
            budget.spend(len(aperture_rows))
            if not any(_different_authorship(row, witness) for witness in aperture_rows):
                continue
            # The mock handoff may contain unresolved LINE primitives. Actual
            # detection only includes rows that contributed aperture geometry
            # or named wall context, filtered immediately above.
            proposals[row.id].append(Promotion(row.id, candidate.kind, attachment.support))
    return tuple(proposals[key][0] for key in sorted(proposals) if len(proposals[key]) == 1)


def _gap_review(
    walls: WallEvidence, openings: OpeningHypotheses, explained: set[str], budget: Budget,
) -> tuple[list[OpeningHypothesis], list[OpeningAttachment], list[GeometryIssue]]:
    candidates, attachments, issues = [], [], []
    axes = {}
    for candidate in openings.candidates:
        budget.spend(len(candidate.axes))
        for axis in candidate.axes:
            axes[rounded(axis.a), rounded(axis.b)] = axis
    frame = openings.frame
    for gap in sorted(walls.gaps, key=lambda gap: gap.id):
        budget.spend()
        if gap.id in explained:
            continue
        key = rounded(gap.axis.a), rounded(gap.axis.b)
        if axes.setdefault(key, gap.axis) != gap.axis:
            # The contract rejects unequal raw axes with the same rounded key.
            # Preserve the exact source gap as a directly resolvable issue.
            issues.append(GeometryIssue("unresolved", "GAP_AXIS_IDENTITY_COLLISION", gap.support, (gap.id,)))
            continue
        candidate_id = gap_hypothesis_id(frame, gap.id)
        candidates.append(OpeningHypothesis(candidate_id, "opening", (gap.axis,), gap.support, gap.id))
        reason = "AMBIGUOUS_REGION" if frame.region.status == "unresolved" else "UNEXPLAINED_GAP"
        attachments.append(OpeningAttachment(candidate_id, "unresolved", gap.support, reason=reason))
    return candidates, attachments, issues


def associate(
    evidence: NormalizedEvidence, walls: WallEvidence, openings: OpeningHypotheses, budget: Budget,
) -> OpeningAssociations:
    validate_association_inputs(evidence, walls, openings, budget)
    frame = openings.frame
    issues = _frame_issues(evidence)
    attachments: list[OpeningAttachment] = []
    promotions: tuple[Promotion, ...] = ()
    terminals: dict[str, TerminalGap] = {}
    terminal_gaps: tuple[TerminalGap, ...] = ()
    if frame.transform is not None and frame.region.status == "unresolved":
        attachments.extend(OpeningAttachment(candidate.id, "unresolved", candidate.support,
                                             reason="AMBIGUOUS_REGION") for candidate in openings.candidates)
    elif frame.transform is not None:
        hosts = _hosts(walls, budget)
        index = SpatialIndex([host.axis.geometry() for host in hosts], budget)
        attachments.extend(_attach(candidate, hosts, index) for candidate in openings.candidates)
        # Only a door or window that has no host at all may resolve a terminal continuation.
        pending = {row.hypothesis_id for row in attachments
                   if row.state == "unresolved" and row.reason in ("NO_ELIGIBLE_HOST", "INVALID_HOST_INTERVAL")}
        if pending:
            terminal_hosts = _terminal_hosts(walls, budget)
            terminals = {host.id: host.terminal for host in terminal_hosts}
            terminal_index = SpatialIndex([host.axis.geometry() for host in terminal_hosts], budget)
            by_id = {candidate.id: candidate for candidate in openings.candidates}
            for i, row in enumerate(attachments):
                if terminal_hosts and row.hypothesis_id in pending and by_id[row.hypothesis_id].kind != "opening":
                    fallback = _attach(by_id[row.hypothesis_id], terminal_hosts, terminal_index, terminal=True)
                    if fallback.state == "gap_supported":
                        attachments[i] = fallback
        gap_uses = Counter(row.gap_id for row in attachments if row.gap_id is not None)
        # A terminal pair supports at most one physical aperture. Keep all
        # candidates reviewable when distinct hypotheses claim that pair.
        attachments = [
            OpeningAttachment(row.hypothesis_id, "unresolved", row.support, reason="COMPETING_GAP_APERTURES")
            if gap_uses[row.gap_id] > 1 else row for row in attachments
        ]
        promotions = _promotions(evidence, openings, attachments, budget)
        used = {row.gap_id for row in attachments if row.state == "gap_supported"}
        terminal_gaps = tuple(terminals[key] for key in sorted(used) if key in terminals)

    explained = {row.gap_id for row in attachments if row.gap_id is not None}
    gap_hypotheses, gap_attachments, gap_issues = _gap_review(walls, openings, explained, budget)
    attachments.extend(gap_attachments)
    issues.extend(gap_issues)
    issues.extend(GeometryIssue("unsupported" if row.state == "unsupported" else "unresolved",
                               row.reason, row.support, (row.hypothesis_id,))
                  for row in attachments if row.reason is not None)
    result = OpeningAssociations(
        frame,
        "review_required" if issues or walls.decision == "review_required" or openings.decision == "review_required" else "ok",
        tuple(sorted(attachments, key=lambda row: row.hypothesis_id)),
        _ordered_issues(issues), promotions,
        tuple(sorted(gap_hypotheses, key=lambda candidate: candidate.id)),
        terminal_gaps,
    )
    validate_opening_associations(evidence, walls, openings, result, budget)
    return result
