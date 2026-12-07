import copy
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from cad_engine.cli import main
from cad_engine.geometry import wcs_to_mm

VECTORS = json.loads((Path(__file__).parent / "fixtures" / "contract-v1.json").read_text(encoding="utf-8"))


class ContractTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.input = self.root / "source.dxf"
        self.input.write_bytes(VECTORS["inputAscii"].encode())
        self.request = self.root / "request.json"
        self.response = self.root / "response.json"

    def arguments(self, request, output=None):
        self.request.write_text(json.dumps(request), encoding="utf-8")
        return [
            request["operation"], str(self.input), "--request", str(self.request),
            "--output", str(output or self.response),
        ]

    def result(self):
        return json.loads(self.response.read_bytes())

    def test_frozen_responses_from_injected_operations(self):
        for case in VECTORS["cases"]:
            with self.subTest(case=case["response"]["status"], operation=case["request"]["operation"]):
                request, expected = case["request"], case["response"]

                def reader(path, received):
                    self.assertEqual(path, self.input)
                    self.assertEqual(received, request)
                    return {"records": VECTORS["records"], "diagnostics": []}

                def operation(drawing, received):
                    self.assertEqual(drawing["records"], VECTORS["records"])
                    self.assertEqual(received, request)
                    return {key: value for key, value in expected.items()
                            if key not in ("schemaVersion", "operation", "context", "engineVersion")}

                self.assertEqual(main(self.arguments(request), reader=reader, inspect=operation, extract=operation), 0)
                self.assertEqual(self.result(), expected)
                self.assertEqual(list(self.root.glob(".cad-response-*")), [])
                self.response.unlink()

    def test_module_entry_point_reports_ambiguous_units(self):
        request = VECTORS["cases"][0]["request"]
        process = subprocess.run(
            [sys.executable, "-m", "cad_engine", *self.arguments(request)],
            env=os.environ.copy(), capture_output=True, timeout=10, check=False,
        )
        self.assertEqual(process.returncode, 0)
        self.assertEqual(process.stdout, b"")
        self.assertEqual(process.stderr, b"")
        self.assertEqual(self.result(), {
            "schemaVersion": 1, "engineVersion": "0.1.0", "operation": "inspect",
            "context": request["context"], "status": "review_required",
            "diagnostics": [{"code": "AMBIGUOUS_UNITS", "stage": "ingestion", "severity": "warning", "count": 1, "examples": []}],
            "inspection": {
                "modelBoundsWcs": {"min": {"x": -10, "y": 15}, "max": {"x": 77, "y": 15}},
                "layers": [
                    {"name": "0", "modelEntityCount": 0, "paperEntityCount": 0},
                    {"name": "Defpoints", "modelEntityCount": 0, "paperEntityCount": 0},
                    {"name": "WALL", "modelEntityCount": 1, "paperEntityCount": 0},
                ],
                "suggestedUnits": [], "suggestedWallMode": None, "suggestedRegionWcs": None,
            },
            "reasons": ["AMBIGUOUS_UNITS"],
        })

    def test_digest_mismatch_does_not_call_decoder(self):
        def decoder(*_):
            self.fail("The decoder must receive verified bytes.")

        request = copy.deepcopy(VECTORS["cases"][0]["request"])
        request["context"]["artifact"]["sha256"] = "0" * 64
        self.assertEqual(main(self.arguments(request), reader=decoder), 2)
        self.assertEqual(self.result()["error"]["code"], "ARTIFACT_MISMATCH")

    def test_invalid_request_context_is_not_echoed(self):
        request = copy.deepcopy(VECTORS["cases"][1]["request"])
        request["context"]["attempt"] = True
        self.assertEqual(main(self.arguments(request)), 2)
        self.assertEqual(self.result(), VECTORS["invalidRequestResponse"])

    def test_cancelled_operation_leaves_no_successful_reply(self):
        def cancel(*_):
            raise KeyboardInterrupt()

        self.assertEqual(main(self.arguments(VECTORS["cases"][0]["request"]), reader=cancel), 130)
        self.assertEqual(self.result()["error"]["code"], "CANCELLED")

    def test_output_must_not_replace_the_input_or_previous_result(self):
        request = VECTORS["cases"][0]["request"]
        self.response.write_text("previous", encoding="utf-8")
        for target, expected in ((self.input, VECTORS["inputAscii"]), (self.response, "previous")):
            with self.subTest(target=target):
                with self.assertRaises(SystemExit) as error:
                    main(self.arguments(request, target))
                self.assertEqual(error.exception.code, 2)
                self.assertEqual(target.read_text(encoding="utf-8"), expected)

    def test_asymmetric_inch_mapping_keeps_positive_y_up(self):
        scaled = wcs_to_mm({"x": -10, "y": 15}, "in")
        self.assertEqual(scaled, {"x": -254.0, "y": 381.0})


if __name__ == "__main__":
    unittest.main()
