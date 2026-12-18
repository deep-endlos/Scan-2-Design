"""No source files or external models needed."""
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import ezdxf

from cad_engine.ingest import read_dxf
from cad_engine.publication_v3 import extract_publication

from cad_engine.extraction.model import Budget
from cad_engine.extraction.sized_rooms import _arch_spans, _corner_partitions, _stair_returns, _side, dimensions
from cad_engine.extraction.tagged_plan import Rail, Strip
from test_ingest_fixtures import request_for


class MeasuredRooms(unittest.TestCase):
    def test_padded_labels_and_stepped_passage(self):
        doc = ezdxf.new("R2010", units=4)
        m = doc.modelspace()
        # Adjacent partitions have a common face and different thicknesses.
        for x in (0, 150, 4850, 5000):
            m.add_line((x, 0), (x, 6650))
        for y in (0, 150, 6500, 6650):
            m.add_line((0, y), (5000, y))
        for x, y, end in [(1350, 3470, 6650), (1470, 3350, 6650),
                          (2370, 3350, 6650), (2490, 3500, 6650)]:
            m.add_line((x, y), (x, end))
        for y, end in [(3350,1470), (3470,1350)]:
            m.add_line((150, y), (end, y))
        for y, start in [(3350,2370), (3500,2490)]:
            m.add_line((start, y), (4850, y))
        for name, size, x, y in [("LIVING HALL", "15'-5'' X 10'-6''", 500, 1800),
                                  ("BATH", "4'-0'' X 10'-0''", -150, 5200),
                                  ("KITCHEN", "7'-9'' X 9'-10''", 2200, 5100)]:
            m.add_mtext(f"          {name}\\P       {size}", dxfattribs={"insert": (x,y), "char_height": 80})
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "passage.dxf"
            doc.saveas(path)
            request = request_for(path, "AC1024", "extract")
            request["overrides"] = {"regionWcs": {"min": {"x": -500, "y": -500},
                                                  "max": {"x": 5500, "y": 7100}}}
            result = extract_publication(read_dxf(path, request), request, 0)
            level = result["draft"]["level"]
            self.assertCountEqual([r["type"] for r in level["rooms"]], ["living", "bathroom", "kitchen", None])
            self.assertEqual([(o["kind"], round(o["widthMm"])) for o in level["openings"]], [("opening", 900)])

    def plan(self, label, *, gap=900, omit_top=False, swing=False, glass=False, framed=False):
        doc = ezdxf.new("R2010", units=4)
        m = doc.modelspace()
        for x in (0, 150, 3198, 3348):
            m.add_line((x, 0), (x, 3957.6))
        for y in (0, 150):
            m.add_line((0, y), (1000, y))
            m.add_line((1000 + gap, y), (3348, y))
        if framed:
            for x in (1000, 1000+gap):
                m.add_line((x, 0), (x, 150))
            for y in (0, 150):
                m.add_line((1000, y), (1000+gap, y))
        if swing:
            m.add_arc((1000, 150), gap, 0, 90)
        if glass:
            for y in (50, 100):
                m.add_line((1000, y), (1000+gap, y))
        if not omit_top:
            for y in (3807.6, 3957.6):
                m.add_line((0, y), (3348, y))
        m.add_text(label, dxfattribs={"insert": (1100, 2200), "height": 100})
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "rectangle.dxf"
            doc.saveas(path)
            request = request_for(path, "AC1024", "extract")
            request["overrides"] = {"regionWcs": {"min": {"x": -300, "y": -300},
                                                  "max": {"x": 3600, "y": 4200}}}
            return extract_publication(read_dxf(path, request), request, 0)

    def test_gap_and_size_do_not_invent_a_door(self):
        result = self.plan("10'-0'' X 12'-0''")
        self.assertEqual(result["status"], "ok")
        level = result["draft"]["level"]
        self.assertEqual(len(level["rooms"]), 1)
        self.assertFalse(level["openings"])
        self.assertTrue(all(e["sourceRefs"] for e in result["trace"]["elements"] if e["kind"] == "wall"))
        codes = {i["code"] for i in result["trace"]["unresolved"]}
        self.assertTrue({"REVIEW_PARTIAL_PLAN", "REVIEW_INFERRED_WALL"} <= codes)
        self.assertNotIn("REVIEW_ROOM_SIZE", codes)

    def test_glazing_inside_continuous_faces_keeps_the_room_and_the_window(self):
        result = self.plan("10'-0'' X 12'-0''", glass=True, framed=True)
        level = result["draft"]["level"]
        self.assertEqual(len(level["rooms"]), 1)
        self.assertEqual([(o["kind"], o["widthMm"]) for o in level["openings"]], [("window", 900)])

    def test_symbols_only_support_existing_gaps(self):
        for options, expected in (({"swing": True}, ["door"]), ({"glass": True}, ["window"]),
                                  ({"swing": True, "glass": True}, [])):
            result = self.plan("10'-0'' X 12'-0''", **options)
            level = result["draft"]["level"]
            self.assertEqual([o["kind"] for o in level["openings"]], expected)
            self.assertTrue(all(o["vertical"]["status"] == "unknown" for o in level["openings"]))

    def test_missing_side_or_invalid_size_cannot_create_a_room(self):
        for result in (self.plan("12'-0'' X 10'-0''", omit_top=True),
                       self.plan("10'-0'' X 12'-0''", gap=1700), self.plan("15'-0'' X 12'-0''")):
            self.assertFalse(result.get("draft", {}).get("level", {}).get("rooms"))
        self.assertIsNone(dimensions("10'-12'' X 8'-0''"))


