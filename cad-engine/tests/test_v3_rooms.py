import tempfile
import unittest
from dataclasses import replace
from pathlib import Path

import ezdxf

from cad_engine.diagnostics import EngineError
from cad_engine.extraction.integration_v3 import qualify_drawing
from cad_engine.extraction.model import Budget, Diagnostics, ordered_axis
from cad_engine.extraction.openings import AssociateOpenings
from cad_engine.extraction.rooms import extract_rooms
from cad_engine.extraction.topology_v3 import materialize_hosts
from cad_engine.extraction.walls import Run
from cad_engine.ingest import read_dxf
from fixtures.extraction.wall_opening_mocks import contract_example
from test_ingest_fixtures import request_for


def rectangle(x, y, width, height):
    return [(x, y), (x + width, y), (x + width, y + height), (x, y + height), (x, y)]


class V3RoomTests(unittest.TestCase):
    def qualify(self, build, budget=None):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "test.dxf"
            drawing = ezdxf.new("R2010", units=4)
            build(drawing.modelspace())
            drawing.saveas(file)
            request = request_for(file, "AC1024", "extract")
            return qualify_drawing(read_dxf(file, request), request, budget)

    def test_unlabeled_wings_and_shared_circulation_with_stair(self):
        def draw(model):
            for a, b in zip(points := rectangle(30000, 40000, 9000, 6000), points[1:]):
                model.add_line(a, b, dxfattribs={"layer": "WALL_CENTERLINE"})
            for x in (33000, 36000):
                model.add_line((x, 40000), (x, 46000), dxfattribs={"layer": "WALL_CENTERLINE"})
            model.add_lwpolyline(rectangle(33700, 42000, 1200, 2500), close=True, dxfattribs={"layer": "STAIR"})

        result = self.qualify(draw)
        self.assertEqual(result.review, ())
        self.assertTrue(result.topology_complete)
        level, = result.document["levels"]
        self.assertEqual(len(level["rooms"]), 3)
        self.assertTrue(all(r["type"] is None and not r["label"] for r in level["rooms"]))
        self.assertEqual(min(n["x"] for n in level["nodes"]), 30000)
        self.assertEqual(len({r["id"] for r in level["rooms"]}), 3)

    def test_multiple_independent_shells_require_region_review(self):
        def draw(model):
            for x in (0, 14000):
                model.add_lwpolyline(rectangle(x, 0, 6000, 4000)[:-1], close=True,
                                     dxfattribs={"layer": "WALL_CENTERLINE"})

        result = self.qualify(draw)
        self.assertEqual(result.review, ("AMBIGUOUS_REGION",))
        self.assertIsNone(result.document)
        self.assertIsNotNone(result.suggested_region)

    def test_open_graph_retains_editable_walls_without_rooms(self):
        def draw(model):
            points = rectangle(0, 0, 6000, 4000)
            model.add_lwpolyline(points[:-1], dxfattribs={"layer": "WALL_CENTERLINE"})

        result = self.qualify(draw)
        self.assertEqual(result.review, ())
        self.assertFalse(result.topology_complete)
        level, = result.document["levels"]
        self.assertEqual(len(level["walls"]), 3)
        self.assertEqual(level["rooms"], [])

    def test_invalid_room_does_not_discard_independent_valid_face(self):
        runs = []
        for points, width in [(rectangle(0, 0, 200, 200), 300), (rectangle(4000, 0, 5000, 4000), 150)]:
            runs.extend(Run(ordered_axis(a, b), width, ()) for a, b in zip(points, points[1:]))
        ids = [f"wall_{i}" for i in range(len(runs))]
        diagnostics = Diagnostics([])
        rooms, polygons, complete = extract_rooms(runs, ids, "level_1", [], Budget(), diagnostics,
                                                  retain_valid_faces=True)
        self.assertEqual(len(rooms), 1)
        self.assertTrue(polygons[0].is_valid)
        self.assertFalse(complete)
        self.assertIn("INCOMPLETE_TOPOLOGY", {row["code"] for row in diagnostics.result()})

    def test_only_independent_opening_resolves_gap_and_preserves_refs(self):
        mock = contract_example()
        associate = AssociateOpenings(mock.evidence)
        answer = associate(mock.walls, mock.openings, Budget())
        hosts, issues = materialize_hosts(mock.walls, mock.openings, answer, Budget())
        self.assertEqual(issues, [])
        hosted = {o.id: o for host in hosts for o in host.openings}
        self.assertEqual(set(hosted), {mock.door.id, mock.window.id})
        self.assertTrue(set(mock.door.support.record_ids) <= set(hosted[mock.door.id].support.record_ids))

        empty = replace(mock.openings, candidates=())
        answer = associate(mock.walls, empty, Budget())
        unbridged, _ = materialize_hosts(mock.walls, empty, answer, Budget())
        self.assertFalse(any(host.openings for host in unbridged))
        self.assertFalse(any(host.axis == mock.gap.axis for host in unbridged))

    def test_normalization_charges_the_shared_budget(self):
        def draw(model):
            model.add_lwpolyline(rectangle(0, 0, 6000, 4000)[:-1], close=True,
                                 dxfattribs={"layer": "WALL_CENTERLINE"})

        with self.assertRaisesRegex(EngineError, "LIMIT_EXCEEDED"):
            self.qualify(draw, Budget(1))
