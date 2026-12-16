"""Conservative reconstruction of single orthogonal plans with D/W/V opening tags.

Work in the normalized metric frame. A tag can resolve a drawn gap, never
supply a wall by itself. The strict mode rejects any ambiguity. Assisted mode
keeps independent matches and reports the rest at their original anchors.
"""
from dataclasses import dataclass, field
from itertools import combinations, pairwise
import re

from .model import Axis, geometry_id
from .topology_v3 import Host, HostedOpening
from .wall_opening_contract import OpeningAttachment, support_for

TOL = 6  # mm, drafting noise between coincident strokes
MAX_WIDTH = 400
MIN_WIDTH = 75


@dataclass
class Rail:
    dim: int  # axis along the line
    pos: float
    lo: float
    hi: float
    rows: list

    def spans(self, lo, hi):
        return self.lo <= lo + TOL and self.hi >= hi - TOL


@dataclass
class Strip(Rail):
    width: float
    cuts: list = field(default_factory=list)
    inferred: list[tuple[float, float]] = field(default_factory=list)

    def point(self, station):
        return (station, self.pos) if self.dim == 0 else (self.pos, station)


def _lines(records):
    strokes, tags = [], []
    for row in records:
        raw = row.source
        if raw["space"]["kind"] != "model" or raw["ref"]["insertPath"]:
            continue
        if raw["kind"] == "text" and row.anchor_mm is not None:
            match = re.fullmatch(r"(D|W|V)[ -]?\d{0,2}", raw["text"].strip().upper())
            if match:
                tags.append(("door" if match[1] == "D" else "window", row))
        if raw["entityType"] != "LINE" or not row.paths_mm or row.disposition == "excluded":
            continue
        a, b = row.paths_mm[0].points_mm
        dim = int(abs(b[1] - a[1]) > abs(b[0] - a[0]))
        lo, hi = sorted((a[dim], b[dim]))
        if hi - lo >= MIN_WIDTH and abs(a[1-dim] - b[1-dim]) <= TOL:
            strokes.append(Rail(dim, (a[1-dim] + b[1-dim]) / 2, lo, hi, [row]))
    return strokes, tags


def _merge(strokes):
    # Cluster parallel coordinates before joining overlapping intervals.
    result = []
    for dim in (0, 1):
        groups = []
        for line in sorted((s for s in strokes if s.dim == dim), key=lambda s: s.pos):
            if not groups or line.pos - groups[-1][0].pos > TOL:
                groups.append([])
            groups[-1].append(line)
        for group in groups:
            pos = round(sum(s.pos for s in group) / len(group), 4)
            current = None
            for line in sorted(group, key=lambda s: s.lo):
                if current and current.hi + TOL >= line.lo:
                    current.hi = max(current.hi, line.hi)
                    current.rows.extend(line.rows)
                else:
                    current = Rail(dim, pos, line.lo, line.hi, line.rows.copy())
                    result.append(current)
    return result


def _pairs(rails):
    for a, b in combinations(rails, 2):
        width = b.pos - a.pos
        if a.dim != b.dim or not MIN_WIDTH <= width <= MAX_WIDTH:
            continue
        lo, hi = max(a.lo, b.lo), min(a.hi, b.hi)
        if hi - lo < max(160, 1.5 * width):
            continue
        yield Strip(a.dim, round((a.pos + b.pos) / 2, 4), lo, hi,
                    a.rows + b.rows, width)


def _windows(rails, tags, jambs=None):
    # Jamb strokes bound the entire wall width and enclose glazing lines.
    windows, glazing = [], set()
    for kind, tag in tags:
        if kind != "window":
            continue
        choices = []
        for a, b in combinations(jambs or rails, 2):
            if a.dim != b.dim or not 300 <= b.pos - a.pos <= 3200:
                continue
            if not MIN_WIDTH <= a.hi - a.lo <= MAX_WIDTH:
                continue
            if max(abs(a.lo - b.lo), abs(a.hi - b.hi)) > TOL:
                continue
            center = (a.lo + a.hi) / 2
            normal, along = tag.anchor_mm[a.dim], tag.anchor_mm[1-a.dim]
            if abs(normal - center) > 600 or not a.pos <= along <= b.pos:
                continue
            bars = [c for c in rails if c.dim != a.dim and a.lo + TOL < c.pos < a.hi - TOL
                    and abs(c.lo - a.pos) <= TOL and abs(c.hi - b.pos) <= TOL]
            if bars:
                choices.append((a, b, bars))
        if len(choices) != 1:
            return None, set()
        a, b, bars = choices[0]
        glazing.update(id(c) for c in bars)
        windows.append((tag, a, b, bars))
    return windows, glazing


