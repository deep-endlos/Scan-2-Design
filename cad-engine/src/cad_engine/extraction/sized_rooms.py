"""Recover rectangular rooms from paired wall faces in one selected model region."""
from collections import defaultdict
from dataclasses import replace
from itertools import combinations, product
import re

from shapely import Point, Polygon, box

from .rooms import semantic_label
from .tagged_plan import TOL, Strip, _glazed_spans, _graph, _lines, _merge, _pairs, _strips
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


def label_reach(row):
    # Padded multiline CAD labels can start outside the room. Allow a
    # rightward search only in conjunction with both measured dimensions.
    text = row.source["text"]
    return 450 if row.source["entityType"] == "MTEXT" and text.startswith("    ") else 75


def label_matches(shape, anchor, row, size):
    return (matches(shape, size) and shape.distance(anchor) <= label_reach(row)
            and shape.bounds[1]-75 <= anchor.y <= shape.bounds[3]+75
            and anchor.x <= shape.bounds[2]+75)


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
                    and label_matches(shape, anchor, row, size)]
        if len(possible) == 1:
            used.add(possible[0])
        else:
            missing.append(GeometryIssue("unresolved", "REVIEW_ROOM_SIZE", support_for(row),
                                         point_mm=row.anchor_mm))
    return len(used), missing


def _side(parts, lo, hi, a, b, rails, budget):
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
    p = runs[0]
    if any(y-x > 1350 for x, y in gaps):
        return None
    if sum(y-x for x, y in gaps) > 0.6*(hi-lo):
        # In a narrow WC a doorway can occupy most of a partition.
        # Require a threshold and a full-depth jamb on the measured stub.
        if len(gaps) != 1 or len(runs) != 1 or hi-lo > 1600:
            return None
        x, y = gaps[0]
        cap = x if abs(y-hi) <= TOL else y
        budget.spend(2*len(rails))
        faces = [r for r in rails if r.dim == p.dim and abs(abs(r.pos-p.pos)-p.width/2) <= TOL
                 and r.spans(lo, hi)]
        jambs = [r for r in rails if r.dim != p.dim and abs(r.pos-cap) <= TOL
                 and r.spans(p.pos-p.width/2, p.pos+p.width/2)]
        if len(faces) != 1 or len(jambs) != 1 or y-x < 550:
            return None
        rows.extend([*faces[0].rows, *jambs[0].rows])
    return Strip(p.dim, p.pos, a, b, rows, p.width,
                 inferred=gaps + [span for run in runs for span in run.inferred])


def _options(groups, dim, anchor, size, reach):
    # Pair opposite walls only at measured positions. Dimensions never supply
    # coordinates or justify creating a missing side.
    for left, right in combinations(groups[dim], 2):
        a, b = left[0], right[0]
        lo, hi = a.pos + a.width/2, b.pos - b.width/2
        if lo-(reach if dim else 75) <= anchor[1-dim] <= hi+75 and min(abs(hi-lo-s) for s in size) <= 75:
            yield left, right, lo, hi


