"""Derived source references for entities without authored handles, and ranked regions."""

import hashlib
import os
import re
import tempfile
import unittest
from pathlib import Path

import ezdxf

from cad_engine.ingest import read_dxf
from cad_engine.ingest.reader import derived_handle
from cad_engine.publication_v3 import extract_publication
from test_ingest_fixtures import FIXTURES, request_for

AUTHORED = re.compile(r"^[1-9a-f][a-f0-9]{0,15}$", re.IGNORECASE)
DERIVED = re.compile(r"^~[0-9a-f]{16}$")


def r12_without_handles(extra_comment: str = "") -> str:
    """A minimal R12 drawing whose entities, like many legacy exports, carry no group 5 handle."""
    rows = [
        "0", "SECTION", "2", "HEADER", "9", "$ACADVER", "1", "AC1009", "9", "$INSUNITS", "70", "4", "0", "ENDSEC",
        "0", "SECTION", "2", "BLOCKS",
        "0", "BLOCK", "8", "0", "2", "MARK", "70", "0", "10", "0.0", "20", "0.0", "30", "0.0", "3", "MARK",
        "0", "LINE", "8", "0", "10", "0.0", "20", "0.0", "30", "0.0", "11", "100.0", "21", "0.0", "31", "0.0",
        "0", "ENDBLK", "8", "0",
        "0", "ENDSEC",
        "0", "SECTION", "2", "ENTITIES",
        "0", "LINE", "8", "WALL", "10", "0.0", "20", "0.0", "30", "0.0", "11", "4000.0", "21", "0.0", "31", "0.0",
        "0", "LINE", "8", "WALL", "10", "4000.0", "20", "0.0", "30", "0.0", "11", "4000.0", "21", "3000.0", "31", "0.0",
        "0", "INSERT", "8", "MARKS", "2", "MARK", "10", "500.0", "20", "500.0", "30", "0.0",
        "0", "ENDSEC",
        "0", "EOF",
    ]
    if extra_comment:
        rows[0:0] = ["999", extra_comment]
    return "\n".join(rows) + "\n"


class DerivedReferences(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def read(self, text: str, name: str = "legacy.dxf"):
        path = self.root / name
        path.write_bytes(text.encode("ascii"))
        request = request_for(path, "AC1009")
        return read_dxf(path, request), request

    def test_handleless_entities_are_read_with_honest_deterministic_tokens(self):
        drawing, request = self.read(r12_without_handles())
        digest = request["context"]["artifact"]["sha256"]
        records = drawing["records"]["entities"]
        paths = [record for record in records if record["kind"] == "path"]
        # Two model lines and one block line reached through the INSERT.
        self.assertEqual(len(paths), 3)
        self.assertNotIn("UNSUPPORTED_ENTITY", [row["code"] for row in drawing["diagnostics"]])
        for record in records:
            ref = record["ref"]
            self.assertRegex(ref["handle"], DERIVED)
            self.assertIsNone(AUTHORED.match(ref["handle"]))
            self.assertEqual(ref["provenance"], "derived")
            self.assertEqual(ref["handle"], derived_handle(digest, ref["ordinal"], record["entityType"]))
        # File order: block LINE 0, model LINE 1, model LINE 2, INSERT 3.
        self.assertEqual(sorted(record["ref"]["ordinal"] for record in paths), [0, 1, 2])
        nested, = (record for record in paths if record["ref"]["insertPath"])
        step, = nested["ref"]["insertPath"]
        self.assertEqual((step["provenance"], step["block"]), ("derived", "MARK"))
        self.assertEqual(step["handle"], derived_handle(digest, 3, "INSERT"))

        again, _ = self.read(r12_without_handles(), "again.dxf")
        self.assertEqual(again["records"], drawing["records"])

    def test_tokens_depend_on_the_verified_bytes(self):
        first, _ = self.read(r12_without_handles())
        second, _ = self.read(r12_without_handles("changed bytes"), "changed.dxf")
        handles = lambda drawing: [record["ref"]["handle"] for record in drawing["records"]["entities"]]
        self.assertEqual(len(handles(first)), len(handles(second)))
        self.assertTrue(set(handles(first)).isdisjoint(handles(second)))

    def test_authored_handles_keep_their_original_reference_shape(self):
        doc = ezdxf.new("R2010")
        line = doc.modelspace().add_line((0, 0), (1000, 0))
        path = self.root / "authored.dxf"
        doc.saveas(path)
        drawing = read_dxf(path, request_for(path, "AC1024"))
        record, = drawing["records"]["entities"]
        self.assertEqual(record["ref"], {"handle": line.dxf.handle, "insertPath": []})


@unittest.skipUnless(os.getenv("CAD_REQUIRE_DATASETS") == "1", "private datasets are opt-in")
class LocalDerivedAndRegionFixtures(unittest.TestCase):
    def publish(self, path, revision, overrides=None):
        request = request_for(path, revision, "extract")
        request["overrides"] = overrides or {}
        return extract_publication(read_dxf(path, request), request, 0)

    def test_native_inch_ranch_publishes_with_derived_references(self):
        path = FIXTURES / "development-export/supplementary/native-inch-ranch/originals/ranch-3br.dxf"
        self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(),
                         "eb04cc85c0b88f05d1b736e29d75148ab7dc3e93d790218d27d5bf46c3d0a348")
        first, second = self.publish(path, "AC1009"), self.publish(path, "AC1009")
        self.assertEqual(first["status"], "ok")
        # Re-reading the same bytes yields the same draft, feature IDs and lineage.
        self.assertEqual(first["draft"], second["draft"])
        self.assertEqual(first["trace"]["elements"], second["trace"]["elements"])
        self.assertEqual(first["trace"]["openingAssociations"], second["trace"]["openingAssociations"])
        refs = [ref for element in first["trace"]["elements"] for ref in element["sourceRefs"]]
        self.assertTrue(refs)
        self.assertTrue(all(ref["provenance"] == "derived" and DERIVED.match(ref["handle"]) for ref in refs))

    def test_apartment_review_ranks_competing_regions(self):
        result = self.publish(FIXTURES / "Apartment-413201.dxf", "AC1014")
        self.assertEqual(result["reasons"], ["AMBIGUOUS_REGION"])
        inspection = result["inspection"]
        candidates = inspection["candidateRegionsWcs"]
        self.assertGreater(len(candidates), 1)
        self.assertLessEqual(len(candidates), 8)
        self.assertEqual(candidates[0], inspection["suggestedRegionWcs"])
        chosen = self.publish(FIXTURES / "Apartment-413201.dxf", "AC1014", {"regionWcs": candidates[0]})
        self.assertEqual(chosen["status"], "ok")
        self.assertEqual(chosen["trace"]["selected"]["regionDecision"], "user")


if __name__ == "__main__":
    unittest.main()