def _strips(rails, glazing):
    # Suppress stair treads and repeated hatch strokes. Neither is a series
    # of walls. Keep only bands supported by two independent outer faces.
    faces = [a for a in rails if id(a) not in glazing]
    result = []
    for s in _pairs(faces):
        mid = (s.lo + s.hi) / 2
        repeated = [a.pos for a in faces if a.dim == s.dim and a.lo <= mid <= a.hi
                    and abs(a.pos - s.pos) <= 2 * s.width + TOL]
        if len(repeated) >= 4 or len(repeated) >= 3 and any(
            abs(abs(x - s.pos) - 1.5 * s.width) <= TOL for x in repeated
        ):
            continue
        if any(abs(x - s.pos) < s.width / 2 - TOL for x in repeated):
            continue
        if s.hi - s.lo < max(440, 2.5 * s.width) and not any(
            c.dim != s.dim and min(abs(c.pos - s.lo), abs(c.pos - s.hi)) <= TOL
            and abs(c.lo - s.pos + s.width / 2) <= TOL
            and abs(c.hi - s.pos - s.width / 2) <= TOL for c in faces
        ):
            continue
        result.append(s)
    # Continue across a perpendicular wall only for its measured width.
    strips = []
    for s in sorted(result, key=lambda v: (v.dim, v.pos, v.lo)):
        last = strips[-1] if strips else None
        if last and s.dim == last.dim and abs(s.pos - last.pos) <= TOL and abs(s.width - last.width) <= TOL:
            if s.lo - last.hi <= TOL or any(
                c.dim != s.dim and abs(c.pos - c.width/2 - last.hi) <= TOL
                and abs(c.pos + c.width/2 - s.lo) <= TOL
                and c.lo - s.width <= s.pos <= c.hi + s.width for c in result
            ):
                last.hi = max(last.hi, s.hi)
                last.rows.extend(s.rows)
                continue
        strips.append(s)
    return strips


