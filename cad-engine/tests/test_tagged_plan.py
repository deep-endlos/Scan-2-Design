"""Layer-zero threshold, jamb and glazing evidence without vision."""
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import ezdxf
from shapely import box

from cad_engine.extraction.integration_v3 import _matches_room_dimensions
from cad_engine.extraction.model import Budget
from cad_engine.extraction.tagged_plan import Rail, Strip, _clean_junctions, _windows, _continue_returns, _gate, _perimeter, tagged_graph
from cad_engine.ingest import read_dxf
from cad_engine.ingest.normalization import normalize_drawing
from cad_engine.publication_v3 import extract_publication
from test_ingest_fixtures import request_for


class TaggedDrawing(unittest.TestCase):
    def test_untagged_jambs_and_glazing_with_repeated_faces(self):
        from cad_engine.extraction.paired_plan import paired_graph
        doc = ezdxf.new("R2010", units=4)
        m = doc.modelspace()
        for x in range(0, 21001, 3000):
            for dx in [0, 120]:
                m.add_line((x+dx, 0), (x+dx, 6120))
        for y in (0, 120, 3000, 3120, 6000, 6120):
            if y == 120:
                m.add_line((1050, y), (21120, y))
            else:
                m.add_line((0, y), (21120, y))
        m.add_line((1050, 0), (1050, 120))
        for x in (3800, 5200):
            m.add_line((x, 6000), (x, 6120))
        m.add_line((3800, 6060), (5200, 6060))
        for i, label in enumerate(["Bath", "Kitchen", "Store", "Bed RM."]):
            m.add_text(label, dxfattribs={"insert": (1000+i*3000, 1500), "height": 100})
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/"plan.dxf"
            doc.saveas(path)
            request = request_for(path, "AC1024", "extract")
            from cad_engine.extraction.integration_v3 import qualify_drawing
            evidence = qualify_drawing(read_dxf(path, request), request).evidence
            hosts, _ = paired_graph(evidence, Budget())
            self.assertEqual(sorted(o.kind for h in hosts for o in h.openings), ["opening", "window"])
            self.assertIsNone(paired_graph(evidence, Budget(1)))

    def drawing(self, *, gap=True, glass=True, shift=0, duplicate=False, partial=False):
        doc = ezdxf.new("R2010", units=4)
        m = doc.modelspace()

        def line(x, y, u, v):
            m.add_line((x+shift, y), (u+shift, v))

        for x in (0, 200, 4800, 5000):
            line(x, 0, x, 2000 if partial and x == 200 else 4000)
        for y in (0, 3800, 4000):
            line(0, y, 5000, y)
        line(1100 if gap else 0, 200, 5000, 200)
        line(1100, 0, 1100, 200)
        for x in (1500, 2700):
            line(x, 3800, x, 4000)
        if glass:
            line(1500, 3900, 2700, 3900)
        for name, x, y in [("W1", 2100, 4200), ("D", 600, 100), ("Kitchen", 2400, 2000)]:
            m.add_text(name, dxfattribs={"insert": (x+shift, y), "height": 120})
        if duplicate:
            m.add_text("D2", dxfattribs={"insert": (700+shift, 100), "height": 120})
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "plan.dxf"
            doc.saveas(path)
            request = request_for(path, "AC1024", "extract")
            return read_dxf(path, request), request

    def test_confirming_units_preserves_layer_zero_geometry(self):
        drawing, request = self.drawing(shift=-125000)
        declared = extract_publication(drawing, request, 0)
        drawing["records"]["insunits"] = 0
        request["overrides"] = {"unit": "mm"}
        confirmed = extract_publication(drawing, request, 0)
        self.assertEqual(confirmed["status"], "ok")
        self.assertEqual(confirmed["draft"], declared["draft"])
        self.assertEqual(confirmed["trace"]["selected"]["unitEvidence"], "user")

    def test_translated_measured_plan_preserves_lineage(self):
        for offset in (0, -125000):
            drawing, request = self.drawing(shift=offset)
            publication = extract_publication(drawing, request, 0)
            self.assertEqual(publication["status"], "ok")
            level = publication["draft"]["level"]
            self.assertEqual(len(level["walls"]), 4)
            self.assertEqual([room["type"] for room in level["rooms"]], ["kitchen"])
            spans = sorted((item["kind"], item["widthMm"]) for item in level["openings"])
            self.assertEqual(spans, [("door", 900), ("window", 1200)])
            self.assertTrue(all(item["vertical"]["status"] == "unknown" for item in level["openings"]))
            self.assertEqual(min(n["x"] for n in level["nodes"]), offset+100)
            self.assertEqual(len(publication["trace"]["openingAssociations"]), 2)
            self.assertNotIn("vision", publication["trace"])

    def test_partial_inner_face_closes_perimeter_and_preserves_estimate(self):
        drawing, request = self.drawing(shift=50000, partial=True)
        publication = extract_publication(drawing, request, 0)
        self.assertEqual(publication["status"], "ok")
        level = publication["draft"]["level"]
        self.assertEqual(len(level["rooms"]), 1)
        self.assertEqual(len(level["walls"]), 4)
        trace = publication["trace"]
        nominal = [x for x in trace["elements"] if x.get("thicknessBasis") == "nominal"]
        self.assertEqual(len(nominal), 1)
        self.assertIn(nominal[0]["id"], level["rooms"][0]["boundaryWallIds"])
        self.assertEqual(len([x for x in trace["unresolved"] if x["code"] == "REVIEW_INFERRED_WALL"]), 1)

    def test_ambiguous_room_anchor_needs_matching_feet_and_inches(self):
        label = "Room 4'-0''X3'-0''"
        room = box(120, 250, 1084, 1469)
        self.assertTrue(_matches_room_dimensions(room, label))
        self.assertFalse(_matches_room_dimensions(room, 'Room'))
        self.assertFalse(_matches_room_dimensions(box(0, 0, 3000, 4000), label))

    def test_unmatched_tag_keeps_supported_room(self):
        drawing, request = self.drawing(duplicate=True)
        publication = extract_publication(drawing, request, 0)
        self.assertEqual(publication["status"], "ok")
        self.assertEqual(len(publication["draft"]["level"]["rooms"]), 1)
        issues = publication["trace"]["unresolved"]
        self.assertTrue(any(i["code"] == "REVIEW_OPENING_TAG" and "pointMm" in i for i in issues))

    def test_tags_alone_do_not_create_geometry(self):
        for options in ({"gap": False}, {"glass": False}, {"duplicate": True}):
            drawing, _ = self.drawing(**options)
            self.assertIsNone(tagged_graph(normalize_drawing(drawing, {}), Budget()), options)