def _stepped_passages(parts, rails, budget):
    # Two perpendicular returns flank a clear passage. Their outside faces
    # terminate on the same line even when the partitions differ in depth.
    steps = []
    budget.spend(len(parts)**2)
    for a, b in combinations(parts, 2):
        if a.dim != b.dim or not TOL < abs(a.pos-b.pos) <= 40:
            continue
        left, right = sorted((a, b), key=lambda s: s.lo)
        if not 700 <= right.lo-left.hi <= 1650:
            continue
        budget.spend(2*len(parts)+len(rails))
        returns = []
        for side, sign, end in ((left, 1, left.hi), (right, -1, right.lo)):
            choices = [p for p in parts if p.dim != side.dim and abs(p.pos-sign*p.width/2-end) <= TOL
                       and min(abs(p.lo-side.pos-side.width/2), abs(p.hi-side.pos+side.width/2)) <= TOL]
            if len(choices) != 1:
                break
            returns.append(choices[0])
        if len(returns) != 2:
            continue
        lo, hi = left.hi+returns[0].width, right.lo-returns[1].width
        if not 550 <= hi-lo <= 1250:
            continue
        faces = [r for r in rails if r.dim == a.dim and
                 any(abs(r.pos-s.pos) <= s.width/2+TOL for s in (a,b)) and
                 min(hi,r.hi)-max(lo,r.lo) > TOL]
        if faces:
            continue
        if not any(abs(a.pos-b.pos+sign*(a.width-b.width)/2) <= TOL for sign in (-1,1)):
            continue
        thin, thick = sorted((a,b), key=lambda s: s.width)
        # Use a common axis for the room search. Restore the measured depth
        # after the graph has split the run at the perpendicular returns.
        steps.append(replace(thick, pos=thin.pos))
        thick.pos, thick.width = thin.pos, thin.width
        thick.inferred.append((thick.lo, thick.hi))
        left.hi, right.lo = lo, hi
    return steps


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
    glazing = set()
    windows = _glazed_spans(rails, glazing, budget)
    parts = _strips(rails, glazing)
    steps = _stepped_passages(parts, rails, budget)
    for strip in parts:
        groups[strip.dim][strip.pos, strip.width].append(strip)
    # Short wall returns beside a full-depth jamb are useful for
    # dimension-constrained rooms, but are too short for general pairing.
    budget.spend(len(rails)**2)
    for a, b in combinations(rails, 2):
        width = b.pos-a.pos
        if a.dim != b.dim or not 75 <= width <= 400:
            continue
        lo, hi = max(a.lo, b.lo), min(a.hi, b.hi)
        if not width-TOL <= hi-lo < max(440, 2.5*width):
            continue
        if hi-lo >= max(160, 1.5*width):
            # A short stub terminating at a longer perpendicular shaft face.
            budget.spend(len(rails))
            caps = [r for r in rails if r.dim != a.dim and min(abs(r.pos-lo), abs(r.pos-hi)) <= TOL
                    and r.spans(a.pos,b.pos) and r.hi-r.lo > width+TOL]
            if len(caps) == 1 and max(a.hi-a.lo,b.hi-b.lo) >= 900:
                pos = round((a.pos+b.pos)/2, 4)
                groups[a.dim][pos, width].append(Strip(a.dim, pos, lo, hi, a.rows+b.rows+caps[0].rows, width))
            continue
        budget.spend(len(rails))
        caps = [r for r in rails if r.dim != a.dim and min(abs(r.pos-lo), abs(r.pos-hi)) <= TOL
                and abs(r.lo-a.pos) <= TOL and abs(r.hi-b.pos) <= TOL]
        if len(caps) == 1:
            pos = round((a.pos+b.pos)/2, 4)
            groups[a.dim][pos, width].append(Strip(a.dim, pos, lo, hi, a.rows+b.rows+caps[0].rows, width))
    axes = [sorted((sorted(rows, key=lambda s: s.lo) for rows in g.values()),
                   key=lambda rows: rows[0].pos) for g in groups]
    budget.spend(len(labels) * sum(len(g)**2 for g in axes))
    accepted, footprints = [], []
    for row, size in labels:
        choices = []
        xs, ys = [list(_options(axes, d, row.anchor_mm, size, label_reach(row))) for d in (1, 0)]
        budget.spend(len(xs)*len(ys)*(pairs+1))
        for (left, right, x, u), (bottom, top, y, v) in product(xs, ys):
            shape = box(x, y, u, v)
            if not matches(shape, size) or any(shape.intersection(p).area > 1 for p in footprints):
                continue
            sides = [_side(parts, y, v, bottom[0].pos, top[0].pos, rails, budget) for parts in (left, right)]
            sides += [_side(parts, x, u, left[0].pos, right[0].pos, rails, budget) for parts in (bottom, top)]
            if all(sides):
                choices.append((shape, sides))
        if len(choices) == 1:
            shape, sides = choices[0]
            footprints.append(shape)
            accepted.append(sides)
    if not accepted:
        return None
    def assemble(rooms):
        graph = _assemble(rooms, evidence, tags, rails, budget, windows)
        if graph and steps:
            hosts, _ = graph
            budget.spend(len(hosts)*len(steps))
            for i, host in enumerate(hosts):
                a,b = host.axis.a, host.axis.b
                for s in steps:
                    d = s.dim
                    if a[1-d] == b[1-d] == s.pos and s.lo <= (a[d]+b[d])/2 <= s.hi:
                        hosts[i] = replace(host, width=s.width)
        return graph

    graph = assemble(accepted)
    if graph or len(accepted) == 1:
        return graph
    # A short seam or a conflicting return should only quarantine the room
    # introducing it. Rebuild from untouched segments because snapping mutates.
    retained = []
    for sides in accepted:
        candidate = assemble([*retained, sides])
        if candidate:
            retained.append(sides)
            graph = candidate
    return graph