def _clean_junctions(strips, rails):
    # A disconnected table has parallel bands sharing a face but no
    # perpendicular return. Never discard a band with an opening.
    def isolated(s):
        return not s.cuts and not any(
            r.dim != s.dim and s.lo-r.width <= r.pos <= s.hi+r.width
            and r.lo-s.width <= s.pos <= r.hi+s.width for r in strips
        )

    tables = {id(s) for s in strips if isolated(s) and any(
        r.dim == s.dim and abs(r.lo-s.lo) <= TOL and abs(r.hi-s.hi) <= TOL
        and abs(abs(r.pos-s.pos) - (r.width+s.width)/2) <= TOL and isolated(r)
        for r in strips if r is not s
    )}
    # A sheet edge can suppress one of the repeated bands. Two
    # isolated cells on the same row with matching end strokes still
    # identify a schedule when a third parallel rule spans each cell.
    def ruled(s):
        return isolated(s) and sum(
            r.dim == s.dim and abs(r.pos-s.pos) <= 2*s.width
            and r.spans(s.lo, s.hi) for r in rails
        ) >= 3

    cells = [s for s in strips if ruled(s)]
    tables.update(id(s) for s in cells if any(
        r.dim == s.dim and abs(r.pos-s.pos) <= TOL and abs(r.width-s.width) <= TOL
        and (r.lo > s.hi or r.hi < s.lo) for r in cells
    ))
    strips[:] = [s for s in strips if id(s) not in tables]

    # Where a return masks one face, continue only to a drawn end cap
    # on the other face. This can expose the jamb of a tagged doorway.
    for s in strips:
        for sign, end in ((-1, s.lo), (1, s.hi)):
            caps = [r for r in rails if r.dim != s.dim and TOL < sign*(r.pos-end) <= 2*s.width + TOL
                    and abs(r.lo-s.pos+s.width/2) <= TOL and abs(r.hi-s.pos-s.width/2) <= TOL]
            if len(caps) != 1:
                continue
            cap = caps[0]
            faces = [r for r in rails if r.dim == s.dim and abs(abs(r.pos-s.pos)-s.width/2) <= TOL
                     and r.spans(*sorted((end, cap.pos)))]
            if len(faces) == 1 and any(r.dim != s.dim and abs(r.pos-end) <= r.width/2+TOL
                                       and min(abs(r.lo-s.pos), abs(r.hi-s.pos)) <= s.width/2+TOL
                                       for r in strips):
                _extend(s, sign, cap.pos, [*cap.rows, *faces[0].rows])

    # A change in exterior wall thickness at a T can leave a gap in
    # the inside face. Require the unbroken outside face and both jambs.
    for cross in strips:
        for left, right in combinations(strips, 2):
            if left.dim != right.dim or cross.dim == left.dim:
                continue
            if right.lo < left.lo:
                left, right = right, left
            if (abs(left.hi-cross.pos+cross.width/2) > TOL
                    or abs(right.lo-cross.pos-cross.width/2) > TOL):
                continue
            for sign in (-1, 1):
                face = left.pos + sign*left.width/2
                end = cross.hi if sign > 0 else cross.lo
                if (abs(face-right.pos-sign*right.width/2) > TOL
                        or abs(end-face+sign*max(left.width, right.width)) > cross.width/2 + TOL
                        or not any(r.dim == cross.dim and abs(abs(r.pos-cross.pos)-cross.width/2) <= TOL
                                   and r.spans(*sorted((end, face-sign*max(left.width, right.width))))
                                   for r in rails)
                        or not any(r.dim == left.dim and abs(r.pos-face) <= TOL
                                   and r.spans(left.lo, right.hi) for r in rails)):
                    continue
                # Align on the thicker wall and mark the adjustment for review.
                axis = left.pos if left.width >= right.width else right.pos
                for s in (left, right):
                    if abs(s.pos-axis) > TOL:
                        s.inferred.append((s.lo, s.hi))
                    s.pos = axis
                left.hi = right.lo = cross.pos
                _extend(cross, sign, axis, [*left.rows, *right.rows])


def _doors(strips, rails, tags):
    # A terminal opening needs a continuous threshold line on one face,
    # a break on the other and a return wall at the opposite jamb.
    for kind, tag in tags:
        if kind != "door":
            continue
        choices = []
        for s in strips:
            station, normal = tag.anchor_mm[s.dim], tag.anchor_mm[1-s.dim]
            if abs(normal - s.pos) > 300:
                continue
            for sign, end in ((-1, s.lo), (1, s.hi)):
                if not 0 <= sign * (station - end) <= 2000:
                    continue
                for other in strips:
                    if s.dim == other.dim or not other.lo - s.width <= s.pos <= other.hi + s.width:
                        continue
                    jamb = other.pos - sign * other.width / 2
                    if not 550 <= sign * (jamb - end) <= 2000:
                        continue
                    # At a T the paired span stops one return width short of the clear jamb.
                    near = end
                    for cross in strips:
                        if (cross.dim != s.dim and abs(cross.pos - sign * cross.width/2 - end) <= TOL
                                and cross.lo - s.width <= s.pos <= cross.hi + s.width):
                            near = cross.pos + sign * cross.width/2
                    if sign * (jamb - near) < 550:
                        continue
                    lo, hi = sorted((jamb, near))
                    if not lo - TOL <= station <= hi + TOL:
                        continue
                    faces = [r for r in rails if r.dim == s.dim and
                             abs(abs(r.pos - s.pos) - s.width / 2) <= TOL and r.spans(lo, hi)]
                    if len(faces) == 1:
                        choices.append((s, sign, other, lo, hi, faces[0]))
        if len(choices) != 1:
            return False
        s, sign, other, lo, hi, face = choices[0]
        if sign < 0:
            s.lo = other.pos
        else:
            s.hi = other.pos
        s.cuts.append((lo, hi, kind, [tag, *face.rows, *other.rows]))
    return True


