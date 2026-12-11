from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.enums import TextEntityAlignment

from cad_engine.diagnostics import EngineError
from cad_engine.ingest import read_dxf
from cad_engine.ingest.inspection import inspect_drawing
from cad_engine.ingest.metadata import drawing_metadata
from cad_engine.ingest.units import displayed_length, resolve_units
from test_ingest_fixtures import request_for


class IngestionControls(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "verified.dxf"
        self.doc = ezdxf.new("R2010", units=0)
        self.model = self.doc.modelspace()

    def ingest(self, *, save=True):
        if save:
            self.doc.saveas(self.path)
        request = request_for(self.path, "AC1024")
        return read_dxf(self.path, request), request

    def test_nested_mirror_rotation_base_point_array_layers_and_styles(self):
        self.doc.layers.add("STAIR", color=2, true_color=0x123456, lineweight=30)
        self.doc.layers.add("FIXED", color=4)
        inner = self.doc.blocks.new("INNER", base_point=(1, 0))
        inner.units = 6
        child = inner.add_line((1, 0), (3, 0), dxfattribs={"color": 0, "linetype": "BYBLOCK", "lineweight": -2})
        fixed = inner.add_line((1, 0), (2, 0), dxfattribs={"layer": "FIXED"})
        outer = self.doc.blocks.new("OUTER")
        nested = outer.add_blockref("INNER", (10, 3), dxfattribs={"rotation": 90, "xscale": 2, "color": 0})
        root = self.model.add_blockref("OUTER", (100, 200), dxfattribs={
            "layer": "STAIR", "rotation": 90, "xscale": -1, "yscale": 3,
            "row_count": 2, "column_count": 2, "row_spacing": 20, "column_spacing": 30,
        })
        result, _ = self.ingest()
        repeated, _ = self.ingest(save=False)
        self.assertEqual(result, repeated)
        records = [record for record in result["records"]["entities"] if record["ref"]["handle"] == child.dxf.handle]
        self.assertEqual(len({record["id"] for record in records}), 4)
        details = drawing_metadata(result)
        self.assertEqual(details.block_units["INNER"], 6)
        for record in records:
            top, inner_ref = record["ref"]["insertPath"]
            self.assertEqual([top["handle"], inner_ref["handle"]], [root.dxf.handle, nested.dxf.handle])
            row, col = top["row"], top["column"]
            a, b = record["path"]["pointsWcs"]
            # Inner applies (x-1)*2 along +Y. Outer scales Y by 3, rotates
            # +90 degrees and mirrors X. The array offset rotates without scale.
            self.assertAlmostEqual(a["x"], 91 - 20 * row)
            self.assertAlmostEqual(a["y"], 190 + 30 * col)
            self.assertAlmostEqual(b["x"], 79 - 20 * row)
            self.assertAlmostEqual(b["y"], a["y"])
            self.assertEqual((record["authoredLayer"], record["effectiveLayer"]), ("0", "STAIR"))
            style = details.entities[record["id"]].style
            self.assertEqual((style.color, style.true_color, style.linetype, style.lineweight), (2, 0x123456, "Continuous", 30))
        fixed_record = next(e for e in result["records"]["entities"] if e["ref"]["handle"] == fixed.dxf.handle)
        self.assertEqual(fixed_record["effectiveLayer"], "FIXED")
        self.assertEqual(details.entities[fixed_record["id"]].style.color, 4)

    def test_ocs_annotations_paper_bounds_and_out_of_plane(self):
        polyline = self.model.add_lwpolyline([(2, 3, 1), (12, 3, 0)], format="xyb", dxfattribs={"extrusion": (0, 0, -1)})
        self.model.add_polyline3d([(0, 0, 0), (1, 1, 1)])
        self.model.add_circle((4, 5), 2, dxfattribs={"extrusion": (1, 0, 0)})
        text = self.model.add_text("label", dxfattribs={"extrusion": (0, 0, -1)})
        text.set_placement((10, 12), align=TextEntityAlignment.MIDDLE_CENTER)
        mtext = self.model.add_mtext(r"{\A1;Notes}\P\S1#2;", dxfattribs={"insert": (5, 6)})
        viewport_line = self.doc.paperspace().add_line((1000, 1000), (3000, 4000))
        other_paper = self.doc.layouts.new("Secondary").add_line((40_000, 50_000), (50_000, 70_000))
        drawing, _ = self.ingest()
        records = {record["ref"]["handle"]: record for record in drawing["records"]["entities"]}
        points = records[polyline.dxf.handle]["path"]["pointsWcs"]
        self.assertEqual(points[0], {"x": -2, "y": 3})
        self.assertAlmostEqual(points[-1]["x"], -12)
        self.assertAlmostEqual(points[-1]["y"], 3)
        self.assertLess(min(point["y"] for point in points), 0)
        self.assertEqual(records[text.dxf.handle]["anchorWcs"], {"x": -10, "y": 12})
        self.assertEqual(records[mtext.dxf.handle]["text"], "Notes\n1/2")
        self.assertEqual(records[viewport_line.dxf.handle]["space"]["kind"], "paper")
        self.assertEqual(records[other_paper.dxf.handle]["space"], {"kind": "paper", "layout": "Secondary"})
        self.assertLess(drawing["records"]["modelBoundsWcs"]["max"]["x"], 1000)
        self.assertEqual(next(d for d in drawing["diagnostics"] if d["code"] == "UNSUPPORTED_COORDINATES")["count"], 2)

    def test_open_line_at_large_wcs_offset_remains_open(self):
        line = self.model.add_line((1e11, -1e11), (1e11 + 10, -1e11))
        drawing, _ = self.ingest()
        record = next(e for e in drawing["records"]["entities"] if e["ref"]["handle"] == line.dxf.handle)
        self.assertEqual(record["kind"], "path")
        self.assertFalse(record["path"]["closed"])
        self.assertEqual(len(record["path"]["pointsWcs"]), 2)

    def test_hatch_holes_disjoint_shells_and_open_edge_diagnostic(self):
        hatch = self.model.add_hatch()
        hatch.paths.add_polyline_path([(2, 2), (3, 2), (3, 3), (2, 3)], flags=0)
        hatch.paths.add_polyline_path([(0, 0), (10, 0), (10, 10), (0, 10)], flags=1)
        edges = hatch.paths.add_edge_path(flags=1)
        edges.add_arc((30, 30), 2, 0, 360)
        broken = self.model.add_hatch()
        open_edges = broken.paths.add_edge_path(flags=1)
        open_edges.add_line((0, 0), (1, 0))
        open_edges.add_line((1, 0), (1, 1))
        drawing, _ = self.ingest()
        footprints = [e for e in drawing["records"]["entities"] if e["ref"]["handle"] == hatch.dxf.handle]
        self.assertEqual(sorted(len(e["rings"]) for e in footprints), [1, 2])
        self.assertEqual(len({e["id"] for e in footprints}), 2)
        self.assertIn(broken.dxf.handle, {r["handle"] for d in drawing["diagnostics"] if d["code"] == "UNSUPPORTED_HATCH" for r in d["examples"]})

    def hatch_records(self, drawing, hatch):
        return [e for e in drawing["records"]["entities"] if e["ref"]["handle"] == hatch.dxf.handle]

    @staticmethod
    def ring_area(ring):
        points = [(p["x"], p["y"]) for p in ring["pointsWcs"]]
        return abs(sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(points, points[1:] + points[:1]))) / 2

    def test_unflagged_outermost_hatch_boundaries_are_kept(self):
        # Polyline boundaries with flag 2 only and style OUTERMOST: ezdxf selects none.
        hatch = self.model.add_hatch(dxfattribs={"hatch_style": 1})
        hatch.paths.add_polyline_path([(0, 0), (4, 0), (4, 0.2), (0, 0.2)], is_closed=True, flags=2)
        drawing, _ = self.ingest()
        record, = self.hatch_records(drawing, hatch)
        self.assertEqual(record["kind"], "hatch")
        self.assertEqual(len(record["rings"]), 1)
        self.assertAlmostEqual(self.ring_area(record["rings"][0]), 0.8)

    def test_unflagged_hatch_styles_apply_geometric_nesting(self):
        squares = [(0, 10), (2, 8), (4, 6)]
        hatches = {}
        for style in (0, 1, 2):
            hatch = self.model.add_hatch(dxfattribs={"hatch_style": style})
            for low, high in squares:
                hatch.paths.add_polyline_path([(low, low), (high, low), (high, high), (low, high)], is_closed=True, flags=2)
            hatches[style] = hatch
        drawing, _ = self.ingest()
        shapes = {style: sorted(len(r["rings"]) for r in self.hatch_records(drawing, h)) for style, h in hatches.items()}
        self.assertEqual(shapes[0], [1, 2])  # Normal: outer ring with a hole, plus the inner island.
        self.assertEqual(shapes[1], [2])     # Outermost: the inner island stays empty.
        self.assertEqual(shapes[2], [1])     # Ignore: only the outer boundary is filled.

    def test_hatch_rings_sharing_an_edge_merge_into_one_footprint(self):
        hatch = self.model.add_hatch(dxfattribs={"hatch_style": 1})
        hatch.paths.add_polyline_path([(0, 0), (3, 0), (3, 0.2), (0, 0.2)], is_closed=True, flags=2)
        hatch.paths.add_polyline_path([(3, 0), (3.2, 0), (3.2, 2), (3, 2)], is_closed=True, flags=2)
        drawing, _ = self.ingest()
        record, = self.hatch_records(drawing, hatch)
        self.assertEqual(len(record["rings"]), 1)
        self.assertAlmostEqual(self.ring_area(record["rings"][0]), 0.6 + 0.4)

    def test_hatch_rings_touching_at_a_corner_stay_separate_footprints(self):
        hatch = self.model.add_hatch(dxfattribs={"hatch_style": 1})
        hatch.paths.add_polyline_path([(0, 0), (1, 0), (1, 1), (0, 1)], is_closed=True, flags=2)
        hatch.paths.add_polyline_path([(1, 1), (3, 1), (3, 2), (1, 2)], is_closed=True, flags=2)
        drawing, _ = self.ingest()
        records = self.hatch_records(drawing, hatch)
        self.assertEqual(sorted(self.ring_area(r["rings"][0]) for r in records), [1, 2])

    def test_hatch_ring_touching_its_container_remains_unsupported(self):
        hatch = self.model.add_hatch()
        hatch.paths.add_polyline_path([(0, 0), (4, 0), (4, 4), (0, 4)], is_closed=True, flags=1)
        hatch.paths.add_polyline_path([(0, 1), (2, 1), (2, 2), (0, 2)], is_closed=True, flags=1)
        drawing, _ = self.ingest()
        record, = self.hatch_records(drawing, hatch)
        self.assertEqual(record["kind"], "ignored")

    def test_hatch_rings_enclosing_a_space_merge_with_a_hole(self):
        hatch = self.model.add_hatch()
        for ring in ([(0, 0), (5, 0), (5, 1), (0, 1)], [(4, 1), (5, 1), (5, 5), (4, 5)],
                     [(0, 4), (4, 4), (4, 5), (0, 5)], [(0, 1), (1, 1), (1, 4), (0, 4)]):
            hatch.paths.add_polyline_path(ring, is_closed=True, flags=1)
        drawing, _ = self.ingest()
        record, = self.hatch_records(drawing, hatch)
        outer, hole = record["rings"]
        self.assertAlmostEqual(self.ring_area(outer), 25)
        self.assertAlmostEqual(self.ring_area(hole), 9)

    def test_overlapping_hatch_rings_remain_unsupported(self):
        hatch = self.model.add_hatch()
        hatch.paths.add_polyline_path([(0, 0), (2, 0), (2, 2), (0, 2)], is_closed=True, flags=1)
        hatch.paths.add_polyline_path([(1, 1), (3, 1), (3, 3), (1, 3)], is_closed=True, flags=1)
        drawing, _ = self.ingest()
        record, = self.hatch_records(drawing, hatch)
        self.assertEqual(record["kind"], "ignored")

    def test_nonuniform_arc_and_clipped_block_are_marked_accurately(self):
        from ezdxf.xclip import XClip

        block = self.doc.blocks.new("CURVE")
        arc = block.add_arc((1, 2), 3, 0, 90)
        self.model.add_blockref("CURVE", (5, 8), dxfattribs={"xscale": 2, "yscale": 3})
        clipped = self.model.add_blockref("CURVE", (5, 8))
        XClip(clipped).set_block_clipping_path([(0, 0), (5, 6)])
        result, _ = self.ingest()
        records = {e["ref"]["handle"]: e for e in result["records"]["entities"]}
        curve = records[arc.dxf.handle]
        self.assertEqual(curve["path"]["pointsWcs"][0], {"x": 13, "y": 14})
        self.assertNotIn("arcCenterWcs", curve)
        self.assertEqual(drawing_metadata(result).entities[curve["id"]].arc_center_wcs, {"x": 7, "y": 14})
        self.assertEqual(records[clipped.dxf.handle]["kind"], "ignored")

    def test_external_and_cyclic_blocks_remain_unresolved(self):
        external = self.doc.blocks.new("External", dxfattribs={"flags": 4, "xref_path": "https://example.invalid/private.dxf"})
        external.add_line((9, 8), (7, 6))
        cyclic = self.doc.blocks.new("Cycle")
        cyclic.add_blockref("Cycle", (0, 0))
        self.model.add_blockref("External", (0, 0))
        self.model.add_blockref("Cycle", (0, 0))
        drawing, _ = self.ingest()
        self.assertEqual([record["kind"] for record in drawing["records"]["entities"]], ["ignored", "ignored"])
        self.assertEqual([(d["code"], d["count"]) for d in drawing["diagnostics"]], [("UNRESOLVED_BLOCK", 2)])
        self.assertNotIn("example.invalid", repr(drawing))

    def test_expansion_record_text_and_input_tag_budgets(self):
        block = self.doc.blocks.new("ARRAY")
        block.add_line((0, 0), (1, 1))
        self.model.add_blockref("ARRAY", (0, 0), dxfattribs={"row_count": 2, "column_count": 3})
        self.model.add_text("sample text")
        for name, value in (("MAX_EXPANSION", 4), ("MAX_RECORDS", 2), ("MAX_VERTICES", 4), ("MAX_TOTAL_TEXT", 2), ("MAX_TAGS", 20)):
            with self.subTest(name=name), patch(f"cad_engine.ingest.limits.{name}", value):
                with self.assertRaisesRegex(EngineError, "LIMIT_EXCEEDED"):
                    self.ingest()

    def test_insert_depth_and_entity_diagnostic_examples_are_bounded(self):
        a = self.doc.blocks.new("a")
        b = self.doc.blocks.new("b")
        a.add_blockref("b", (0, 0))
        b.add_line((0, 0), (1, 1))
        self.model.add_blockref("a", (0, 0))
        with patch("cad_engine.ingest.limits.MAX_INSERT_DEPTH", 1):
            with self.assertRaisesRegex(EngineError, "LIMIT_EXCEEDED"):
                self.ingest()
        for _ in range(40):
            self.model.add_point((0, 0))
        result, _ = self.ingest()
        self.assertEqual(result["diagnostics"][0]["count"], 40)
        self.assertEqual(len(result["diagnostics"][0]["examples"]), 20)

    def test_unit_conflict_override_and_format_only_review(self):
        self.doc.units = 4
        dimension = self.model.add_linear_dim(base=(0, 1), p1=(0, 0), p2=(87, 0), text="7'-3\"")
        dimension.dimension.dxf.text = "7'-3\""
        drawing, request = self.ingest()
        units = resolve_units(drawing)
        self.assertEqual((units.unit, units.confidence), (None, "conflicting"))
        self.assertEqual({entry["unit"] for entry in units.candidates}, {"mm", "in"})
        self.assertEqual(inspect_drawing(drawing, request)["reasons"], ["AMBIGUOUS_UNITS"])
        self.assertEqual(resolve_units(drawing, "in").confidence, "confirmed")
        self.doc.units = 0
        dimension.dimension.dxf.text = "<>"
        self.doc.header["$LUNITS"] = 4
        drawing, _ = self.ingest()
        units = resolve_units(drawing)
        self.assertEqual((units.unit, units.confidence), (None, "low"))
        self.assertEqual(units.candidates, [{"unit": "in", "evidence": ["header"]}])
        self.assertAlmostEqual(displayed_length("2′-7 1/2″")[0], 800.1)
        self.assertIsNone(displayed_length("4/0\""))
