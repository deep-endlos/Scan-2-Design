import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import ezdxf
import numpy as np

from cad_engine.cli import main
from cad_engine.extraction.model import Budget
from cad_engine.extraction.openings import detect_openings
from cad_engine.extraction.vision import Hints, VisionHint
from cad_engine.ingest import read_dxf
from cad_engine.ingest.normalization import CoordinateTransform, normalize_dxf
from cad_engine.vision import parse_hints
from cad_engine.vision.detector import Detector, nms, tile_starts
from cad_engine.vision.raster import MARGIN_PX, TILE, draw_page
from test_ingest_fixtures import request_for

REGION = {"min": {"x": -6000, "y": -6000}, "max": {"x": 15000, "y": 15000}}
DOOR_BOX = (-100.0, -100.0, 1000.0, 1000.0)


class HintTests(unittest.TestCase):
    def test_confident_hints_are_localized_and_must_cover_the_geometry(self):
        transform = CoordinateTransform("m", 1000.0, (10.0, 20.0))
        hints = Hints((VisionHint("door", 0.95, (10.0, 20.0, 11.0, 21.0)),
                       VisionHint("door", 0.5, (10.0, 20.0, 11.0, 21.0))), transform)
        door, = hints.items
        self.assertEqual(door.area.bounds, (-60.0, -60.0, 1060.0, 1060.0))
        from shapely import box
        self.assertIs(hints.covering("door", box(0, 0, 900, 900)), door)
        self.assertIsNone(hints.covering("door", box(0, 0, 1200, 900)))
        self.assertIsNone(hints.covering("window", box(0, 0, 900, 900)))

    def test_hints_need_a_resolved_unit(self):
        self.assertFalse(Hints((VisionHint("door", 0.99, (0, 0, 1, 1)),), None))


class SwingCorroborationTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "swing.dxf"
        doc = ezdxf.new("R2010", units=4)
        # An unnamed swing without a drawn leaf: drafting alone cannot tell it from a fixture arc.
        self.arc = doc.modelspace().add_arc((0, 0), 900, 0, 90).dxf.handle
        doc.saveas(self.path)
        request = request_for(self.path, "AC1024", "extract")
        request["overrides"]["regionWcs"] = REGION
        self.evidence = normalize_dxf(self.path, request)

    def detect(self, *hints):
        return detect_openings(self.evidence, Budget(), Hints(hints, self.evidence.transform))

    def test_unnamed_swing_without_leaf_needs_corroboration(self):
        result = self.detect()
        self.assertEqual(result.candidates, ())
        self.assertIn("MISSING_SWING_CORROBORATION", {issue.code for issue in result.issues})

    def test_confident_door_box_corroborates_the_authored_arc_only(self):
        door, = self.detect(VisionHint("door", 0.95, DOOR_BOX)).candidates
        self.assertEqual(door.kind, "door")
        self.assertEqual({ref["handle"] for ref in door.support.source_refs}, {self.arc})
        # Without a leaf either radial may be the closed one; association decides.
        self.assertEqual(set(door.terminal_axes), set(door.axes))

    def test_weak_misplaced_or_wrong_kind_hints_do_not_corroborate(self):
        for hint in (VisionHint("door", 0.79, DOOR_BOX), VisionHint("door", 0.99, (100.0, -100.0, 1000.0, 1000.0)),
                     VisionHint("window", 0.99, DOOR_BOX)):
            with self.subTest(hint=hint):
                self.assertEqual(self.detect(hint).candidates, ())


class RasterTests(unittest.TestCase):
    def drawing(self, units=4, size=10_000.0):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        path = Path(temp.name) / "page.dxf"
        doc = ezdxf.new("R2010", units=units)
        model = doc.modelspace()
        model.add_lwpolyline([(0, 0), (size, 0), (size, size), (0, size)], close=True)
        model.add_text("LIVING", dxfattribs={"insert": (size / 2, size / 2), "height": size / 20})
        doc.saveas(path)
        return read_dxf(path, request_for(path, "AC1024", "extract"))

    def test_page_scale_origin_and_linework(self):
        page = draw_page(self.drawing(), 1.0)
        k = page.px_per_unit
        self.assertAlmostEqual(k, 0.075)
        self.assertEqual(page.pixels.shape, (TILE, TILE, 3))
        self.assertEqual(page.origin_wcs, (-MARGIN_PX / k, 10_000 + MARGIN_PX / k))
        ink = page.pixels[:, :, 0] == 0
        self.assertTrue(ink[MARGIN_PX, MARGIN_PX + 300])          # top edge of the square
        self.assertTrue(ink[MARGIN_PX + 300, MARGIN_PX + 750])    # right edge at 750 px
        self.assertFalse(ink[MARGIN_PX + 300:MARGIN_PX + 450, MARGIN_PX + 300:MARGIN_PX + 450].any())  # text is not drawn
        self.assertEqual(page.box_wcs(MARGIN_PX, MARGIN_PX, MARGIN_PX + 750, MARGIN_PX + 750),
                         (0.0, 0.0, 10_000.0, 10_000.0))

    def test_pages_beyond_the_pixel_limit_are_not_drawn(self):
        self.assertIsNone(draw_page(self.drawing(units=6, size=100.0), 1000.0))

    def test_a_confirmed_region_crops_a_large_sheet(self):
        region = {"min": {"x": -5.0, "y": -5.0}, "max": {"x": 20.0, "y": 20.0}}
        page = draw_page(self.drawing(units=6, size=100.0), 1000.0, region)
        self.assertEqual(page.pixels.shape, (TILE, TILE, 3))
        self.assertEqual(page.origin_wcs, (-MARGIN_PX / 75, 20.0 + MARGIN_PX / 75))
        ink = page.pixels[:, :, 0] == 0
        self.assertTrue(ink[300, MARGIN_PX])                 # the square's left edge, inside the region
        self.assertLessEqual(ink[:, -1].sum(), 2)          # the far right edge is cut, not piled onto the border


