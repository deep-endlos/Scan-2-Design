import copy
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

from cad_engine.cli import main
from cad_engine.ingest.metadata import drawing_metadata
from cad_engine.ingest import read_dxf
from test_ingest_fixtures import FIXTURES, NODE, ROOT, request_for

VECTORS = json.loads((Path(__file__).parent / "fixtures/contract-v1.json").read_text(encoding="utf-8"))


class CliIngestionTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.source = self.root / "source.dxf"
        self.source.write_bytes(VECTORS["inputAscii"].encode("ascii"))
        self.request = self.root / "request.json"
        self.reply = self.root / "reply.json"

    def args(self, request=None):
        request = request if request is not None else request_for(self.source, "AC1014")
        self.request.write_text(json.dumps(request), encoding="utf-8")
        return [request["operation"], str(self.source), "--request", str(self.request), "--output", str(self.reply)]

    def read_reply(self):
        return json.loads(self.reply.read_bytes())

    def test_verified_binary_unsupported_revision_mismatch_and_malformed(self):
        valid = self.source.read_bytes()
        cases = (
            (b"AutoCAD Binary DXF\r\n\x1a\x00other data", "AC1014", 1, "UNSUPPORTED_FORMAT"),
            (valid.replace(b"AC1014", b"AC1099"), "AC1099", 1, "UNSUPPORTED_FORMAT"),
            (valid, "AC1024", 2, "ARTIFACT_MISMATCH"),
            (valid.replace(b"0\nENDSEC\n0\nEOF", b"0\nEOF"), "AC1014", 1, "DXF_PARSE_FAILED"),
            (valid + b"unauthored content", "AC1014", 1, "DXF_PARSE_FAILED"),
        )
        for data, revision, status, code in cases:
            with self.subTest(code=code):
                self.source.write_bytes(data)
                self.assertEqual(main(self.args(request_for(self.source, revision))), status)
                self.assertEqual(self.read_reply()["error"], {"code": code})
                self.reply.unlink()

    def test_balanced_missing_eof_uses_single_bounded_recovery_pass(self):
        self.source.write_bytes(self.source.read_bytes().removesuffix(b"0\nEOF\n"))
        request = request_for(self.source, "AC1014")
        drawing = read_dxf(self.source, request)
        self.assertTrue(drawing_metadata(drawing).recovered)
        self.assertEqual(drawing["records"]["entities"][0]["ref"]["handle"], "11")
        with patch("cad_engine.ingest.limits.MAX_RECOVERY_BYTES", 1):
            self.assertEqual(main(self.args(request)), 1)
        self.assertEqual(self.read_reply()["error"], {"code": "LIMIT_EXCEEDED"})

    def test_extract_dispatch_receives_real_reader_records(self):
        request = request_for(self.source, "AC1014", "extract")

        def extractor(drawing, received):
            self.assertEqual(received, request)
            self.assertIsNotNone(drawing_metadata(drawing))
            self.assertEqual(drawing["records"]["entities"][0]["path"]["pointsWcs"][1], {"x": 77, "y": 15})
            return {"status": "review_required", "diagnostics": [], "reasons": ["AMBIGUOUS_WALL_MODE"],
                    "inspection": {"modelBoundsWcs": None, "suggestedUnits": [], "suggestedWallMode": None,
                                   "suggestedRegionWcs": None, "layers": []}}

        self.assertEqual(main(self.args(request), extract=extractor), 0)
        self.assertEqual(self.read_reply()["reasons"], ["AMBIGUOUS_WALL_MODE"])
        self.assertEqual(self.read_reply()["context"], request["context"])

    def test_wire_output_size_returns_bounded_resource_error(self):
        private_content = "privateDXFcontent" * 120
        with patch("cad_engine.cli.RESPONSE_MAX_BYTES", 512):
            result = main(self.args(), inspect=lambda *_: {"unbounded": private_content})
        self.assertEqual(result, 1)
        self.assertEqual(self.read_reply()["error"], {"code": "LIMIT_EXCEEDED"})
        self.assertNotIn(private_content, self.reply.read_text(encoding="utf-8"))

    @unittest.skipUnless(os.name == "posix", "Uses the POSIX SIGTERM handler")
    def test_process_signals_leave_explicit_cancelled_reply(self):
        ready = self.root / "ready"
        code = """
import sys, time
from pathlib import Path
from cad_engine.cli import main
def reader(path, request):
    Path(sys.argv[1]).touch()
    time.sleep(20)
raise SystemExit(main(sys.argv[2:], reader=reader))
"""
        command = [sys.executable, "-c", code, str(ready), *self.args()]
        with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
            try:
                deadline = time.monotonic() + 5
                while not ready.exists() and child.poll() is None and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertTrue(ready.exists())
                child.send_signal(signal.SIGTERM)
                output, logs = child.communicate(timeout=5)
                self.assertEqual((child.returncode, output, logs), (130, b"", b""))
            finally:
                if child.poll() is None:
                    child.kill()
        self.assertEqual(self.read_reply()["error"], {"code": "CANCELLED"})

    def test_real_cli_envelopes_match_typescript_wire_schema(self):
        if not os.getenv("CAD_VALIDATE_WIRE"):
            self.skipTest("Build shared and set CAD_VALIDATE_WIRE=1 to validate real CLI envelopes")
        replies = []
        samples = [self.args()]
        for name, revision in (("sample_rectangle_centerline_mm.dxf", "AC1024"), ("sample_house_mm.dxf", "AC1024"), ("704.dxf", "AC1014")):
            path = FIXTURES / name
            if path.is_file():
                samples.append((path, request_for(path, revision)))
        invalid = copy.deepcopy(VECTORS["cases"][0]["request"])
        invalid["context"]["artifact"]["sha256"] = "0" * 64
        samples.append((self.source, invalid))
        for sample in samples:
            if isinstance(sample, list):
                arguments = sample
            else:
                path, request = sample
                arguments = self.args(request)
                arguments[1] = str(path)
            result = subprocess.run([sys.executable, "-m", "cad_engine", *arguments], capture_output=True, timeout=15, check=False)
            self.assertEqual((result.stdout, result.stderr), (b"", b""))
            replies.append(self.read_reply())
            self.reply.unlink()
        code = """
import {readFileSync} from 'node:fs';
import {cadEngineResponseSchema} from './shared/dist/src/contracts/cad-engine.js';
for (const result of JSON.parse(readFileSync(0, 'utf8'))) cadEngineResponseSchema.parse(result);
"""
        # Run the parser with the code as a file so the replies can use stdin.
        validator = self.root / "validate.mjs"
        validator.write_text(code.replace("./shared/dist/src/contracts/cad-engine.js", (ROOT / "shared/dist/src/contracts/cad-engine.js").as_uri()), encoding="utf-8")
        result = subprocess.run([NODE, str(validator)], input=json.dumps(replies).encode(), cwd=ROOT,
                                capture_output=True, timeout=15, check=False)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
