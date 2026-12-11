import argparse
import hashlib
import json
import logging
import os
import signal
import sys
import tempfile
from pathlib import Path
from time import perf_counter

from . import __version__
from .contracts.wire import (
    REQUEST_MAX_BYTES,
    RESPONSE_MAX_BYTES,
    SCHEMA_VERSION,
    Context,
    ExtractOperation,
    InspectOperation,
    parse_request,
)
from .diagnostics import EngineError, ErrorCode
from .extraction import extract_drawing
from .ingest import CadReader, read_dxf
from .ingest.inspection import inspect_drawing

HINTS_MAX_BYTES = 4 * 1024 * 1024


def read_hints(path: Path, context: Context) -> tuple[tuple, dict | None]:
    """Detector hints made for this exact artifact by the detect operation."""
    from .vision import parse_hints

    try:
        with path.open("rb") as reader:
            data = reader.read(HINTS_MAX_BYTES + 1)
        if len(data) > HINTS_MAX_BYTES:
            raise EngineError("LIMIT_EXCEEDED")
        value = json.loads(data.decode("utf-8"))
        if value.get("operation") != "detect" or value.get("sourceSha256") != context["artifact"]["sha256"]:
            raise EngineError("INVALID_REQUEST")
        hints = parse_hints(value)
    except (OSError, UnicodeError, ValueError, KeyError, TypeError, AttributeError):
        raise EngineError("INVALID_REQUEST") from None
    if not hints:
        return (), None
    return hints, {"modelSha256": value["modelSha256"], "hintCount": len(hints)}


def verify_artifact(path: Path, context: Context) -> None:
    artifact = context["artifact"]
    if not path.is_file() or path.stat().st_size != artifact["sizeBytes"]:
        raise EngineError("ARTIFACT_MISMATCH")
    with path.open("rb") as reader:
        prefix = reader.read(22)
        reader.seek(0)
        if hashlib.file_digest(reader, "sha256").hexdigest() != artifact["sha256"]:
            raise EngineError("ARTIFACT_MISMATCH")
    if prefix.startswith((b"AutoCAD Binary DXF", b"AC10")):
        raise EngineError("UNSUPPORTED_FORMAT")


def atomic_write(path: Path, data: bytes) -> None:
    # A per-invocation directory makes the output path private to this process.
    handle, temporary = tempfile.mkstemp(prefix=".cad-response-", dir=path.parent)
    try:
        with os.fdopen(handle, "wb") as writer:
            writer.write(data)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def encode(value: dict) -> bytes:
    buffer = bytearray()
    encoder = json.JSONEncoder(ensure_ascii=True, allow_nan=False, separators=(",", ":"))
    try:
        for fragment in encoder.iterencode(value):
            if len(buffer) + len(fragment) + 1 > RESPONSE_MAX_BYTES:
                raise EngineError("LIMIT_EXCEEDED")
            buffer.extend(fragment.encode("ascii"))
    except (ValueError, TypeError):
        raise EngineError("ENGINE_FAILURE") from None
    buffer.append(10)
    return bytes(buffer)


def error_status(code: ErrorCode) -> int:
    if code in ("INVALID_REQUEST", "ARTIFACT_MISMATCH"):
        return 2
    if code == "CANCELLED":
        return 130
    return 1


def _interrupt(_signum: int, _frame: object) -> None:
    raise KeyboardInterrupt()