class FakeSession:
    """Finds one door per tile at the tile's centre."""

    def __init__(self):
        self.calls = 0

    def run(self, _, feeds):
        self.calls += 1
        boxes = np.array([[[900.0, 900.0, 1000.0, 1000.0], [0.0, 0.0, 5.0, 5.0]]], dtype=np.float32)
        return np.array([[2, 1]]), boxes, np.array([[0.9, 0.2]], dtype=np.float32)


class DetectorTests(unittest.TestCase):
    def test_full_tiles_with_overlap(self):
        self.assertEqual(tile_starts(TILE), [0])
        self.assertEqual(tile_starts(3000), [0, 1080])
        self.assertEqual(tile_starts(3360), [0, 1440])

    def test_nms_keeps_the_best_of_overlapping_boxes(self):
        boxes = np.array([[0, 0, 10, 10], [1, 1, 10, 10], [20, 20, 30, 30]], dtype=float)
        self.assertEqual(nms(boxes, np.array([0.5, 0.9, 0.8]), 0.6), [1, 2])

    def test_tiles_map_back_to_wcs_and_drop_weak_boxes(self):
        from cad_engine.vision.raster import Page

        session = FakeSession()
        page = Page(np.full((TILE, 3000, 3), 255, np.uint8), 0.5, (100.0, 50.0))
        hints = Detector(session, "0" * 64).detect(page)
        self.assertEqual(session.calls, 2)
        self.assertEqual([(h.kind, h.score) for h in hints], [("door", 0.9), ("door", 0.9)])
        self.assertEqual(sorted(h.bounds_wcs for h in hints),
                         [(1900.0, -1950.0, 2100.0, -1750.0), (4060.0, -1950.0, 4260.0, -1750.0)])


class CliHintTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.source = self.root / "source.dxf"
        doc = ezdxf.new("R2010", units=4)
        doc.modelspace().add_arc((0, 0), 900, 0, 90)
        doc.saveas(self.source)
        self.request = request_for(self.source, "AC1024", "extract")
        (self.root / "request.json").write_text(json.dumps(self.request))

    def run_cli(self, *extra, output="reply.json"):
        return main(["extract", str(self.source), "--request", str(self.root / "request.json"),
                     "--output", str(self.root / output), *extra])

    def hints(self, **changes):
        value = {"operation": "detect", "status": "ok", "sourceSha256": self.request["context"]["artifact"]["sha256"],
                 "modelSha256": "a" * 64, "hints": [{"kind": "door", "score": 0.95, "boundsWcs": list(DOOR_BOX)}],
                 **changes}
        path = self.root / "hints.json"
        path.write_text(json.dumps(value))
        return str(path)

    def test_hints_for_another_artifact_are_rejected(self):
        self.assertEqual(self.run_cli("--v3", "--hints", self.hints(sourceSha256="b" * 64)), 2)
        self.assertEqual(json.loads((self.root / "reply.json").read_text())["error"], {"code": "INVALID_REQUEST"})

    def test_skipped_detection_leaves_extraction_unchanged(self):
        self.assertEqual(self.run_cli("--v3", output="plain.json"), 0)
        self.assertEqual(self.run_cli("--v3", "--hints", self.hints(status="skipped", hints=[])), 0)
        def timeless(value):
            if isinstance(value, dict):
                return {key: timeless(item) for key, item in value.items() if key != "elapsedMs"}
            return [timeless(item) for item in value] if isinstance(value, list) else value

        plain, hinted = (json.loads((self.root / name).read_text()) for name in ("plain.json", "reply.json"))
        self.assertEqual(timeless(plain), timeless(hinted))

    def test_option_combinations(self):
        with self.assertRaises(SystemExit):
            self.run_cli("--hints", self.hints())
        with self.assertRaises(SystemExit):
            self.run_cli("--v3", "--model", str(self.source))
        with self.assertRaises(SystemExit):
            main(["detect", str(self.source), "--request", str(self.root / "request.json"),
                  "--output", str(self.root / "hints-out.json")])

    def test_parse_hints_ignores_skipped_detection(self):
        self.assertEqual(parse_hints({"status": "skipped", "hints": []}), ())


if __name__ == "__main__":
    unittest.main()
