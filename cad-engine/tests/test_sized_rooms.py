"""No source files or external models needed."""
import tempfile
import unittest
from pathlib import Path

import ezdxf

from cad_engine.ingest import read_dxf
from cad_engine.publication_v3 import extract_publication
from cad_engine.extraction.sized_rooms import dimensions
from test_ingest_fixtures import request_for


class MeasuredRooms(unittest.TestCase):
    def plan(self, label, *, gap=900, omit_top=False, swing=False, glass=False):
        doc = ezdxf.new("R2010", units=4)
        m = doc.modelspace()
        for x in (0, 150, 3198, 3348):
            m.add_line((x, 0), (x, 3957.6))
        for y in (0, 150):
            m.add_line((0, y), (1000, y))
            m.add_line((1000 + gap, y), (3348, y))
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