def _face_chain(rails, dim, face, lo, hi, records):
    """Cover the whole span with authored strokes. Only a drawn U-shaped
    return may interrupt a stroke (e.g. a stringer at a stair landing).
    """
    runs = sorted((r for r in rails if r.dim == dim and abs(r.pos - face) <= TOL
                   and r.hi > lo and r.lo < hi), key=lambda r: r.lo)
    rows = []
    end = lo
    for rail in runs:
        if rail.lo > end + TOL:
            if not rows or rail.lo - end > MIN_WIDTH:
                return []
            cap = _return_across(records, dim, face, end, rail.lo)
            if cap is None:
                return []
            rows.append(cap)
        rows.extend(rail.rows)
        end = max(end, rail.hi)
    return rows if end >= hi - TOL else []


def _return_across(records, dim, face, start, stop):
    for row in records:
        for path in row.paths_mm:
            points = path.points_mm
            for a, b, c, d in zip(points, points[1:], points[2:], points[3:]):
                lo, hi = sorted((b[dim], c[dim]))
                if (lo <= start + TOL and hi >= stop - TOL and hi-lo <= MAX_WIDTH
                        and abs(b[1-dim] - face) <= MIN_WIDTH and abs(c[1-dim] - face) <= MIN_WIDTH
                        and abs(a[dim] - b[dim]) <= TOL and abs(c[dim] - d[dim]) <= TOL
                        and (a[1-dim]-face)*(b[1-dim]-face) <= 0
                        and (c[1-dim]-face)*(d[1-dim]-face) <= 0):
                    return row
    return None


def _extend(strip, sign, stop, rows):
    start = strip.lo if sign < 0 else strip.hi
    strip.inferred.append(tuple(sorted((start, stop))))
    strip.rows.extend(rows)
    if sign < 0:
        strip.lo = stop
    else:
        strip.hi = stop


def _continue_returns(strips, rails, caps):
    # A common face can continue past a T or doorway. Require a perpendicular
    # wall ending at BOTH ends, with the same face coordinate at each.
    proposals = []
    for s in strips:
        for sign, start in ((-1, s.lo), (1, s.hi)):
            choices = []
            for face in (s.pos - s.width / 2, s.pos + s.width / 2):
                returns = [o for o in strips if o.dim != s.dim
                           and min(abs(o.lo - face), abs(o.hi - face)) <= TOL]
                if not any(abs(o.pos - start) <= o.width / 2 + TOL for o in returns):
                    continue
                targets = [o for o in returns if sign * (o.pos - start) >= 600]
                if not targets:
                    continue
                target = min(targets, key=lambda o: abs(o.pos - start))
                lo, hi = sorted((start, target.pos))
                if any(o.dim == s.dim and abs(o.pos - s.pos) < MAX_WIDTH and o is not s
                       and min(hi, o.hi) - max(lo, o.lo) > TOL for o in strips):
                    continue
                rows = _face_chain(rails, s.dim, face, lo, hi, caps)
                if rows:
                    choices.append((target.pos, rows))
            if len(choices) == 1:
                proposals.append((s, sign, *choices[0]))
    for s, sign, stop, rows in proposals:
        _extend(s, sign, stop, rows)


def _perimeter(strips, rails):
    """Only use an outer rectangle if every side already has a measured
    wall and a continuous face goes all the way between the outer corners.
    """
    edges = []
    for dim in (0, 1):
        parallel = [s for s in strips if s.dim == dim]
        if len(parallel) < 2:
            return []
        for sign in (-1, 1):
            s = max(parallel, key=lambda item: sign * item.pos + item.width / 2)
            face = s.pos + sign * s.width / 2
            if sum(abs(other.pos + sign * other.width / 2 - face) <= TOL for other in parallel) != 1:
                return []
            if any(other is not s and abs(other.pos-s.pos) <= TOL for other in parallel):
                return []
            edges.append((s, face))
    proposals = []
    for s, face in edges:
        (left, low), (right, high) = [pair for pair in edges if pair[0].dim != s.dim]
        if (s.hi - s.lo < (high-low) / 4 or s.lo < low - TOL or s.hi > high + TOL):
            return []
        lines = [r for r in rails if r.dim == s.dim and abs(r.pos-face) <= TOL
                 and abs(r.lo-low) <= TOL and abs(r.hi-high) <= TOL]
        if len(lines) != 1:
            return []
        for sign, start, other in ((-1, s.lo, left), (1, s.hi, right)):
            if sign * (other.pos-start) > other.width / 2 + TOL:
                proposals.append((s, sign, other.pos, lines[0].rows))
    for s, sign, stop, rows in proposals:
        _extend(s, sign, stop, rows)
    return edges


