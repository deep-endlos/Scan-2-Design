"""Recover rectangular rooms from paired wall faces in one selected model region."""
from collections import defaultdict
from dataclasses import replace
from itertools import combinations, product
import re

from shapely import Point, Polygon, box

from .tagged_plan import TOL, Strip, _graph, _lines, _merge, _pairs, _strips
from .wall_opening_contract import GeometryIssue, support_for


_LENGTH = r"""(\d{1,2})'\s*-?\s*(\d{1,2})(?:"|'')"""
_SIZE = re.compile(r"(?<!\d)" + _LENGTH + r"\s*[Xx\u00d7]\s*" + _LENGTH)


def dimensions(text):
    match = _SIZE.search(text)
    if not match:
        return None
    a, b, c, d = map(int, match.groups())
    if max(b, d) >= 12 or min(a, c) == 0:
        return None
    return sorted(((a*12 + b)*25.4, (c*12 + d)*25.4))


def matches(shape, expected):
    x, y, u, v = shape.bounds
    return bool(expected and shape.area >= 0.95 * (u-x) * (v-y)
                and all(abs(a-b) <= 75 for a, b in zip(expected, sorted((u-x, v-y)))))


def size_labels(evidence):
    transform = evidence.transform
    region = evidence.region.bounds_wcs
    if not transform or not region:
        return []
    lo, hi = transform.to_mm(region["min"]), transform.to_mm(region["max"])
    return [(row, size) for row in evidence.records if row.source["kind"] == "text"
            and row.source["space"]["kind"] == "model" and row.anchor_mm
            and all(a <= p <= b for a, p, b in zip(lo, row.anchor_mm, hi))
            and (size := dimensions(row.source["text"]))]


def score(run, labels, budget):
    rooms = run.document["levels"][0]["rooms"] if run.document else []
    budget.spend(len(labels) * len(rooms))
    shapes = [Polygon([(p["x"], p["y"]) for p in room["polygon"]],
                      [[(p["x"], p["y"]) for p in hole] for hole in room.get("holes", [])])
              for room in rooms]
    used, missing = set(), []
    transform = run.evidence.transform
    for row, size in labels:
        anchor = Point(*(v * transform.mm_per_drawing_unit for v in transform.to_wcs(row.anchor_mm).values()))
        possible = [i for i, shape in enumerate(shapes) if i not in used
                    and matches(shape, size) and shape.distance(anchor) <= 75]
        if len(possible) == 1:
            used.add(possible[0])
        else:
            missing.append(GeometryIssue("unresolved", "REVIEW_ROOM_SIZE", support_for(row),
                                         point_mm=row.anchor_mm))
    return len(used), missing


def _side(parts, lo, hi, a, b):
    # Bound every unpaired interval. Preserve gaps as review evidence, never
    # classify a door or window from its width alone.
    runs = [p for p in parts if p.hi > lo and p.lo < hi]
    if not runs:
        return None
    end, gaps, rows = lo, [], []
    for part in runs:
        if part.lo > end + TOL:
            gaps.append((end, part.lo))
        end = max(end, part.hi)
        rows.extend(part.rows)
    if end < hi - TOL:
        gaps.append((end, hi))
    if any(y-x > 1350 for x, y in gaps) or sum(y-x for x, y in gaps) > 0.6*(hi-lo):
        return None
    p = runs[0]
    return Strip(p.dim, p.pos, a, b, rows, p.width, inferred=gaps)


def _options(groups, dim, anchor, size):
    # Pair opposite walls only at measured positions. Dimensions never supply
    # coordinates or justify creating a missing side.
    for left, right in combinations(groups[dim], 2):
        a, b = left[0], right[0]
        lo, hi = a.pos + a.width/2, b.pos - b.width/2
        if lo-75 <= anchor[1-dim] <= hi+75 and min(abs(hi-lo-s) for s in size) <= 75:
            yield left, right, lo, hi


def room_graph(evidence, labels, budget):
    strokes, tags = _lines(evidence.records)
    rails = _merge(strokes)
    if not rails or len(rails) > 600:
        return None
    budget.spend(len(rails)**2)
    # Bound the inner face scans before running the shared stair filter.
    pairs = sum(1 for _ in _pairs(rails))
    budget.spend(4 * len(rails) * pairs + pairs**2)
    groups = [defaultdict(list), defaultdict(list)]
    for strip in _strips(rails, set()):
        groups[strip.dim][strip.pos, strip.width].append(strip)
    axes = [list(g.values()) for g in groups]
    budget.spend(len(labels) * sum(len(g)**2 for g in axes))
    accepted, footprints = [], []
    for row, size in labels:
        choices = []
        xs, ys = [list(_options(axes, d, row.anchor_mm, size)) for d in (1, 0)]
        budget.spend(len(xs)*len(ys)*(pairs+1))
        for (left, right, x, u), (bottom, top, y, v) in product(xs, ys):
            shape = box(x, y, u, v)
            if not matches(shape, size) or any(shape.intersection(p).area > 1 for p in footprints):
                continue
            sides = [_side(parts, y, v, bottom[0].pos, top[0].pos) for parts in (left, right)]
            sides += [_side(parts, x, u, left[0].pos, right[0].pos) for parts in (bottom, top)]
            if all(sides):
                choices.append((shape, sides))
        if len(choices) == 1:
            shape, sides = choices[0]
            footprints.append(shape)
            accepted.append(sides)
    if not accepted:
        return None
    graph = _assemble(accepted, evidence, tags, rails, budget)
    if graph or len(accepted) == 1:
        return graph
    # A short seam or a conflicting return should only quarantine the room
    # introducing it. Rebuild from untouched segments because snapping mutates.
    retained = []
    for sides in accepted:
        candidate = _assemble([*retained, sides], evidence, tags, rails, budget)
        if candidate:
            retained.append(sides)
            graph = candidate
    return graph


