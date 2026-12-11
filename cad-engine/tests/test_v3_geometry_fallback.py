"""Exercise Candidate D through the verified V3 publication entry point."""

import tempfile
import unittest
from pathlib import Path

import ezdxf

from cad_engine.extraction.geometry_fallback import keep_glazing_clear
from cad_engine.extraction.model import Axis, Budget
from cad_engine.extraction.topology_v3 import Host, HostedOpening
from cad_engine.extraction.vision import VisionHint
from cad_engine.extraction.wall_opening_contract import Support
from cad_engine.ingest import read_dxf
from cad_engine.publication_v3 import extract_publication
from test_ingest_fixtures import request_for


def rectangle(model, x0, y0, x1, y1, layer="0"):
    model.add_lwpolyline([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], close=True, dxfattribs={"layer": layer})


class GeometryFallbackTests(unittest.TestCase):
    def publish(self, *, copies=1, door_count=3, overrides=None, labels=(), hints=()):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "recognition.dxf"
            drawing = ezdxf.new("R2010", units=4)
            drawing.layers.new("PLOT-BOUNDARY")
            drawing.layers.new("FURNITURE")
            model = drawing.modelspace()
            for i in range(copies):
                x = i * 20_000
                rectangle(model, x, 0, x + 6800, 5000)
                rectangle(model, x + 200, 200, x + 6600, 4800)
                for station in (700, 2800, 5000)[:door_count]:
                    model.add_arc((x + station, 200), 800, 0, 90)
                rectangle(model, x - 2000, -2000, x + 9000, 7000, "PLOT-BOUNDARY")
                rectangle(model, x - 1800, -1800, x + 8800, 6800, "PLOT-BOUNDARY")
                rectangle(model, x + 600, 1500, x + 1700, 2000, "FURNITURE")
                rectangle(model, x + 750, 1650, x + 1550, 1850, "FURNITURE")
                for k, label in enumerate(labels):
                    model.add_text(label, dxfattribs={"insert": (x + 2500 + 1500 * k, 3000), "height": 200})
            drawing.saveas(file)
            request = request_for(file, "AC1024", "extract")
            if overrides:
                request["overrides"] = overrides
            return extract_publication(read_dxf(file, request), request, 0, hints=hints)

    def test_layer_zero_plan_publishes_only_the_building_with_geometry_lineage(self):
        output = self.publish()
        self.assertEqual(output["status"], "ok")
        self.assertEqual(output["trace"]["strategy"], "geometry")
        level = output["draft"]["level"]
        self.assertEqual(len(level["walls"]), 4)
        self.assertTrue(all(0 <= p["x"] <= 6800 and 0 <= p["y"] <= 5000 for p in level["nodes"]))
        walls = [item for item in output["trace"]["elements"] if item["kind"] == "wall"]
        self.assertTrue(all(item["origin"] == "geometry" and item["sourceRefs"] for item in walls))
        self.assertTrue(any(issue["code"] == "REVIEW_NON_BUILDING_GEOMETRY" and issue["state"] == "warning"
                            for issue in output["trace"]["unresolved"]))

    def test_insufficient_distinct_swings_leave_existing_review(self):
        output = self.publish(door_count=2)
        self.assertEqual(output["status"], "review_required")
        self.assertIn("AMBIGUOUS_ROLE", output["reasons"])
        self.assertEqual(output["reviewEvidence"]["strategy"], "step1")

    def test_room_labels_mark_a_plan_without_three_swings(self):
        for doors, labels in ((0, ("BEDROOM", "KITCHEN")), (2, ("BEDROOM",))):
            with self.subTest(doors=doors, labels=labels):
                output = self.publish(door_count=doors, labels=labels)
                self.assertEqual(output["status"], "ok")
                self.assertEqual(output["trace"]["strategy"], "geometry")
        output = self.publish(door_count=1, labels=("BEDROOM",))
        self.assertEqual(output["status"], "review_required")
        self.assertIn("AMBIGUOUS_ROLE", output["reasons"])

    def test_confident_detector_doors_stand_in_for_swings_in_the_plan_test(self):
        boxes = [VisionHint("door", 0.9, (x, 300.0, x + 800.0, 1100.0)) for x in (700.0, 2800.0, 5000.0)]
        output = self.publish(door_count=0, hints=tuple(boxes))
        self.assertEqual(output["status"], "ok")
        self.assertEqual(output["trace"]["strategy"], "geometry")
        # Weak boxes, or boxes that only repeat drawn swings, add nothing.
        weak = tuple(VisionHint("door", 0.7, hint.bounds_wcs) for hint in boxes)
        self.assertEqual(self.publish(door_count=0, hints=weak)["status"], "review_required")
        self.assertEqual(self.publish(door_count=2, hints=tuple(boxes[:2]))["status"], "review_required")

    def test_rejected_assisted_draft_returns_to_review(self):
        output = self.publish(overrides={"manualLayerReview": True})
        self.assertEqual(output["status"], "review_required")
        self.assertIn("AMBIGUOUS_ROLE", output["reasons"])
        self.assertIn("PLOT-BOUNDARY", {layer["name"] for layer in output["inspection"]["layers"]})

    def test_explicit_region_resolves_competing_geometry_plans(self):
        output = self.publish(copies=2)
        self.assertEqual(output["status"], "review_required")
        self.assertEqual(output["reasons"], ["AMBIGUOUS_REGION"])
        first, second = output["inspection"]["candidateRegionsWcs"]
        self.assertLess(first["max"]["x"], second["min"]["x"])
        output = self.publish(copies=2, overrides={"regionWcs": second})
        self.assertEqual(output["status"], "ok")
        self.assertEqual(output["trace"]["strategy"], "confirmed")
        self.assertTrue(all(p["x"] > 20_000 for p in output["draft"]["level"]["nodes"]))

    def test_window_gap_keeps_other_apertures_and_reports_its_location(self):
        evidence = Support((), ())
        host = Host(Axis((0, 0), (6000, 0)), 200, evidence, (
            HostedOpening("door", "door", (4200, 5100), evidence),
        ))
        span = (Axis((2000, 40), (3000, 40)), evidence)
        walls, issues, clear = keep_glazing_clear([host], [span], Budget())
        self.assertTrue(clear)
        self.assertEqual([(piece.axis.a, piece.axis.b) for piece in walls],
                         [((0, 0), (2000, 0)), ((3000, 0), (6000, 0))])
        aperture, = walls[1].openings
        self.assertEqual((aperture.id, aperture.interval), ("door", (1200, 2100)))
        self.assertEqual((issues[0].code, issues[0].point_mm), ("UNRESOLVED_WINDOW_SPAN", (2500, 40)))

    def test_glazing_conflicting_with_a_supported_door_fails_closed(self):
        evidence = Support((), ())
        host = Host(Axis((0, 0), (6000, 0)), 200, evidence, (
            HostedOpening("door", "door", (2200, 3100), evidence),
        ))
        span = (Axis((2000, 40), (3000, 40)), evidence)
        walls, issues, clear = keep_glazing_clear([host], [span], Budget())
        self.assertFalse(clear)
        self.assertEqual(walls, [])
        self.assertEqual(issues[0].code, "UNRESOLVED_WINDOW_SPAN")