def main(
    argv: list[str] | None = None,
    *,
    reader: CadReader = read_dxf,
    inspect: InspectOperation = inspect_drawing,
    extract: ExtractOperation = extract_drawing,
) -> int:
    if (argv if argv is not None else sys.argv[1:]) == ["--v3-config"]:
        from .publication_v3 import config_sha256

        print(config_sha256({}))
        return 0
    parser = argparse.ArgumentParser(prog="python -m cad_engine")
    parser.add_argument("operation", choices=["inspect", "extract", "detect"])
    parser.add_argument("input", type=Path)
    parser.add_argument("--request", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--editable-draft", action="store_true")
    mode.add_argument("--v3", action="store_true")
    parser.add_argument("--hints", type=Path, help="detect output for this artifact (extract --v3 only)")
    parser.add_argument("--model", type=Path, help="ONNX plan detector (detect only)")
    parser.add_argument("--threads", type=int, default=1, choices=range(1, 9), metavar="1-8")
    args = parser.parse_args(argv)
    if (args.editable_draft or args.v3) and args.operation != "extract":
        parser.error("The selected mode requires extract")
    if args.hints is not None and not args.v3:
        parser.error("--hints requires extract --v3")
    if (args.model is not None) != (args.operation == "detect"):
        parser.error("detect requires --model, and only detect accepts it")
    paths = tuple(path for path in (args.input, args.request, args.output, args.hints, args.model) if path is not None)
    if (
        any(path.is_symlink() for path in paths)
        or len({path.resolve() for path in paths}) != len(paths)
        or args.output.exists()
    ):
        parser.exit(2, "CAD paths must be distinct, use regular input files and have a fresh output path.\n")
    envelope = {
        "schemaVersion": SCHEMA_VERSION,
        "engineVersion": __version__,
        "operation": args.operation,
        "context": None,
    }
    previous_term_handler = signal.signal(signal.SIGTERM, _interrupt)
    library_log = logging.getLogger("ezdxf")
    previous_propagation = library_log.propagate
    library_log.propagate = False
    silent = logging.NullHandler()
    library_log.addHandler(silent)
    try:
        try:
            try:
                if not args.request.is_file():
                    raise EngineError("INVALID_REQUEST")
                with args.request.open("rb") as request_file:
                    request_bytes = request_file.read(REQUEST_MAX_BYTES + 1)
                if len(request_bytes) > REQUEST_MAX_BYTES:
                    raise EngineError("LIMIT_EXCEEDED")
                raw_request = json.loads(request_bytes.decode("utf-8"))
            except (OSError, UnicodeError, ValueError, RecursionError):
                raise EngineError("INVALID_REQUEST") from None
            # Detection serves an extraction and reads the same request.
            request = parse_request(raw_request, "extract" if args.operation == "detect" else args.operation)
            envelope["context"] = request["context"]
            # The production reader verifies and decodes the same byte snapshot.
            # Preserve the verification gate for injected readers as well.
            if reader is not read_dxf:
                verify_artifact(args.input, request["context"])
            started = perf_counter()
            drawing = reader(args.input, request)
            operation = inspect if args.operation == "inspect" else extract
            if args.operation == "detect":
                from .vision import detect_hints

                result = {"sourceSha256": request["context"]["artifact"]["sha256"],
                          **detect_hints(drawing, request, args.model, args.threads)}
            elif args.v3:
                from .publication_v3 import ENGINE_VERSION, extract_publication

                envelope["engineVersion"] = ENGINE_VERSION
                hints, vision = read_hints(args.hints, request["context"]) if args.hints else ((), None)
                result = extract_publication(drawing, request, round((perf_counter() - started) * 1000),
                                             hints=hints, vision=vision)
            elif args.editable_draft:
                result = extract_drawing(drawing, request, editable_draft=True)
            else:
                result = operation(drawing, request)
            data = encode({**result, **envelope})
            status = 0
        except KeyboardInterrupt:
            data = encode({**envelope, "status": "error", "error": {"code": "CANCELLED"}})
            status = 130
        except EngineError as error:
            data = encode({**envelope, "status": "error", "error": {"code": error.code}})
            status = error_status(error.code)
        except MemoryError:
            data = encode({**envelope, "status": "error", "error": {"code": "LIMIT_EXCEEDED"}})
            status = 1
        except Exception:
            data = encode({**envelope, "status": "error", "error": {"code": "ENGINE_FAILURE"}})
            status = 1
        try:
            atomic_write(args.output, data)
        except OSError:
            return 1
        return status
    finally:
        library_log.removeHandler(silent)
        library_log.propagate = previous_propagation
        signal.signal(signal.SIGTERM, previous_term_handler)
