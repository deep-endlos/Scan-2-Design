"""Bounded geometry-first role and single-floor region recognition for V3."""
from __future__ import annotations

import math
import re
from collections import defaultdict
from dataclasses import dataclass, field

from shapely import LineString, Point, Polygon, STRtree, box, unary_union

from cad_engine.extraction.rooms import semantic_label
from cad_engine.ingest.architecture import named_roles
from cad_engine.ingest.normalization import paths_wcs
from .model import Budget
from .vision import MIN_SCORE

NON_BUILDING_NAMES = {
    "SITE", "PLOT", "PARCEL", "ROAD", "ROADS", "KERB", "CURB", "PAVEMENT", "LANDSCAPE",
    "PROPERTYLINE", "BOUNDARY", "VEHICLE", "VEHICLES", "CAR", "CARS", "FURNITURE", "FURN",
    "CASEWORK", "WARDROBE", "CABINET", "CABINETS", "MOBILIARIO", "VEHICULO", "PARCELA",
}

WMIN, WMAX = 75.0, 450.0
SYMBOL_MAX = 3200.0
MIN_PAIR_OVERLAP = 150.0
MIN_COMPONENT = 3000.0
BOUNDARY_CLEARANCE = 1000.0   # sheet frames and plot walls stand clear of the building they enclose
ANGLE = math.radians(2.0)
# P3: room labels as support, not a prerequisite (CAD_SEMANTIC_COMPLETION_REPORT.md). The switch exists for ablation.

LABEL_FREE_DOORS = 3
# P1: free-standing face pairs up to this length are casework, not walls (Recognizer.casework).

CASEWORK_MAX = 3000.0
CASEWORK_END = 60.0
CASEWORK_GAP = 2500.0


@dataclass
class Seg:
    entity: int
    a: tuple[float, float]
    b: tuple[float, float]
    length: float
    angle: float          # direction modulo pi
    line: LineString = field(repr=False)


@dataclass
class Pair:
    s: int
    t: int
    width: float
    lo: float             # overlap interval along s
    hi: float
    strip: Polygon = field(repr=False)
    status: str = "candidate"   # accepted | plausible | pattern | layered
    boundary: bool = False      # demoted closed ring (sheet frame / plot boundary)
    casework: str | None = None  # demoted as casework: "free_standing" or "named" (furniture, fixtures, frames)


def _angle(a, b) -> float:
    return math.atan2(b[1] - a[1], b[0] - a[0]) % math.pi


def _dangle(x, y) -> float:
    d = abs(x - y) % math.pi
    return min(d, math.pi - d)


def _frame(seg: Seg):
    ux, uy = (seg.b[0] - seg.a[0]) / seg.length, (seg.b[1] - seg.a[1]) / seg.length
    return ux, uy, -uy, ux


def _uv(seg: Seg, p):
    ux, uy, vx, vy = _frame(seg)
    dx, dy = p[0] - seg.a[0], p[1] - seg.a[1]
    return dx * ux + dy * uy, dx * vx + dy * vy


def _merge(intervals):
    out = []
    for lo, hi in sorted(intervals):
        if out and lo <= out[-1][1]:
            out[-1][1] = max(out[-1][1], hi)
        else:
            out.append([lo, hi])
    return out