def _assemble(rooms, evidence, tags, rails, budget):
    accepted = [replace(s, rows=s.rows.copy(), cuts=[], inferred=s.inferred.copy())
                for sides in rooms for s in sides]
    # Shared walls are one physical span. Split only at actual junctions.
    joined = []
    for s in sorted(accepted, key=lambda p: (p.dim, p.pos, p.width, p.lo)):
        last = joined[-1] if joined else None
        if last and (s.dim, s.pos, s.width) == (last.dim, last.pos, last.width) and s.lo <= last.hi:
            last.hi = max(last.hi, s.hi)
            last.rows.extend(s.rows)
            last.inferred.extend(s.inferred)
        else:
            joined.append(s)
    budget.spend(len(joined)**2)
    if any(len(s.rows) > 450 for s in joined):
        return None
    _supported_cuts(joined, evidence, tags, rails, budget)
    return _graph(joined)


def _supported_cuts(strips, evidence, tags, rails, budget):
    """Require a measured break plus a symbol, never a gap width alone."""
    budget.spend(len(evidence.records))
    arcs = []
    for row in evidence.records:
        center = row.source.get("arcCenterWcs")
        if (center and row.paths_mm and row.disposition != "excluded"
                and row.source["space"]["kind"] == "model"):
            pts = row.paths_mm[0].points_mm
            arcs.append((evidence.transform.to_mm(center), pts[0], pts[-1], row))
    for s in strips:
        d, n = s.dim, 1-s.dim
        for lo, hi in sorted(set(s.inferred)):
            if hi-lo < 450 or any(a < hi and b > lo for a, b, *_ in s.cuts):
                continue
            budget.spend(len(arcs) + len(tags) + 2*len(rails))
            candidates = defaultdict(list)
            for kind, row in tags:
                anchor = row.anchor_mm
                if lo <= anchor[d] <= hi and abs(anchor[n]-s.pos) <= s.width/2 + 75:
                    candidates[kind].append(row)
            bars = [r for r in rails if r.dim == d and abs(r.pos-s.pos) < s.width/2-TOL
                    and abs(r.lo-lo) <= TOL and abs(r.hi-hi) <= TOL]
            if 2 <= len(bars) <= 4:
                candidates["window"].extend(row for bar in bars for row in bar.rows)
            if hi-lo >= 550:
                for center, first, last, row in arcs:
                    if abs(center[n]-s.pos) > s.width/2 + 25:
                        continue
                    for base, leaf in ((first, last), (last, first)):
                        a, b = sorted((center[d], base[d]))
                        if (abs(a-lo) <= 35 and abs(b-hi) <= 35 and abs(base[n]-center[n]) <= 25
                                and abs(leaf[d]-center[d]) <= 25
                                and abs(abs(leaf[n]-center[n])-(hi-lo)) <= 35):
                            candidates["door"].append(row)
                            break
            if len(candidates) == 1:
                kind, rows = next(iter(candidates.items()))
                if kind == "door" and hi-lo < 550:
                    continue
                s.cuts.append((lo, hi, kind, rows))


def retain_openings(hosts, previous, budget):
    """Only transfer an opening onto the same measured axis, never a nearby wall."""
    for old in previous:
        for opening in old.openings:
            budget.spend(len(hosts))
            a, b = (old.axis.at(t) for t in opening.interval)
            choices = []
            for i, host in enumerate(hosts):
                if abs(old.width - host.width) > TOL:
                    continue
                lo, hi = sorted((host.axis.along(a), host.axis.along(b)))
                if (lo >= 0 and hi <= host.axis.length
                        and max(abs(host.axis.across(p)) for p in (a, b)) < 1e-5):
                    choices.append((i, lo, hi))
            if len(choices) != 1:
                return False
            i, lo, hi = choices[0]
            host = hosts[i]
            if any(x.interval[0] < hi and x.interval[1] > lo for x in host.openings):
                return False
            hosts[i] = replace(host, openings=(*host.openings, replace(opening, interval=(lo, hi))),
                               thickness_sources=tuple(dict.fromkeys((*host.thickness_sources,
                                                                     *old.thickness_sources))))
    return True