def _gate(edges, strips, rails, tag):
    # A gate label alone cannot establish a clear width. A second, inset
    # line must meet two return faces on the restored perimeter.
    matches = []
    for s, face in edges:
        normal = tag.anchor_mm[1-s.dim]
        along = tag.anchor_mm[s.dim]
        if abs(normal - s.pos) > 450:
            continue
        for line in rails:
            if (line.dim != s.dim or not line.lo < along < line.hi
                    or not 700 <= line.hi - line.lo <= 5000
                    or not TOL < abs(line.pos-face) < MIN_WIDTH
                    or abs(line.pos-s.pos) > s.width/2
                    or not any(a-TOL <= line.lo and line.hi <= b+MAX_WIDTH/2 for a, b in s.inferred)):
                continue
            if all(any(o.dim != s.dim and abs(o.pos + sign * o.width/2 - x) <= TOL
                       and o.lo - s.width <= s.pos <= o.hi + s.width for o in strips)
                   for sign, x in ((1, line.lo), (-1, line.hi))):
                matches.append((s, line))
    if len(matches) == 1:
        s, line = matches[0]
        s.cuts.append((line.lo, line.hi, "opening", [tag, *line.rows]))
        return True
    return False


def _graph(strips, *, preserve_stagger=False):
    # Snap to the return axis only within the thickness of its drawn faces.
    joints = [[] for _ in strips]
    for i, s in enumerate(strips):
        for other in strips:
            if s.dim == other.dim:
                continue
            if (s.lo - other.width/2 - TOL <= other.pos <= s.hi + other.width/2 + TOL
                    and other.lo - s.width/2 - TOL <= s.pos <= other.hi + s.width/2 + TOL):
                joints[i].append(other.pos)
                if preserve_stagger:
                    s.lo, s.hi = min(s.lo, other.pos), max(s.hi, other.pos)
                    continue
                if abs(s.lo - other.pos) <= other.width/2 + TOL:
                    s.lo = other.pos
                if abs(s.hi - other.pos) <= other.width/2 + TOL:
                    s.hi = other.pos

    hosts, attachments = [], []
    for s, split in zip(strips, joints, strict=True):
        if s.hi <= s.lo or any(not s.lo <= p <= s.hi for p in split):
            return None
        support = support_for(*s.rows)
        for a, b in pairwise(sorted({s.lo, s.hi, *split})):
            if b - a < MIN_WIDTH:
                return None
            axis = Axis(s.point(a), s.point(b))
            inferred = any(min(b, hi) - max(a, lo) > TOL for lo, hi in s.inferred)
            basis = "nominal" if inferred else "paired_faces"
            key = geometry_id("continued_" if inferred else "paired_", axis.a, axis.b)
            openings = []
            for lo, hi, kind, rows in sorted(s.cuts, key=lambda item: item[0]):
                if a <= lo and hi <= b:
                    if openings and lo - a < openings[-1].interval[1]:
                        return None
                    oid = geometry_id("opening_", key, kind, lo, hi)
                    refs = support_for(*rows, *s.rows)
                    openings.append(HostedOpening(oid, kind, (lo-a, hi-a), refs))
                    attachments.append(OpeningAttachment(
                        oid, "attached", refs, Axis(s.point(lo), s.point(hi)),
                        wall_id=key, interval_mm=(lo-a, hi-a),
                    ))
            hosts.append(Host(axis, s.width, support, tuple(openings), ((key, basis),)))
    return hosts, tuple(attachments)