class Recognizer:
    def __init__(self, entities: list[dict], factor: float, budget: Budget, hints: tuple = ()):
        self.entities = entities
        self.f = factor
        self.budget = budget
        # Confident detector door boxes (absolute millimetres). Like drawn door swings they are
        # building context and count toward the plan-view test; they never become geometry.
        self.hint_door_boxes = [box(x0 * factor, y0 * factor, x1 * factor, y1 * factor)
                                for hint in hints if hint.kind == "door" and hint.score >= MIN_SCORE["door"]
                                for x0, y0, x1, y1 in (hint.bounds_wcs,)]
        self.hint_doors = [door.centroid for door in self.hint_door_boxes]
        self.role: dict[int, str | None] = {}
        self.klass: dict[int, str] = {}
        self.why: dict[int, str] = {}
        self.segs: list[Seg] = []
        self.pairs: list[Pair] = []
        self.arcs: list[int] = []
        self.texts: list[tuple[str, tuple[float, float]]] = []
        self.diag: dict = {}
        self.glazing_inside: set[int] = set()
        self.connectors: list = []
        self.all_views: list = []
        self.windows: list[tuple[tuple[float, float], tuple[float, float], tuple[int, ...]]] = []
        self.excluded: set[int] = set()

    # ---- helpers -------------------------------------------------------------------------------------
    def pts(self, entity: dict) -> list[list[tuple[float, float]]]:
        return [[(p["x"] * self.f, p["y"] * self.f) for p in path["pointsWcs"]] + (
            [(path["pointsWcs"][0]["x"] * self.f, path["pointsWcs"][0]["y"] * self.f)] if path["closed"] else [])
            for path in paths_wcs(entity)]

    def set(self, i: int, role: str | None, klass: str, why: str):
        self.role[i], self.klass[i], self.why[i] = role, klass, why

    # ---- 1. context: dimensions, text and symbols --------------------------------------------------------
    def context(self):
        instances: dict[tuple, list[int]] = defaultdict(list)
        for i, e in enumerate(self.entities):
            self.budget.spend(1 + sum(len(path["pointsWcs"]) for path in paths_wcs(e)))
            if e["space"]["kind"] != "model":
                continue
            path = e["ref"]["insertPath"]
            names = (e["effectiveLayer"], e["authoredLayer"], *(step["block"] for step in path))
            if e["kind"] in ("path", "hatch") and any(
                NON_BUILDING_NAMES.intersection(re.findall(r"[A-Z]+", name.upper())) for name in names
            ):
                self.excluded.add(i)
                self.set(i, "furniture", "rejected", "named_non_building_geometry")
                continue
            if any(step["block"].startswith("*D") for step in path):
                self.set(i, "dimension", "rejected", "exploded_dimension")
                continue
            if e["kind"] == "text":
                anchor = e.get("anchorWcs")
                if anchor and not path:
                    self.texts.append((e.get("text", ""), (anchor["x"] * self.f, anchor["y"] * self.f)))
                continue
            for depth in range(1, len(path) + 1):
                instances[tuple(step["handle"] for step in path[:depth])].append(i)
        extent = {}
        for key, members in instances.items():
            self.budget.spend(len(members))
            xs, ys = [], []
            for i in members:
                for ring in self.pts(self.entities[i]):
                    xs.extend(p[0] for p in ring); ys.extend(p[1] for p in ring)
            if xs:
                extent[key] = (min(xs), min(ys), max(xs), max(ys))
        self.symbols: dict[tuple, list[int]] = {}
        for i, e in enumerate(self.entities):
            if i in self.role or e["kind"] not in ("path", "hatch") or e["space"]["kind"] != "model":
                continue
            path = e["ref"]["insertPath"]
            for depth in range(1, len(path) + 1):   # outermost small instance
                key = tuple(step["handle"] for step in path[:depth])
                x0, y0, x1, y1 = extent.get(key, (0, 0, 1e18, 1e18))
                if max(x1 - x0, y1 - y0) <= SYMBOL_MAX:
                    self.symbols.setdefault(key, []).append(i)
                    break
        for key, members in self.symbols.items():
            x0, y0, x1, y1 = extent[key]
            self.classify_symbol(members, x1 - x0, y1 - y0)

    def classify_symbol(self, members: list[int], w: float, h: float):
        arcs = [i for i in members if self.entities[i].get("arcCenterWcs") and self._door_arc(i)]
        big, small = max(w, h), min(w, h)
        if arcs:
            for i in members:
                self.set(i, "door", "accepted", "door_symbol")
            return
        closed = [i for i in members if any(p["closed"] for p in paths_wcs(self.entities[i]))]
        if 150 <= small and big <= 800 and big / max(small, 1) <= 2.5 and closed:
            for i in members:
                self.set(i, "column", "plausible", "column_symbol")   # confirmed later if on the wall mass
            return
        directions = [_angle(r[0], r[-1]) for i in members for r in self.pts(self.entities[i]) if len(r) >= 2]
        parallel = directions and all(_dangle(d, directions[0]) < ANGLE * 3 or _dangle(d, directions[0] + math.pi / 2) < ANGLE * 3
                                      for d in directions)
        if parallel and WMIN <= small <= WMAX and 450 <= big <= SYMBOL_MAX:
            for i in members:
                self.set(i, "window", "plausible", "window_symbol")   # confirmed later if on the wall line
            return
        for i in members:
            self.set(i, "furniture", "rejected", "small_symbol_without_opening_or_structure_signature")

    def _door_arc(self, i: int) -> bool:
        e = self.entities[i]
        ring = self.pts(e)[0] if self.pts(e) else []
        c = e.get("arcCenterWcs")
        if not c or len(ring) < 3 or e["entityType"] == "CIRCLE":
            return False
        c = (c["x"] * self.f, c["y"] * self.f)
        r = math.dist(c, ring[0])
        a0, a1 = math.atan2(ring[0][1] - c[1], ring[0][0] - c[0]), math.atan2(ring[-1][1] - c[1], ring[-1][0] - c[0])
        sweep = abs((a1 - a0 + math.pi) % (2 * math.pi) - math.pi)
        return 500 <= r <= 1300 and math.radians(60) <= sweep <= math.radians(110)

    # ---- 2. segments and face pairs ------------------------------------------------------------------------
    def segments(self):
        for i, e in enumerate(self.entities):
            if i in self.role or e["kind"] != "path" or e["space"]["kind"] != "model":
                continue
            if e.get("arcCenterWcs"):
                self.arcs.append(i)
                continue
            for ring in self.pts(e):
                for a, b in zip(ring, ring[1:]):
                    length = math.dist(a, b)
                    if length >= 20:
                        self.segs.append(Seg(i, a, b, length, _angle(a, b), LineString([a, b])))

    def face_pairs(self):
        long = [k for k, s in enumerate(self.segs) if s.length >= MIN_PAIR_OVERLAP]
        tree = STRtree([self.segs[k].line for k in long])
        found: dict[tuple[int, int], Pair] = {}
        for k in long:
            s = self.segs[k]
            for j in tree.query(s.line.buffer(WMAX)):
                self.budget.spend()
                t_idx = long[j]
                if t_idx == k or (min(k, t_idx), max(k, t_idx)) in found:
                    continue
                t = self.segs[t_idx]
                if _dangle(s.angle, t.angle) > ANGLE:
                    continue
                (ua, va), (ub, vb) = _uv(s, t.a), _uv(s, t.b)
                if va * vb <= 0 or abs(va - vb) > 0.03 * max(abs(va), abs(vb)) + 5:
                    continue
                width = (abs(va) + abs(vb)) / 2
                lo, hi = max(0.0, min(ua, ub)), min(s.length, max(ua, ub))
                if not (WMIN <= width <= WMAX) or hi - lo < MIN_PAIR_OVERLAP:
                    continue
                ux, uy, vx, vy = _frame(s)
                side = 1 if va > 0 else -1
                p = lambda u, v: (s.a[0] + ux * u + vx * v, s.a[1] + uy * u + vy * v)
                strip = Polygon([p(lo, 0), p(hi, 0), p(hi, side * width), p(lo, side * width)])
                key = (min(k, t_idx), max(k, t_idx))
                found[key] = Pair(k, t_idx, width, lo, hi, strip)
        self.pairs = list(found.values())
        # Layered: another parallel line inside the strip over most of the overlap (glazing, patterns).
        all_tree = STRtree([s.line for s in self.segs])
        by_seg: dict[int, list[Pair]] = defaultdict(list)
        for pair in self.pairs:
            inner = pair.strip.buffer(-8)
            if not inner.is_empty:
                spans, lines = [], []
                s0 = self.segs[pair.s]
                for j in all_tree.query(inner):
                    self.budget.spend()
                    if j in (pair.s, pair.t) or _dangle(self.segs[j].angle, s0.angle) > ANGLE:
                        continue
                    piece = self.segs[j].line.intersection(inner)
                    if piece.length >= 0.2 * (pair.hi - pair.lo) or piece.length >= 300:
                        u = sorted(_uv(s0, c)[0] for c in piece.coords) if piece.geom_type == "LineString" else []
                        if u:
                            spans.append((u[0], u[-1])); lines.append(j)
                cover = sum(hi - lo for lo, hi in _merge(spans))
                if cover >= 0.85 * (pair.hi - pair.lo):
                    pair.status = "layered"          # the whole span is glazing or a line pattern
                elif lines:
                    self.glazing_inside.update(lines)  # faces run past glazing drawn inside the wall
            by_seg[pair.s].append(pair); by_seg[pair.t].append(pair)
        # Pattern: a segment paired on both sides at a similar spacing (treads, slats, line hatching).
        for k, pairs in by_seg.items():
            s = self.segs[k]
            sides = defaultdict(list)
            for pair in pairs:
                other = self.segs[pair.t if pair.s == k else pair.s]
                sides[_uv(s, other.a)[1] > 0].append(pair)
            for a in sides[True]:
                self.budget.spend(len(sides[False]))
                for b in sides[False]:
                    lines = [self.segs[x] for x in {a.s, a.t, b.s, b.t}]
                    lengths = [l.length for l in lines]
                    regular = (abs(a.width - b.width) <= 0.2 * max(a.width, b.width)
                               and max(lengths) <= 1.15 * min(lengths)            # equal lines (treads, slats)
                               and min(a.hi - a.lo, b.hi - b.lo) >= 0.8 * min(lengths))
                    if regular:
                        for pair in (a, b):
                            if pair.status == "candidate":
                                pair.status = "pattern"

    def thickness_modes(self) -> list[float]:
        weight = defaultdict(float)
        for pair in self.pairs:
            if pair.status == "candidate":
                weight[round(pair.width / 10) * 10] += pair.hi - pair.lo
        total = sum(weight.values()) or 1.0
        smooth = {w: sum(weight.get(w + d, 0) for d in (-10, 0, 10)) / total for w in weight}
        modes = [w for w, v in smooth.items() if v >= 0.08 and v >= max(smooth.get(w - 10, 0), smooth.get(w + 10, 0))]
        self.diag["thicknessModesMm"] = sorted(modes)
        return modes

    def glazing_bundles(self):
        """Window candidates: bundles of >= 3 layered parallel lines with equal span, 75-450 mm deep."""
        bundle: dict[int, set[int]] = defaultdict(set)
        for p in self.pairs:
            if p.status == "layered":
                bundle[p.s].add(p.t); bundle[p.t].add(p.s)
        seen, self.bundles = set(), []
        for start in bundle:
            if start in seen:
                continue
            stack, members = [start], set()
            while stack:
                k = stack.pop()
                if k in members:
                    continue
                members.add(k); stack.extend(bundle[k] - members)
            seen |= members
            lines = [self.segs[k] for k in members]
            lengths = [s.length for s in lines]
            spread = max(abs(_uv(lines[0], s.a)[1]) for s in lines)
            if (len(members) >= 3 and 450 <= min(lengths) and max(lengths) <= 1.2 * min(lengths) <= 3600
                    and WMIN <= spread <= WMAX):
                hull = unary_union([s.line for s in lines]).convex_hull
                self.bundles.append((members, hull))
                self.connectors.append(hull.buffer(60))
        for i in self.arcs:   # door-sized swings also join the wall pieces either side of the opening
            if self._door_arc(i):
                ring = self.pts(self.entities[i])[0]
                c = self.entities[i]["arcCenterWcs"]
                self.connectors.append(Polygon([(c["x"] * self.f, c["y"] * self.f), *ring]).buffer(60))

    def wall_mass(self):
        modes = self.thickness_modes()
        live = [p for p in self.pairs if p.status == "candidate"]
        for p in live:
            p.status = "accepted" if any(abs(p.width - m) <= 25 for m in modes) else "plausible"
        # Off-mode pairs continuing accepted walls (a thicker front wall, a thinner partition) are accepted:
        # continuity with the established wall mass is the supporting evidence. Isolated ones stay plausible.
        for _ in range(3):
            core = [p.strip.buffer(0.75 * p.width) for p in live if p.status == "accepted"]
            if not core:
                break
            tree = STRtree(core)
            changed = False
            for p in live:
                if p.status == "plausible" and p.hi - p.lo >= 300:
                    nearby = tree.query(p.strip)
                    self.budget.spend(len(nearby))
                    hits = [j for j in nearby if core[j].intersects(p.strip)]
                    if hits:
                        p.status, changed = "accepted", True
            if not changed:
                break
        self.glazing_bundles()
        if live:
            self.casework([p for p in live if p.status == "accepted"])
        # Components of accepted strips (corners joined by a buffer of 0.75 x width). Window bundles and door
        # swings act as connectors: wall pieces either side of an opening belong to one run.
        acc = [p for p in live if p.status == "accepted"]
        grown = [p.strip.buffer(0.75 * p.width) for p in acc] + [c for c in self.connectors if c.is_valid]
        tree = STRtree(grown)
        parent = list(range(len(grown)))

        def find(x):
            while parent[x] != x:
                parent[x] = parent[parent[x]]; x = parent[x]
            return x
        for i, g in enumerate(grown):
            for j in tree.query(g):
                self.budget.spend()
                if j > i and g.intersects(grown[j]):
                    parent[find(i)] = find(j)
        comps = defaultdict(list)
        for i in range(len(grown)):
            comps.setdefault(find(i), [])
            if i < len(acc):
                comps[find(i)].append(acc[i])
        comps = {k: v for k, v in comps.items() if v}
        self.components = []
        for members in comps.values():
            length = sum(p.hi - p.lo for p in members)
            if length < MIN_COMPONENT:
                for p in members:
                    p.status = "plausible"
            else:
                self.components.append(members)
        self.boundary_rings()
        self.require_building_context()
        self.diag["pairs"] = {s: sum(p.status == s for p in self.pairs) for s in ("accepted", "plausible", "pattern", "layered")}
        self.diag["components"] = len(self.components)

    def casework(self, acc: list[Pair]):
        """P1: free-standing face pairs are casework, not walls.

        A wall joins the wall network: at least one end abuts another wall strip (a corner, a tee, a collinear
        continuation) or an opening (door swing, window bundle). Furniture, counters, wardrobes and beds drawn
        with wall-like spacing stand free: neither end abuts anything. Such a pair up to CASEWORK_MAX long is
        demoted to plausible (offered as an optional suggestion, never published as a wall). Thickness plays no
        part, so thin partitions that join the network are kept, and so is any pair touching an opening.
        Side contact does not count as a junction: a strip lining another along its length (a wardrobe front
        against a wall face) touches its middle too, while a corner or tee overlaps only an end, by at most the
        other wall's thickness. A wall pier between two windows is joined by continuity: an elongated strip
        (length >= 2 x width) with a parallel strip of similar width on the same line within an aperture's width
        (CASEWORK_GAP) is part of a wall run interrupted by openings."""
        strips = [p.strip for p in acc]
        tree = STRtree(strips) if strips else None
        conn = [c for c in self.connectors if c.is_valid]
        conn_index = STRtree(conn)
        # Names as supporting evidence only: when the drawing's own naming is consistent (most accepted wall
        # length lies on wall-named layers or blocks), a pair whose two faces are both named as something else
        # (furniture, plumbing, stair, door or window parts) is casework. Drawings on layer 0 or generic layers
        # are not consistent and stay geometry-only.
        names = [(self.names(self.segs[p.s].entity), self.names(self.segs[p.t].entity)) for p in acc]
        total = sum(p.hi - p.lo for p in acc) or 1.0
        consistent = sum(p.hi - p.lo for p, (a, b) in zip(acc, names) if "wall" in a | b) >= 0.5 * total
        demoted = named = 0
        for k, p in enumerate(acc):
            a, b = names[k]
            if consistent and a and b and not (a | b) & {"wall", "column", "beam", "structure"}:
                p.status, p.casework = "plausible", "named"
                named += 1
                continue
            length = p.hi - p.lo
            if length > CASEWORK_MAX:
                continue
            s = self.segs[p.s]
            ux, uy, vx, vy = _frame(s)
            side = 1 if _uv(s, self.segs[p.t].a)[1] > 0 else -1
            at = lambda u, v: (s.a[0] + ux * u + vx * v, s.a[1] + uy * u + vy * v)
            band = lambda u0, u1, v0=0.0, v1=1.0: Polygon([at(u0, side * p.width * v0), at(u1, side * p.width * v0),
                                                          at(u1, side * p.width * v1), at(u0, side * p.width * v1)])
            e, inner = CASEWORK_END, min(0.3 * length, WMAX)
            mid = band(p.lo + 0.3 * length, p.hi - 0.3 * length)
            ends = ((band(p.lo - e, p.lo + inner), band(p.lo - CASEWORK_GAP, p.lo, 0.25, 0.75)),
                    (band(p.hi - inner, p.hi + e), band(p.hi, p.hi + CASEWORK_GAP, 0.25, 0.75)))
            joined = False
            for end, ahead in ends:
                zone = end.buffer(30)
                hits = conn_index.query(zone, predicate="intersects")
                self.budget.spend(len(hits) + 1)
                if len(hits):
                    joined = True
                    break
                for j in tree.query(zone):
                    self.budget.spend()
                    if j != k and zone.intersects(strips[j]) and not mid.intersects(strips[j]):
                        joined = True
                        break
                if not joined and length >= 2 * p.width:
                    for j in tree.query(ahead):
                        self.budget.spend()
                        q = acc[j]
                        if (j != k and ahead.intersects(strips[j]) and _dangle(self.segs[q.s].angle, s.angle) <= ANGLE
                                and abs(q.width - p.width) <= 0.3 * max(q.width, p.width)):
                            joined = True
                            break
                if joined:
                    break
            if not joined:
                p.status, p.casework = "plausible", "free_standing"
                demoted += 1
        self.diag["caseworkPairs"] = {"freeStanding": demoted, "named": named, "namingConsistent": consistent}

    def names(self, i: int) -> frozenset:
        e = self.entities[i]
        return frozenset().union(*(named_roles(n) for n in (e.get("effectiveLayer") or "", e.get("authoredLayer") or "",
                                                            *(s["block"] for s in e["ref"]["insertPath"])) if n))

    def boundary_rings(self):
        """A double-line ring or frame (closed, or open like a sheet border broken by its title block) that encloses
        other wall mass of at least MIN_COMPONENT with no part of itself within BOUNDARY_CLEARANCE of it, and that
        carries no door or window and no room label between itself and that mass, is a sheet frame or a plot/compound
        boundary, not a building wall. It is demoted to plausible (offered as a suggestion, never published as a wall) and kept
        out of plan-view extents. A ring with any opening, or touching what it encloses, is left unchanged."""
        grown_of = [unary_union([p.strip.buffer(0.75 * p.width) for p in c]) for c in self.components]
        connectors = [c for c in self.connectors if c.is_valid]
        labels = [p for text, p in self.texts if semantic_label(text)]
        rings = []
        for k, g in enumerate(grown_of):
            self.budget.spend(len(grown_of) + len(connectors) + len(labels))
            polys = list(g.geoms) if g.geom_type == "MultiPolygon" else [g]
            big = max(polys, key=lambda q: q.area)
            if any(g.intersects(c) for c in connectors):
                continue
            hull = Polygon(big.exterior)
            if big.interiors:                       # closed ring
                hole = max((Polygon(r) for r in big.interiors), key=lambda q: q.area)
                if hole.area < 0.5 * hull.area:
                    continue
            else:                                   # open frame (e.g. a sheet border broken by the title block)
                hole = box(*g.bounds)
            core = hole.buffer(-BOUNDARY_CLEARANCE)
            # enclosed mass: inside the frame, with no part of the frame within the clearance of it
            inside = [j for j, o in enumerate(grown_of) if j != k and core.contains(o)
                      and not g.intersects(o.convex_hull.buffer(BOUNDARY_CLEARANCE))]
            if sum(p.hi - p.lo for j in inside for p in self.components[j]) < MIN_COMPONENT:
                continue
            # A building exterior has rooms between it and its partitions; a frame or plot wall does not: any
            # room label between the ring and the enclosed mass keeps the ring as a wall.
            enclosed = unary_union([grown_of[j] for j in inside]).convex_hull.buffer(500)
            if any(hole.contains(Point(p)) and not enclosed.contains(Point(p)) for p in labels):
                continue
            rings.append(k)
        for k in rings:
            for p in self.components[k]:
                p.status = "plausible"
                p.boundary = True
        self.components = [c for k, c in enumerate(self.components) if k not in set(rings)]
        self.diag["boundaryRings"] = len(rings)

    def require_building_context(self):
        """Keep the components corroborated by openings (drawn or detected) or an enclosed room label."""
        hinges = [Point(e["arcCenterWcs"]["x"] * self.f, e["arcCenterWcs"]["y"] * self.f)
                  for i, e in enumerate(self.entities)
                  if i not in self.excluded and e.get("arcCenterWcs") and self._door_arc(i)]
        labels = [Point(p) for text, p in self.texts if semantic_label(text)]
        witnesses = STRtree(hinges + labels)
        kept = []
        for component in self.components:
            self.budget.spend(len(component))
            shape = unary_union([p.strip.buffer(0.75 * p.width) for p in component])
            within = witnesses.query(shape.buffer(200), predicate="intersects")
            enclosed = witnesses.query(shape.convex_hull, predicate="intersects")
            if (any(i < len(hinges) for i in within) or any(i >= len(hinges) for i in enclosed)
                    or any(shape.intersects(door) for door in self.hint_door_boxes)):
                kept.append(component)
            else:
                for pair in component:
                    pair.status = "plausible"
                    pair.boundary = True
        self.components = kept

    # ---- 3. roles per entity ---------------------------------------------------------------------------------
    def assign_walls(self):
        covered: dict[int, list] = defaultdict(list)
        plausible: dict[int, float] = defaultdict(float)
        for p in self.pairs:
            s, t = self.segs[p.s], self.segs[p.t]
            ua = _uv(s, t.a)[0]   # t measured from its own start point, along the shared direction
            t_lo, t_hi = sorted((abs(p.lo - ua), abs(p.hi - ua)))
            for seg_idx, lo, hi in ((p.s, p.lo, p.hi), (p.t, t_lo, t_hi)):
                if p.status == "accepted":
                    covered[seg_idx].append((lo, hi))
                elif p.status == "plausible":
                    plausible[self.segs[seg_idx].entity] += hi - lo
        per_entity_len, per_entity_cov = defaultdict(float), defaultdict(float)
        for k, s in enumerate(self.segs):
            per_entity_len[s.entity] += s.length
            per_entity_cov[s.entity] += sum(hi - lo for lo, hi in _merge(covered.get(k, [])))
        for i, total in per_entity_len.items():
            if i in self.role:
                continue
            if per_entity_cov[i] >= 0.9 * total:
                self.set(i, "wall", "accepted", "paired_wall_faces")
            elif plausible[i] >= 0.5 * total:
                self.set(i, None, "plausible", "paired_faces_off_mode_or_isolated")
        # End caps: short segments joining two accepted faces of the same strip end.
        self.mass = unary_union([p.strip for comp in self.components for p in comp]) if self.components else Polygon()
        edge = self.mass.buffer(25)
        for k, s in enumerate(self.segs):
            if s.entity in self.role or s.length > WMAX + 30:
                continue
            if edge.covers(s.line) and per_entity_len[s.entity] <= WMAX + 30:
                self.set(s.entity, "wall", "accepted", "wall_end_cap")

    def assign_patterns(self):
        """Stairs: >= 4 parallel, equal-length lines at a regular 180-350 mm pitch."""
        groups = defaultdict(set)
        for p in self.pairs:
            if p.status == "pattern" and 180 <= p.width <= 350:
                groups[round(p.width / 20)].update((p.s, p.t))
        for members in groups.values():
            lengths = [self.segs[k].length for k in members]
            if len(members) >= 4 and 600 <= min(lengths) and max(lengths) <= 1.15 * min(lengths) <= 2300:
                for k in members:
                    if self.segs[k].entity not in self.role:
                        self.set(self.segs[k].entity, "stair", "accepted", "regular_tread_pattern")
        for p in self.pairs:
            if p.status == "pattern":
                for k in (p.s, p.t):
                    if self.segs[k].entity not in self.role:
                        self.set(self.segs[k].entity, None, "rejected", "repeated_line_pattern")

    def assign_openings(self):
        near_mass = self.mass.buffer(350) if not self.mass.is_empty else None
        segment_index = STRtree([segment.line for segment in self.segs])
        for i in self.arcs:
            if i in self.role or not self._door_arc(i):
                continue
            c = self.entities[i]["arcCenterWcs"]
            hinge = Point(c["x"] * self.f, c["y"] * self.f)
            if near_mass is not None and near_mass.covers(hinge):
                self.set(i, "door", "accepted", "swing_hinged_on_wall")
                ring = self.pts(self.entities[i])[0]
                r = math.dist((hinge.x, hinge.y), ring[0])
                for index in segment_index.query(hinge.buffer(40)):
                    self.budget.spend()
                    s = self.segs[index]
                    if (abs(s.length - r) <= 0.15 * r
                            and any(math.dist(a, hinge.coords[0]) <= 40
                                    and min(math.dist(b, ring[0]), math.dist(b, ring[-1])) <= 65
                                    for a, b in ((s.a, s.b), (s.b, s.a)))
                            and self.role.get(s.entity) not in ("wall", "window")):
                        self.set(s.entity, "door", "accepted", "door_leaf")
            else:
                self.set(i, None, "ambiguous", "door_sized_arc_away_from_walls")
        # Windows: glazing bundles with at least one jamb on the wall mass.
        jamb = self.mass.buffer(150) if not self.mass.is_empty else None
        for members, hull in self.bundles:
            lines = [self.segs[k] for k in sorted(members)]
            on_wall = jamb is not None and any(jamb.covers(Point(p)) for s in lines for p in (s.a, s.b))
            if on_wall:
                longest = max(lines, key=lambda segment: segment.length)
                self.windows.append((longest.a, longest.b, tuple(sorted({s.entity for s in lines}))))
            for s in lines:
                if on_wall or s.entity not in self.role or self.klass.get(s.entity) == "plausible":
                    self.set(s.entity, "window", "accepted" if on_wall else "plausible", "glazing_bundle")
        # Glazing lines drawn inside a wall whose faces run past them.
        inside = self.mass.buffer(-5) if not self.mass.is_empty else None
        for k in self.glazing_inside:
            s = self.segs[k]
            if s.entity not in self.role and inside is not None and inside.covers(s.line):
                self.set(s.entity, "window", "plausible", "glazing_line_inside_wall")
        # Window symbols confirmed only when they sit on the wall line.
        for key, members in self.symbols.items():
            if self.role.get(members[0]) == "window":
                xs = [p for i in members for r in self.pts(self.entities[i]) for p in r]
                hull = box(min(p[0] for p in xs), min(p[1] for p in xs), max(p[0] for p in xs), max(p[1] for p in xs))
                ok = near_mass is not None and hull.intersects(self.mass.buffer(30))
                if ok:
                    a, b = max(((a, b) for i in members for ring in self.pts(self.entities[i])
                                for a, b in zip(ring, ring[1:])), key=lambda ab: math.dist(*ab), default=(None, None))
                    if a is not None and math.dist(a, b) >= 350:
                        self.windows.append((a, b, tuple(members)))
                for i in members:
                    self.set(i, "window" if ok else None, "accepted" if ok else "ambiguous", "window_symbol_on_wall" if ok
                             else "window_like_symbol_off_wall")

    def assign_columns(self):
        touch = self.mass.buffer(40) if not self.mass.is_empty else None
        hatches = [Polygon(r) for i, e in enumerate(self.entities) if e["kind"] == "hatch" for r in self.pts(e) if len(r) >= 4]
        hatch_tree = STRtree(hatches) if hatches else None
        for i, e in enumerate(self.entities):
            if e["space"]["kind"] != "model" or e["kind"] not in ("path", "hatch"):
                continue
            if i in self.role and self.role[i] != "column":
                continue
            rings = [r for r in self.pts(e) if len(r) >= 4 and r[0] == r[-1]]
            if not rings:
                continue
            poly = Polygon(rings[0])
            if not poly.is_valid or poly.area <= 0:
                continue
            x0, y0, x1, y1 = poly.bounds
            big, small = max(x1 - x0, y1 - y0), min(x1 - x0, y1 - y0)
            if not (150 <= small and big <= 800 and big / small <= 2.5):
                continue
            filled = e["kind"] == "hatch" or (hatch_tree is not None and any(
                hatches[j].intersection(poly).area >= 0.6 * poly.area for j in hatch_tree.query(poly)))
            on_wall = touch is not None and touch.intersects(poly)
            if filled or on_wall:
                self.set(i, "column", "accepted" if filled and on_wall or (filled and big <= 650) else "plausible",
                         "filled_footprint" if filled else "footprint_on_wall")
            elif i in self.role:
                self.set(i, None, "ambiguous", "column_like_symbol_unsupported")

    def assign_hatches(self):
        if self.mass.is_empty:
            return
        grown = self.mass.buffer(30)
        for i, e in enumerate(self.entities):
            if i in self.role or e["kind"] != "hatch" or e["space"]["kind"] != "model":
                continue
            rings = [Polygon(r) for r in self.pts(e) if len(r) >= 4]
            area = sum(p.area for p in rings if p.is_valid)
            inside = sum(p.intersection(grown).area for p in rings if p.is_valid)
            if area and inside >= 0.8 * area:
                self.set(i, "wall", "accepted", "hatch_within_wall_mass")
            elif area:
                self.set(i, "decoration", "rejected", "hatch_outside_wall_mass")

    # ---- 4. views (C4) ---------------------------------------------------------------------------------------
    def views(self) -> list[dict]:
        """Plan views from wall-mass components.

        Large components (>= 25% of the largest) are linked only when within 400 mm: separate drawings on one
        sheet stay apart even when placed close together. Smaller pieces then join the nearest view within 2 m.
        Each title-like text (no room label) belongs to its nearest view.
        Room labels support a plan but are not required: a drawing without text (or in an unknown language)
        is a plan when its walls run in two directions and it carries door swings, a plan-only symbol.
        """
        comps = [(unary_union([p.strip for p in comp]), sum(p.hi - p.lo for p in comp) / 2, comp) for comp in self.components]
        if not comps:
            return []
        largest = max(c[1] for c in comps)
        big = [i for i, c in enumerate(comps) if c[1] >= 0.25 * largest]
        parent = {i: i for i in range(len(comps))}

        def find(x):
            while parent[x] != x:
                parent[x] = parent[parent[x]]; x = parent[x]
            return x
        frames = [box(*c[0].bounds) for c in comps]
        for a in big:     # pieces of one drawing: overlapping extents, or nearly touching
            self.budget.spend(len(big))
            for b in big:
                if a < b and (frames[a].buffer(100).intersects(frames[b]) or comps[a][0].distance(comps[b][0]) <= 400):
                    parent[find(a)] = find(b)
        for i in range(len(comps)):
            if i in big:
                continue
            self.budget.spend(len(big))
            near = min(((frames[j].distance(comps[i][0].centroid), j) for j in big), default=(1e18, None))
            if near[1] is not None and near[0] <= 500:
                parent[find(i)] = find(near[1])
        clusters = defaultdict(list)
        for i in range(len(comps)):
            clusters[find(i)].append(i)
        doors = [Point(x, y) for x, y in sorted({
            (round(self.entities[i]["arcCenterWcs"]["x"] * self.f / 50) * 50,
             round(self.entities[i]["arcCenterWcs"]["y"] * self.f / 50) * 50)
            for i, role in self.role.items()
            if role == "door" and self.entities[i].get("arcCenterWcs")
        })]
        labels = [p for text, p in self.texts if semantic_label(text)]
        views = []
        for members in clusters.values():
            self.budget.spend(len(doors) + len(labels) + len(members))
            geom = unary_union([comps[i][0] for i in members])
            pairs = [p for i in members for p in comps[i][2]]
            dirs = defaultdict(float)
            for p in pairs:
                dirs[round(math.degrees(self.segs[p.s].angle) / 10) % 18] += p.hi - p.lo
            top = sorted(dirs.values(), reverse=True)
            area = box(*geom.bounds).buffer(300)
            view = {"bounds": list(geom.bounds), "wallM": round(sum(c[1] for i in members for c in [comps[i]]) / 1000, 1),
                    "labels": sum(area.covers(Point(p)) for p in labels),
                    "doors": max(sum(area.covers(d) for d in doors), sum(area.covers(d) for d in self.hint_doors)),
                    "twoDirections": len(top) > 1 and top[1] >= 0.15 * sum(top), "groundFloorTitle": False}
            # As qualified in the experiment (CAD_SEMANTIC_COMPLETION_REPORT.md P3): room labels, or
            # labels with door swings, mark a plan; door swings alone do so without any label.
            view["plan"] = (view["twoDirections"] and view["wallM"] >= 8
                            and (view["labels"] >= 2 or (view["labels"] >= 1 and view["doors"] >= 2)
                                 or view["doors"] >= LABEL_FREE_DOORS))
            view["score"] = round(3 * view["labels"] + view["doors"] + view["wallM"] / 5, 2)
            views.append(view)
        for text, p in self.texts:
            if semantic_label(text) or not re.search(r"\bground\b|\bg\.?\s?f\.?\b|\bgf\b|\bplanta baja\b", text.lower()):
                continue
            self.budget.spend(len(views))
            near = min(views, key=lambda v: box(*v["bounds"]).distance(Point(p)))
            if box(*near["bounds"]).distance(Point(p)) <= 6000:
                near["groundFloorTitle"] = True
        self.all_views = [v for v in views if v["wallM"] >= 3]
        return sorted((v for v in views if v["plan"]), key=lambda v: -v["score"])

    def region(self) -> dict:
        plans = self.views()
        if not plans:
            return {"decision": "none", "candidates": []}
        best = max(v["score"] for v in plans)
        # Comparable plans compete; a ground-floor title only orders them (single-floor scope), never selects alone.
        competing = sorted((v for v in plans if v["score"] >= 0.5 * best), key=lambda v: (-v["groundFloorTitle"], -v["score"]))
        decision = "automatic" if len(competing) == 1 else "confirm"
        if decision == "confirm":   # a confirmation offers every valid plan view, the comparable ones first
            competing += sorted((v for v in plans if v not in competing), key=lambda v: -v["score"])
        cands = []
        for v in competing:   # 1 m margin, but never more than 45% of the gap to another drawing on the sheet
            self.budget.spend(len(self.all_views))
            others = [box(*o["bounds"]) for o in self.all_views if o is not v and o["bounds"] != v["bounds"]]
            gap = min((box(*v["bounds"]).distance(o) for o in others), default=1e18)
            margin = max(100.0, min(1000.0, 0.45 * gap))
            cands.append([v["bounds"][0] - margin, v["bounds"][1] - margin, v["bounds"][2] + margin, v["bounds"][3] + margin])
        return {"decision": decision, "candidates": cands, "views": plans,
                "competing": len([v for v in plans if v["score"] >= 0.5 * best])}

    # ---- run ------------------------------------------------------------------------------------------------------
    def run(self) -> dict:
        self.context()
        self.segments()
        self.face_pairs()
        self.wall_mass()
        self.assign_walls()
        self.assign_patterns()
        self.assign_openings()
        self.assign_columns()
        self.assign_hatches()
        region = self.region()
        counts = defaultdict(int)
        for i in self.role:
            counts[f"{self.role[i]}:{self.klass[i]}"] += 1
        self.diag["roles"] = dict(sorted(counts.items()))
        return region
