"""Assisted recovery for orthogonal plans with repeated wall widths and untagged jambs."""
from collections import Counter
from itertools import pairwise

from .tagged_plan import TOL, Strip, _graph, _lines, _merge, _pairs
from .rooms import semantic_label


def paired_graph(evidence, budget):
    strokes, tags = _lines(evidence.records)
    if tags or not 20 <= len(strokes) <= 500:
        return None
    labels = [row for row in evidence.records if row.source["kind"] == "text"
              and not row.source["ref"]["insertPath"] and semantic_label(row.source["text"])]
    if len(labels) < 4:
        return None
    rails = _merge(strokes)
    if len(rails)**2 * 5 > budget.remaining:
        return None
    budget.spend(len(rails)**2 * 5)
    pairs = list(_pairs(rails))
    votes = Counter(round(s.width) for s in pairs if s.hi-s.lo >= 800)
    if not votes or votes.most_common()[0][1] < 10:
        return None
    width = votes.most_common()[0][0]
    parts = [s for s in pairs if abs(s.width-width) <= TOL]
    if len(parts) > 100 or len(parts)**2 * len(rails) > budget.remaining // 2:
        return None
    budget.spend(len(parts)**2 * len(rails))
    strips = []

    def cap(s, station):
        return [c for c in rails if c.dim != s.dim and abs(c.pos-station) <= TOL
                and c.spans(s.pos-s.width/2, s.pos+s.width/2)]

    def face(s, lo, hi):
        return [c for c in rails if c.dim == s.dim and c.spans(lo, hi)
                and abs(abs(c.pos-s.pos)-s.width/2) <= TOL]

    def cut(s, lo, hi, rows):
        s.cuts.append((lo, hi, "opening", [r for c in rows for r in c.rows]))
        s.inferred.append((lo, hi))

    for s in sorted(parts, key=lambda c: (c.dim, c.pos, c.lo)):
        last = strips[-1] if strips else None
        if last and last.dim == s.dim and abs(s.pos-last.pos) <= TOL:
            gap = s.lo-last.hi
            left, right = cap(s, last.hi), cap(s, s.lo)
            through = face(s, last.hi, s.lo)
            if gap <= width+TOL or (450 <= gap <= 1800 and (left or through) and (right or through)):
                if gap > width+TOL:
                    cut(last, last.hi, s.lo, left+right+through)
                last.hi = max(last.hi, s.hi)
                last.rows.extend(s.rows)
                continue
        strips.append(s)

    # A partial band can terminate at the face of a perpendicular return.
    # A single continuous face or a capped jamb supplies the opening evidence.
    for s in strips:
        for sign in (-1, 1):
            end = s.lo if sign < 0 else s.hi
            returns = [r for r in strips if r.dim != s.dim and
                       r.lo-1.5*s.width-TOL <= s.pos <= r.hi+1.5*s.width+TOL and
                       (r.pos-end)*sign >= -r.width/2-TOL]
            if not returns:
                continue
            r = min(returns, key=lambda r: (r.pos-end)*sign)
            stop = r.pos-sign*r.width/2
            gap = (stop-end)*sign
            if gap <= TOL or gap > 3000:
                continue
            lo, hi = sorted((end, stop))
            if any(c is not s and c.dim == s.dim and abs(c.pos-s.pos) <= TOL
                   and c.lo < hi-TOL and c.hi > lo+TOL for c in strips):
                continue
            support = face(s, lo, hi)
            jamb = cap(s, end)
            opposing = [c for c in rails if c.dim != s.dim and c.spans(s.pos-s.width/2, s.pos+s.width/2)
                        and abs(c.pos-stop) < gap/2 and 450 <= abs(c.pos-end) <= 1250]
            if jamb and opposing and not support:
                stop = min(opposing, key=lambda c: abs(c.pos-stop)).pos
                lo, hi = sorted((end, stop))
                r.lo = min(r.lo, s.pos)
                r.hi = max(r.hi, s.pos)
            if not support and not (jamb and 450 <= gap <= 1250 and r.lo <= s.pos <= r.hi):
                continue
            if gap >= 450:
                cut(s, lo, hi, support+jamb)
            else:
                s.inferred.append((lo, hi))
            if sign < 0:
                s.lo = r.pos
            else:
                s.hi = r.pos

    # Glazing is a short centre stroke between two jambs inside paired faces.
    for s in strips:
        for bar in rails:
            if bar.dim != s.dim or abs(bar.pos-s.pos) > TOL or not s.spans(bar.lo, bar.hi):
                continue
            if not 350 <= bar.hi-bar.lo <= 3000:
                continue
            left, right = cap(s, bar.lo), cap(s, bar.hi)
            if left and right and not any(lo < bar.hi-TOL and hi > bar.lo+TOL for lo, hi, *_ in s.cuts):
                s.cuts.append((bar.lo, bar.hi, "window", bar.rows+left[0].rows+right[0].rows))
    # A missing inner stroke on a recessed entrance can still be located by
    # two staggered, opposing returns and a continuous outer edge.
    for a in list(strips):
        for b in list(strips):
            if a.dim != b.dim or not 500 <= abs(a.pos-b.pos) <= 1400:
                continue
            if abs(b.lo-a.hi-width) > TOL:
                continue
            lo, hi = sorted((a.pos, b.pos))
            c = Strip(1-a.dim, (a.hi+b.lo)/2, lo, hi, [], a.width)
            support = face(c, lo, hi)
            if not support or any(r.dim == c.dim and abs(r.pos-c.pos) <= TOL
                                  and r.lo < hi and r.hi > lo for r in strips):
                continue
            c.rows.extend(support[0].rows)
            cut(c, lo+a.width/2, hi-b.width/2, support)
            strips.append(c)

    # Wider masonry around a large passage: require two matched, full-depth
    # jambs and both pairs of wall faces running back to perpendicular walls.
    jambs = [c for c in rails if width+TOL < c.hi-c.lo <= 450]
    for left, right in pairwise(sorted(jambs, key=lambda c: (c.dim, c.lo, c.hi, c.pos))):
        if (left.dim != right.dim or abs(left.lo-right.lo) > TOL or abs(left.hi-right.hi) > TOL
                or not 600 <= right.pos-left.pos <= 2400):
            continue
        mid = (left.lo+left.hi)/2
        returns = [s for s in strips if s.dim == left.dim and s.lo-(left.hi-left.lo)/2-TOL <= mid <= s.hi+(left.hi-left.lo)/2+TOL]
        a = max((s for s in returns if s.pos < left.pos), key=lambda s: s.pos, default=None)
        b = min((s for s in returns if s.pos > right.pos), key=lambda s: s.pos, default=None)
        if not a or not b or any(s.dim != left.dim and abs(s.pos-mid) < width
                                and s.lo < b.pos and s.hi > a.pos for s in strips):
            continue
        c = Strip(1-left.dim, mid, a.pos, b.pos, left.rows+right.rows, left.hi-left.lo)
        before = face(c, a.pos+a.width/2, left.pos)
        after = face(c, right.pos, b.pos-b.width/2)
        if len(before) == len(after) == 2:
            c.rows.extend(row for rail in before+after for row in rail.rows)
            cut(c, left.pos, right.pos, [left, right])
            strips.append(c)

    # A return through an opening divides it into independent clear spans.
    for s in strips:
        split = []
        for lo, hi, kind, rows in s.cuts:
            for r in sorted(strips, key=lambda r: r.pos):
                if r.dim == s.dim or not lo < r.pos < hi or not r.lo-width/2-TOL <= s.pos <= r.hi+width/2+TOL:
                    continue
                if r.pos-r.width/2-lo >= 400:
                    split.append((lo, r.pos-r.width/2, kind, rows))
                lo = r.pos+r.width/2
            if hi-lo >= 350:
                split.append((lo, hi, kind, rows))
        s.cuts = split
    # Drop isolated thin symbols such as stair handrails.
    strips = [s for s in strips if any(r.dim != s.dim and
              r.lo-width <= s.pos <= r.hi+width and s.lo-width <= r.pos <= s.hi+width for r in strips)]
    # Trim face overshoots to the first axis. Staggered junctions can have
    # two adjacent axes inside the thickness of the wider wall.
    for s in strips:
        joints = [r for r in strips if r.dim != s.dim and
                  r.lo-s.width/2-TOL <= s.pos <= r.hi+s.width/2+TOL]
        for end, choose in (("lo", min), ("hi", max)):
            near = [r.pos for r in joints if abs(getattr(s, end)-r.pos) <= r.width/2+TOL]
            if near:
                setattr(s, end, choose(near))
    return _graph(strips, preserve_stagger=True) if strips else None


def stair_markers(evidence, budget):
    """Only use UP/DN adjacent to a repeated series of tread strokes."""
    rails = _merge(_lines(evidence.records)[0])
    groups = {}
    for r in rails:
        if 600 <= r.hi-r.lo <= 2200:
            groups.setdefault((r.dim, round(r.lo), round(r.hi)), []).append(r.pos)
    result = set()
    for row in evidence.records:
        if row.source["kind"] != "text" or not row.anchor_mm or row.source["text"].strip(". ").upper() not in {"UP", "DN"}:
            continue
        budget.spend(len(rails))
        for (dim, lo, hi), values in groups.items():
            if not lo-500 <= row.anchor_mm[dim] <= hi+500:
                continue
            nearby = [v for v in values if abs(v-row.anchor_mm[1-dim]) <= 2000]
            if sum(180 <= b-a <= 360 for a,b in pairwise(nearby)) >= 3:
                result.add(id(row))
                break
    return result