def _arch_spans(strips, evidence, rails, budget):
    """Join measured runs only at an annotated arch with two full jambs."""
    budget.spend(len(evidence.records))
    bounds = evidence.region.bounds_wcs
    lower, upper = (evidence.transform.to_mm(bounds[key]) for key in ("min","max"))
    labels = [r for r in evidence.records if r.anchor_mm and r.source["kind"] == "text"
              and r.source["space"]["kind"] == "model" and r.semantic.role in ("annotation", "dimension")
              and all(x <= v <= y for x, v, y in zip(lower, r.anchor_mm, upper))
              and r.source["text"].strip().rstrip(".").upper() in ("ARCH", "ARCHWAY")]
    if not labels or len(labels) > 32:
        return []
    spans = []
    for a, b in combinations(strips, 2):
        if (a.dim != b.dim or a.pos != b.pos or a.width != b.width
                or not 600 <= b.lo-a.hi <= 4000):
            continue
        d = a.dim
        budget.spend(len(labels)+len(rails))
        names = [r for r in labels if a.hi < r.anchor_mm[d] < b.lo
                 and abs(r.anchor_mm[1-d]-a.pos) <= 450]
        if len(names) != 1:
            continue
        faces = [r for r in rails if r.dim == d and abs(abs(r.pos-a.pos)-a.width/2) <= TOL
                 and r.spans(a.hi, b.lo)]
        if len(faces) != 2:
            continue
        jambs = [r for r in rails if r.dim != d and abs(r.lo-a.pos+a.width/2) <= TOL
                 and abs(r.hi-a.pos-a.width/2) <= TOL
                 and a.hi-TOL <= r.pos <= b.lo+b.width/2+TOL]
        if len(jambs) != 2:
            continue
        left, right = jambs
        if (abs(left.pos-a.hi-a.width/2) > TOL or abs(right.pos-b.lo+b.width/2) > TOL
                or not left.pos < names[0].anchor_mm[d] < right.pos):
            continue
        rows = [*names, *(row for rail in faces+jambs for row in rail.rows)]
        spans.append(Strip(d, a.pos, a.hi, b.lo, rows, a.width,
                           cuts=[(left.pos, right.pos, "opening", rows)]))
    return spans


def _stair_returns(arches, joined, rails, budget):
    """Follow paired sides beyond a room to a drawn stair-bay end wall.

    Treads corroborate the bay, never become walls. An isolated outline,
    an arch label alone or a row of treads alone cannot close the bay.
    """
    extra = []
    for arch in arches:
        d = arch.dim
        budget.spend(2*len(joined))
        sides = [[s for s in joined if s.dim != d and abs(s.pos-x) <= TOL
                  and s.lo <= arch.pos <= s.hi] for x in (arch.lo, arch.hi)]
        if any(len(group) != 1 for group in sides):
            continue
        left, right = (group[0] for group in sides)
        lo, hi = left.pos+left.width/2, right.pos-right.width/2
        budget.spend(4*len(rails))
        across = [r for r in rails if r.dim == d and abs(r.lo-lo) <= TOL and abs(r.hi-hi) <= TOL]
        for sign in (-1, 1):
            start = left.lo if sign < 0 else left.hi
            if abs(start-(right.lo if sign < 0 else right.hi)) > TOL:
                continue
            treads = [r.pos for r in across if min(start, arch.pos) < r.pos < max(start, arch.pos)]
            if len(treads) < 4 or sum(180 <= b-a <= 360 for a,b in zip(treads,treads[1:])) < 3:
                continue
            ends = [r for r in rails if r.dim == d and abs(r.lo-lo+left.width) <= TOL
                    and abs(r.hi-hi-right.width) <= TOL and 200 <= sign*(r.pos-start) <= 2000]
            if len(ends) != 1:
                continue
            end = ends[0]
            budget.spend(5*len(rails))
            inner = [r for r in across if 75 <= sign*(end.pos-r.pos) <= 400]
            if not inner or max(r.pos for r in inner)-min(r.pos for r in inner) >= 75:
                continue
            face = max(inner, key=lambda r: abs(end.pos-r.pos))
            width = abs(end.pos-face.pos)
            pos = (end.pos+face.pos)/2
            faces = [[r for r in rails if r.dim != d and abs(r.pos-x) <= TOL
                      and r.spans(*sorted((end.pos,start+sign*side.width/2)))]
                     for side in (left,right) for x in (side.pos-side.width/2,side.pos+side.width/2)]
            if not all(faces):
                continue
            for side, a, b in ((left,faces[0],faces[1]),(right,faces[2],faces[3])):
                side.rows.extend([*a[0].rows,*b[0].rows])
                if sign < 0:
                    side.lo = pos
                else:
                    side.hi = pos
            extra.append(Strip(d,pos,left.pos,right.pos,end.rows+face.rows,width))
    return extra


