"""Doors from a wall terminal to the face of a transverse wall (T-continuation apertures).

Before terminal gaps, such a door had no host: two-terminal wall gaps only pair collinear facing
wall ends, and materialization rejects any new edge ending inside another wall. The door stayed
NO_ELIGIBLE_HOST, the wall dangled and the rooms on both sides merged.
"""
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest import mock

import ezdxf

from cad_engine.diagnostics import EngineError
from cad_engine.extraction import _opening_association
from cad_engine.extraction.integration_v3 import qualify_drawing
from cad_engine.extraction.model import Budget
from cad_engine.extraction.wall_opening_contract import validate_opening_associations
from cad_engine.ingest import read_dxf
from test_ingest_fixtures import request_for

WALL = {"layer": "A-WALL"}
DOOR = {"layer": "DOOR"}


def box(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def shell(model):
    """A 6 x 4 m flat: 200 mm outer walls and a 100 mm cross wall at x = 3000."""
    model.add_lwpolyline(box(0, 0, 6000, 4000), close=True, dxfattribs=WALL)
    model.add_lwpolyline(box(200, 200, 5800, 3800), close=True, dxfattribs=WALL)
    for x in (2950, 3050):
        model.add_line((x, 200), (x, 3800), dxfattribs=WALL)


def stub(model, end_x=2000.0):
    """A 100 mm partition from the west wall that stops short of the cross wall."""
    for y in (1950, 2050):
        model.add_line((200, y), (end_x, y), dxfattribs=WALL)
    model.add_line((end_x, 1950), (end_x, 2050), dxfattribs=WALL)


def swing(model, hinge=(2000, 2000), radius=950):
    model.add_arc(hinge, radius, 0, 90, dxfattribs=DOOR)
    model.add_line(hinge, (hinge[0], hinge[1] + radius), dxfattribs=DOOR)


class TerminalOpeningTests(unittest.TestCase):
    def qualify(self, build):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "terminal.dxf"
            drawing = ezdxf.new("R2010", units=4)
            build(drawing.modelspace())
            drawing.saveas(file)
            request = request_for(file, "AC1024", "extract")
            return qualify_drawing(read_dxf(file, request), request)

    @staticmethod
    def door_rows(result):
        doors = {c.id for c in result.openings.candidates if c.kind == "door"}
        return [row for row in result.associations.attachments if row.hypothesis_id in doors]

    def plan(self, model):
        shell(model)
        stub(model)
        swing(model)

    def test_reproduces_missing_host_without_terminal_gaps(self):
        with mock.patch.object(_opening_association, "_terminal_hosts", return_value=[]):
            result = self.qualify(self.plan)
        row, = self.door_rows(result)
        self.assertEqual((row.state, row.reason), ("unresolved", "NO_ELIGIBLE_HOST"))
        level, = result.document["levels"]
        self.assertEqual(level["openings"], [])
        self.assertEqual(len(level["rooms"]), 2)

    def test_door_to_transverse_face_is_hosted_on_the_continued_wall(self):
        result = self.qualify(self.plan)
        row, = self.door_rows(result)
        self.assertEqual(row.state, "gap_supported")
        gap, = result.associations.terminal_gaps
        self.assertEqual(gap.id, row.gap_id)
        self.assertEqual((gap.axis.a, gap.axis.b), ((2000.0, 2000.0), (3000.0, 2000.0)))
        self.assertEqual((gap.station_mm, gap.clear_mm), (1900.0, 950.0))
        self.assertNotIn("CANONICAL_HOST_PENDING", {issue.code for issue in result.issues})
        level, = result.document["levels"]
        door, = level["openings"]
        nodes = {node["id"]: (node["x"], node["y"]) for node in level["nodes"]}
        host = next(wall for wall in level["walls"] if wall["id"] == door["wallId"])
        # Measured aperture: the swing radius, from the partition end to the cross-wall face.
        self.assertEqual((door["kind"], door["widthMm"], door["offsetMm"]), ("door", 950.0, 1900.0))
        self.assertEqual({nodes[host["startNodeId"]], nodes[host["endNodeId"]]}, {(100.0, 2000.0), (3000.0, 2000.0)})
        self.assertEqual(host["thicknessMm"], 100.0)
        # The cross wall is split at the proved junction and the partition closes both rooms.
        tee = [w for w in level["walls"] if (3000.0, 2000.0) in (nodes[w["startNodeId"]], nodes[w["endNodeId"]])]
        self.assertEqual(len(tee), 3)
        self.assertEqual(len(level["rooms"]), 3)
        self.assertTrue(result.topology_complete)

    def test_no_terminal_gap_or_opening_without_door_evidence(self):
        def plan(model):
            shell(model)
            stub(model)

        result = self.qualify(plan)
        self.assertEqual(result.associations.terminal_gaps, ())
        level, = result.document["levels"]
        self.assertEqual(level["openings"], [])
        self.assertEqual(len(level["rooms"]), 2)

    def test_open_leaf_is_never_the_terminal_gap_axis(self):
        def plan(model):
            shell(model)
            stub(model)
            model.add_arc((2000, 2000), 950, 0, 90, dxfattribs=DOOR)
            # The sole continuation is horizontal, but here that radial is
            # the drawn open leaf and the vertical radial is the closed door.
            model.add_line((2000, 2000), (2950, 2000), dxfattribs=DOOR)

        result = self.qualify(plan)
        row, = self.door_rows(result)
        self.assertEqual(row.state, "unresolved")
        self.assertEqual(result.associations.terminal_gaps, ())
        self.assertEqual(result.document["levels"][0]["openings"], [])

    def test_transverse_wall_keeps_its_existing_openings_after_split(self):
        def plan(model):
            self.plan(model)
            swing(model, hinge=(3000, 500), radius=700)

        result = self.qualify(plan)
        level, = result.document["levels"]
        self.assertEqual(len(level["openings"]), 2)
        aperture = next(o for o in level["openings"] if o["widthMm"] == 700)
        host = next(w for w in level["walls"] if w["id"] == aperture["wallId"])
        nodes = {n["id"]: (n["x"], n["y"]) for n in level["nodes"]}
        self.assertEqual((nodes[host["startNodeId"]], nodes[host["endNodeId"]]),
                         ((3000.0, 100.0), (3000.0, 2000.0)))
        self.assertEqual(aperture["offsetMm"], 400.0)

    def test_door_that_does_not_reach_the_face_stays_unresolved(self):
        def plan(model):
            shell(model)
            stub(model)
            swing(model, radius=600)

        result = self.qualify(plan)
        row, = self.door_rows(result)
        self.assertEqual(row.state, "unresolved")
        self.assertEqual(result.associations.terminal_gaps, ())
        self.assertEqual(result.document["levels"][0]["openings"], [])

    def test_obstructed_continuation_is_not_offered(self):
        def plan(model):
            self.plan(model)
            # A thin wall crossing the aperture before the cross wall.
            for x in (2450, 2550):
                model.add_line((x, 200), (x, 1800), dxfattribs=WALL)
            for x in (2450, 2550):
                model.add_line((x, 2600), (x, 3800), dxfattribs=WALL)
            model.add_line((2450, 1800), (2550, 1800), dxfattribs=WALL)
            model.add_line((2450, 2600), (2550, 2600), dxfattribs=WALL)
            model.add_line((2450, 2000), (2550, 2000), dxfattribs=WALL)

        result = self.qualify(plan)
        self.assertEqual(result.associations.terminal_gaps, ())
        self.assertNotIn("gap_supported", {row.state for row in self.door_rows(result)})

    def test_contract_rejects_a_moved_terminal_station(self):
        result = self.qualify(self.plan)
        gap, = result.associations.terminal_gaps
        for bad in (replace(gap, station_mm=gap.station_mm + 50), replace(gap, clear_mm=gap.axis.length + 1),
                    replace(gap, face_wall_id=gap.end.wall_id)):
            tampered = replace(result.associations, terminal_gaps=(bad,))
            with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
                validate_opening_associations(result.evidence, result.walls, result.openings, tampered, Budget())
        unclaimed = replace(result.associations, attachments=tuple(
            replace(row, state="unresolved", selected_axis=None, gap_id=None) if row.gap_id == gap.id else row
            for row in result.associations.attachments))
        with self.assertRaisesRegex(EngineError, "INVALID_REQUEST"):
            validate_opening_associations(result.evidence, result.walls, result.openings, unclaimed, Budget())


if __name__ == "__main__":
    unittest.main()