def _glazed_spans(rails, glazing, budget):
    windows = []
    # Two full glazing bars between equal jambs can be unlabelled.
    # Ignore the bars for face pairing and require a matching wall below.
    short = [r for r in rails if MIN_WIDTH <= r.hi-r.lo <= MAX_WIDTH]
    if len(short)**2 * len(rails) < budget.remaining // 2:
        budget.spend(len(short)**2 * len(rails))
    else:
        short = []
    for a, b in combinations(short, 2):
        if (a.dim != b.dim or not 300 <= b.pos - a.pos <= 3200
                or not MIN_WIDTH <= a.hi-a.lo <= MAX_WIDTH
                or max(abs(a.lo-b.lo), abs(a.hi-b.hi)) > TOL):
            continue
        bars = [c for c in rails if c.dim != a.dim and a.lo + TOL < c.pos < a.hi - TOL
                and abs(c.lo-a.pos) <= TOL and abs(c.hi-b.pos) <= TOL]
        if len(bars) == 2 and all(id(c) not in glazing for c in bars):
            windows.append((None, a, b, bars))
            glazing.update(id(c) for c in bars)
    return windows


def tagged_graph(evidence, budget, unmatched=None):
    if len(evidence.records) > 5000:
        return None
    strokes, tags = _lines(evidence.records)
    if not 2 <= len(tags) <= 32 or len(strokes) > 320 or len({k for k, _ in tags}) != 2:
        return None
    rails = _merge(strokes)
    cost = len(rails)**2 * (len(tags) + len(rails))
    if cost > budget.remaining // 2:
        return None
    budget.spend(cost)
    windows, glazing = [], set()
    # A jamb can coincide with a longer countertop or partition. Retain
    # individual authored spans for a second, still bar-supported match.
    jambs = sorted((r for r in strokes if MIN_WIDTH <= r.hi-r.lo <= MAX_WIDTH), key=lambda r: (r.dim, r.pos))
    for kind, tag in tags:
        if kind != "window":
            continue
        result, bars = _windows(rails, [(kind, tag)])
        if not result and len(jambs)**2 * len(rails) < budget.remaining // 2:
            budget.spend(len(jambs)**2 * len(rails))
            result, bars = _windows(rails, [(kind, tag)], jambs)
        if not result:
            if unmatched is None:
                return None
            unmatched.append(tag)
            continue
        windows.extend(result)
        glazing.update(bars)
    windows.extend(_glazed_spans(rails, glazing, budget))
    strips = _strips(rails, glazing)
    if len(strips) > 60 or len(strips)**2 * len(tags) > budget.remaining // 2:
        return None
    budget.spend(len(strips)**2 * len(tags))
    if len(strips)**3 > budget.remaining // 2:
        return None
    budget.spend(len(strips)**3)
    _clean_junctions(strips, rails)
    for kind, tag in tags:
        if kind == "door" and not _doors(strips, rails, [(kind, tag)]):
            if unmatched is None:
                return None
            unmatched.append(tag)
    unlabelled = 0
    for tag, a, b, bars in windows:
        hosts = [s for s in strips if s.dim != a.dim and s.spans(a.pos, b.pos)
                 and abs(s.pos - (a.lo + a.hi)/2) <= TOL and abs(s.width - (a.hi - a.lo)) <= TOL]
        if len(hosts) != 1 or any(lo < b.pos and hi > a.pos for lo, hi, *_ in hosts[0].cuts):
            if tag is None:
                continue
            if unmatched is None:
                return None
            unmatched.append(tag)
            continue
        unlabelled += int(tag is None)
        hosts[0].cuts.append((a.pos, b.pos, "window",
                              [*([tag] if tag else []), *a.rows, *b.rows, *(r for bar in bars for r in bar.rows)]))
    model = [r for r in evidence.records if r.source["space"]["kind"] == "model"
             and not r.source["ref"]["insertPath"]]
    caps = [r for r in model if r.source["entityType"] in ("LWPOLYLINE", "POLYLINE")
            and r.disposition != "excluded" and sum(len(p.points_mm) for p in r.paths_mm) <= 32]
    gates = [r for r in model if r.source["kind"] == "text" and r.anchor_mm is not None
             and "".join(r.source["text"].split()).upper() == "GATE"]
    if len(caps) <= 64:
        _continue_returns(strips, rails, caps)
    edges = _perimeter(strips, rails)
    gate = len(gates) == 1 and _gate(edges, strips, rails, gates[0])
    graph = _graph(strips)
    matched = len(tags) - len(unmatched or ())
    if graph and matched and len(graph[1]) == matched + int(gate) + unlabelled:
        return graph
    return None