def _corner_partitions(rooms, evidence, rails, budget):
    """A labelled recess can lie inside the nominal dimensions of a room.

    Require two independently measured partitions meeting each other and
    both outside walls. Printed sizes only corroborate the corner.
    """
    budget.spend(len(evidence.records))
    labels = [(row,size) for row,size in size_labels(evidence)
              if (value := semantic_label(row.source["text"])) and value[1] in ("toilet", "store")]
    if not labels:
        return []
    budget.spend(len(rails)**2)
    pairs = list(_pairs(rails))
    found = []
    budget.spend(len(rooms)*len(labels))
    for row, size in labels:
        x,y = row.anchor_mm
        choices = []
        for left,right,bottom,top in rooms:
            if not (left.pos <= x <= right.pos and bottom.pos <= y <= top.pos):
                continue
            if min(right.pos-left.pos, top.pos-bottom.pos) <= max(size)+400:
                continue
            for side, sx in ((left,1),(right,-1)):
                for base, sy in ((bottom,1),(top,-1)):
                    ox,oy = side.pos+sx*side.width/2,base.pos+sy*base.width/2
                    if abs(x-ox)>max(size)+75 or abs(y-oy)>max(size)+75:
                        continue
                    budget.spend(2*len(pairs))
                    xs = [p for p in pairs if p.dim == 1 and abs((p.lo if sy>0 else p.hi)-oy)<=TOL
                          and left.pos < p.pos < right.pos and sx*(p.pos-x)>0]
                    ys = [p for p in pairs if p.dim == 0 and abs((p.lo if sx>0 else p.hi)-ox)<=TOL
                          and bottom.pos < p.pos < top.pos and sy*(p.pos-y)>0]
                    budget.spend(len(xs)*len(ys))
                    for a,b in product(xs,ys):
                        u,v = a.pos-sx*a.width/2,b.pos-sy*b.width/2
                        if (abs((a.hi if sy>0 else a.lo)-v)>TOL or abs((b.hi if sx>0 else b.lo)-u)>TOL
                                or min(sx*(u-ox),sy*(v-oy)) < 600):
                            continue
                        actual = sorted((abs(u-ox),abs(v-oy)))
                        if all(abs(m-n)<=max(a.width,b.width)+TOL for m,n in zip(actual,size)):
                            choices.append((replace(a,lo=min(base.pos,b.pos),hi=max(base.pos,b.pos)),
                                            replace(b,lo=min(side.pos,a.pos),hi=max(side.pos,a.pos))))
        if len(choices)==1:
            found.extend(choices[0])
    return found


def _continue_faces(joined, rails, budget):
    """Keep measured wall faces between rooms and alongside a flight of stairs."""
    budget.spend(len(joined)**2)
    extra = []
    # Joined runs are sorted by axis, width and station. Only fill the gap
    # between neighbours, never across an intervening wall.
    for a, b in zip(joined, joined[1:]):
        if (a.dim, a.pos, a.width) != (b.dim, b.pos, b.width) or b.lo-a.hi < 160:
            continue
        budget.spend(2*len(joined)+len(rails))
        returns = [[s for s in joined if s.dim != a.dim and abs(s.pos-end) <= TOL
                    and s.lo-TOL <= a.pos <= s.hi+TOL] for end in (a.hi,b.lo)]
        if any(len(group) != 1 for group in returns):
            continue
        lo, hi = a.hi+returns[0][0].width/2, b.lo-returns[1][0].width/2
        if hi-lo < 160:
            continue
        faces = [r for r in rails if r.dim == a.dim and r.spans(lo,hi)
                 and abs(abs(r.pos-a.pos)-a.width/2) <= TOL]
        if len(faces) == 2 and abs(faces[1].pos-faces[0].pos-a.width) <= TOL:
            extra.append(Strip(a.dim,a.pos,a.hi,b.lo,faces[0].rows+faces[1].rows,a.width))
    for side, sign in product(joined, (-1, 1)):
        budget.spend(2*len(rails)+len(joined))
        end = side.lo if sign < 0 else side.hi
        faces = [r for r in rails if r.dim == side.dim and abs(abs(r.pos-side.pos)-side.width/2) <= TOL
                 and r.spans(*sorted((end+sign*200,end+sign*1200)))]
        if len(faces) != 2 or abs(faces[1].pos-faces[0].pos-side.width) > TOL:
            continue
        lo, hi = (max(r.lo for r in faces), end) if sign < 0 else (end, min(r.hi for r in faces))
        if any(s.dim == side.dim and abs(s.pos-side.pos) <= TOL and s.lo < hi and s.hi > lo for s in joined):
            continue
        treads = [r for r in rails if r.dim != side.dim and lo < r.pos < hi
                  and min(abs(r.lo-side.pos),abs(r.hi-side.pos)) <= side.width/2+TOL
                  and 600 <= r.hi-r.lo <= 2500]
        if sum(180 <= b.pos-a.pos <= 350 for a,b in zip(treads,treads[1:])) >= 4:
            extra.append(Strip(side.dim,side.pos,lo,hi,faces[0].rows+faces[1].rows,side.width))
    return extra