class MeasuredConnections(unittest.TestCase):
    def test_narrow_partition_needs_both_jamb_and_threshold(self):
        part = Strip(0, 100, 0, 250, [], 200)
        rails = [Rail(0, 0, 0, 1000, ["threshold"]), Rail(1, 250, 0, 200, ["jamb"])]
        for subset in (rails[:1], rails[1:]):
            self.assertIsNone(_side([part], 0, 1000, -100, 1100, subset, Budget()))
        result = _side([part], 0, 1000, -100, 1100, rails, Budget())
        self.assertEqual(result.inferred, [(250, 1000)])

    def test_arch_requires_selected_annotation_two_faces_and_jambs(self):
        def label(y):
            return SimpleNamespace(anchor_mm=(1600, y), semantic=SimpleNamespace(role="annotation"),
                                   source={"kind":"text","space":{"kind":"model"},"text":"ARCH."})
        evidence = SimpleNamespace(records=[label(2050), label(7200)],
                                   transform=SimpleNamespace(to_mm=lambda p: p),
                                   region=SimpleNamespace(bounds_wcs={"min":(0,0),"max":(4000,4000)}))
        walls = [Strip(0, 2000, 0, 1000, [], 200), Strip(0, 2000, 2400, 4000, [], 200)]
        rails = [Rail(0, y, 0, 4000, []) for y in (1900,2100)]
        rails.extend(Rail(1, x, 1900, 2100, []) for x in (1100,2300))
        result = _arch_spans(walls, evidence, rails, Budget())
        self.assertEqual(result[0].cuts[0][:3], (1100,2300,"opening"))
        self.assertFalse(_arch_spans(walls, evidence, rails[:-1], Budget()))
        evidence.records.pop(0)
        self.assertFalse(_arch_spans(walls, evidence, rails, Budget()))

    def test_corner_wc_needs_both_returns_inside_the_selected_option(self):
        wc = SimpleNamespace(anchor_mm=(500, 600), source={"kind":"text", "space":{"kind":"model"},
                                                          "text":"WC\n3'-0'' X 4'-0''"})
        region = {"min":(0,0),"max":(4500,4500)}
        evidence = SimpleNamespace(records=[wc], transform=SimpleNamespace(to_mm=lambda p:p),
                                   region=SimpleNamespace(bounds_wcs=region))
        room = [Strip(d,p,0,4000,[],200) for d in (1,0) for p in (0,4000)]
        rails = [Rail(1,x,100,1300,[]) for x in (1000,1150)]
        rails.extend(Rail(0,y,100,1000,[]) for y in (1300,1450))
        self.assertFalse(_corner_partitions([room],evidence,rails[:-1],Budget()))
        self.assertEqual(len(_corner_partitions([room],evidence,rails,Budget())),2)
        region["min"] = (0, 3200)
        self.assertFalse(_corner_partitions([room],evidence,rails,Budget()))

    def test_stair_treads_cannot_close_a_missing_side(self):
        arch = Strip(0, 4000, 1000, 3000, [], 200)
        sides = [Strip(1, x, 1000, 4000, [], 200) for x in (1000,3000)]
        rails = [Rail(0, y, 1100, 2900, []) for y in (500,1500,1750,2000,2250)]
        rails.append(Rail(0, 350, 900, 3100, []))
        rails.extend(Rail(1, x, 350, 3800, []) for x in (900,1100,2900,3100))
        self.assertFalse(_stair_returns([arch], sides, rails[:-1], Budget()))
        self.assertEqual([s.lo for s in sides], [1000,1000])
        end, = _stair_returns([arch], sides, rails, Budget())
        self.assertEqual((end.pos,end.width), (425,150))
        self.assertEqual([s.lo for s in sides], [425,425])