class WallContinuations(unittest.TestCase):
    def outline(self, rotate=False):
        h, v = (1, 0) if rotate else (0, 1)
        strips = [Strip(v, 100, 0, 2000, [], 200), Strip(v, 4900, 200, 3800, [], 200),
                  Strip(h, 100, 2200, 4800, [], 200), Strip(h, 3900, 1200, 4800, [], 200)]
        rails = [Rail(v, x, 0, 4000, [x]) for x in (0, 5000)]
        rails.extend(Rail(h, y, 0, 5000, [y]) for y in (0, 4000))
        return strips, rails

    def test_four_supported_outer_faces_and_gate(self):
        for rotate in (False, True):
            strips, rails = self.outline(rotate)
            edges = _perimeter(strips, rails)
            self.assertEqual([s.inferred for s in strips],
                             [[(2000, 3900)], [], [(100, 2200)], [(100, 1200)]])
            tag = SimpleNamespace(anchor_mm=(200, 1000) if rotate else (1000, 200))
            self.assertFalse(_gate(edges, strips, rails, tag))  # label alone
            rails.append(Rail(strips[2].dim, 50, 200, 2200, ["threshold"]))
            self.assertFalse(_gate(edges, strips, rails, tag))  # no return
            strips.append(Strip(strips[0].dim, 2300, 0, 2000, [], 200))
            self.assertTrue(_gate(edges, strips, rails, tag))
            self.assertEqual(strips[2].cuts[0][:3], (200, 2200, "opening"))

    def test_disconnected_schedule_ignored_but_keep_standalone_wall(self):
        wall = Strip(0, 2000, 0, 3000, [], 150)
        strips = [Strip(0, pos, 100, 1800, [], 200) for pos in (0, 200)] + [wall]
        _clean_junctions(strips, [])
        self.assertEqual(strips, [wall])

    def test_schedule_row_needs_three_rules_and_multiple_detached_cells(self):
        cells = [Strip(0, 300, x, x+1200, [], 200) for x in (0, 2200)]
        rails = [Rail(0, y, 0, 3400, []) for y in (0, 200, 400)]
        _clean_junctions(cells, rails[1:])
        self.assertEqual(len(cells), 2)
        _clean_junctions(cells, rails)
        self.assertEqual(cells, [])

    def test_thickness_change_needs_a_continuous_outer_face(self):
        left = Strip(0, 1900, 0, 900, [], 200)
        right = Strip(0, 1925, 1100, 2600, [], 150)
        cross = Strip(1, 1000, 0, 1800, [], 200)
        rails = [Rail(1, 900, 0, 1800, [])]
        _clean_junctions([left, right, cross], rails)
        self.assertEqual(cross.hi, 1800)
        rails.append(Rail(0, 2000, 0, 2600, []))
        _clean_junctions([left, right, cross], rails)
        self.assertEqual((left.hi, right.lo, cross.hi), (1000, 1000, 1900))
        self.assertTrue(cross.inferred and right.inferred)

    def test_window_against_longer_countertop_needs_authored_jamb(self):
        tag = SimpleNamespace(anchor_mm=(500, 100))
        a, b = Rail(1, 100, 0, 200, []), Rail(1, 900, 0, 200, [])
        rails = [a, Rail(1, 900, 0, 700, []), Rail(0, 100, 100, 900, [])]
        self.assertFalse(_windows(rails, [("window", tag)])[0])
        self.assertTrue(_windows(rails, [("window", tag)], [a,b])[0])
        self.assertFalse(_windows(rails[:2], [("window", tag)], [a,b])[0])

    def test_broken_or_ambiguous_outline_is_not_closed(self):
        for case in ("gap", "short", "duplicate"):
            strips, rails = self.outline()
            if case == "gap":
                rails[-1].hi -= 120
            elif case == "short":
                strips[0].hi = 800
            else:
                strips.append(Strip(1, 100, 2500, 3800, [], 200))
            self.assertFalse(_perimeter(strips, rails))
            self.assertFalse(any(s.inferred for s in strips))

    def test_stair_return_requires_a_drawn_cap_and_both_wall_ends(self):
        strips, _ = self.outline()
        cross = Strip(0, 1900, 2200, 4800, [], 200)
        strips.append(cross)
        rails = [Rail(0, 2000, 0, 1050, ["a"]), Rail(0, 2000, 1100, 3500, ["b"])]
        cap = SimpleNamespace(paths_mm=[SimpleNamespace(points_mm=(
            (1050, 1800), (1050, 2050), (1100, 2050), (1100, 1800)))])
        _continue_returns(strips, rails, [cap])
        self.assertFalse(cross.inferred)
        strips.append(Strip(1, 2100, 0, 2000, [], 200))
        _continue_returns(strips, rails, [])
        self.assertFalse(cross.inferred)
        _continue_returns(strips, rails, [cap])
        self.assertEqual(cross.inferred, [(100, 2200)])
        self.assertIn(cap, cross.rows)

    def test_interrupted_face_does_not_bridge_a_door_sized_gap(self):
        strips, _ = self.outline()
        cross = Strip(0, 1900, 2100, 4800, [], 200)
        strips.extend([cross, Strip(1, 2100, 0, 2000, [], 200)])
        rails = [Rail(0, 2000, 0, 900, ["a"]), Rail(0, 2000, 1700, 3500, ["b"])]
        _continue_returns(strips, rails, [])
        self.assertFalse(cross.inferred)
        rails[0].hi = 1700
        _continue_returns(strips, rails, [])
        self.assertEqual(cross.lo, 100)