def _assemble(rooms, evidence, tags, rails, budget, windows):
    accepted = [replace(s, rows=s.rows.copy(), cuts=[], inferred=s.inferred.copy())
                for sides in rooms for s in sides]
    accepted.extend(_corner_partitions(rooms, evidence, rails, budget))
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
    # Co-linear walls may step in thickness at a T. Keep their measured
    # widths and align only when a single outside face spans the seam.
    for a, b in combinations(joined, 2):
        if a.dim != b.dim or min(abs(a.lo-b.hi), abs(a.hi-b.lo)) > TOL:
            continue
        if not TOL < abs(a.pos-b.pos) <= 40:
            continue
        budget.spend(len(rails))
        outer = [r for r in rails if r.dim == a.dim and r.spans(min(a.lo,b.lo), max(a.hi,b.hi))
                 and abs(abs(r.pos-a.pos)-a.width/2) <= TOL
                 and abs(abs(r.pos-b.pos)-b.width/2) <= TOL]
        if len(outer) == 1:
            thin, thick = sorted((a,b), key=lambda s: s.width)
            thin.pos = thick.pos
            thin.inferred.append((thin.lo, thin.hi))
            thin.rows.extend(outer[0].rows)
    joined.extend(_continue_faces(joined, rails, budget))
    arches = _arch_spans(joined, evidence, rails, budget)
    joined.extend(_stair_returns(arches, joined, rails, budget))
    joined.extend(arches)
    _supported_cuts(joined, evidence, tags, rails, budget)
    budget.spend(len(windows)*len(joined))
    for _, a, b, bars in windows:
        hosts = [s for s in joined if s.dim != a.dim and s.lo <= a.pos < b.pos <= s.hi
                 and abs(s.pos - (a.lo+a.hi)/2) <= TOL and abs(s.width - (a.hi-a.lo)) <= TOL]
        if len(hosts) == 1 and not any(lo < b.pos and hi > a.pos for lo, hi, *_ in hosts[0].cuts):
            hosts[0].cuts.append((a.pos, b.pos, "window",
                                  [*a.rows, *b.rows, *(r for bar in bars for r in bar.rows)]))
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
            # A return may mask the true jamb by one wall thickness.
            # Trim to its full cap before checking clear width and support.
            budget.spend(len(rails))
            caps = [r for r in rails if r.dim != d and lo+TOL < r.pos < hi-TOL
                    and r.spans(s.pos-s.width/2, s.pos+s.width/2)]
            if len(caps)==1 and min(caps[0].pos-lo,hi-caps[0].pos) <= 2*s.width+TOL:
                if caps[0].pos-lo < hi-caps[0].pos:
                    lo = caps[0].pos
                else:
                    hi = caps[0].pos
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
            # A terminating partition can have an uncased passage. Require
            # a measured end cap, a return at the other end and either a
            # threshold or a full break in both faces. Never assign a door leaf.
            if not candidates and 550 <= hi-lo <= 1250:
                budget.spend(2*len(rails)+len(strips))
                caps = [r for r in rails if r.dim != d and min(abs(r.pos-lo), abs(r.pos-hi)) <= TOL
                        and r.spans(s.pos-s.width/2, s.pos+s.width/2)]
                returns = [r for r in strips if r.dim != d and r.lo-TOL <= s.pos <= r.hi+TOL
                           and min(abs(r.pos+r.width/2-lo), abs(r.pos-r.width/2-hi)) <= TOL]
                faces = [r for r in rails if r.dim == d and abs(abs(r.pos-s.pos)-s.width/2) <= TOL
                         and min(hi,r.hi)-max(lo,r.lo) > 35]
                paired = any(abs(c.pos-lo) <= TOL and abs(r.pos-r.width/2-hi) <= TOL
                             or abs(c.pos-hi) <= TOL and abs(r.pos+r.width/2-lo) <= TOL
                             for c in caps for r in returns)
                opposed = len(caps) == 2 and all(abs(c.lo-s.pos+s.width/2) <= TOL and
                          abs(c.hi-s.pos-s.width/2) <= TOL for c in caps)
                if (paired or opposed) and (not faces or len(faces) == 1 and faces[0].spans(lo,hi)):
                    candidates["opening"].extend(row for rail in caps+faces for row in rail.rows)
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
