import argparse
import hashlib
import json
import os
import signal
import tempfile
from pathlib import Path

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
    try:
        data = json.dumps(value, ensure_ascii=True, allow_nan=False, separators=(",", ":"))
    except (ValueError, TypeError):
        raise EngineError("ENGINE_FAILURE") from None
    if len(data) + 1 > RESPONSE_MAX_BYTES:
        raise EngineError("LIMIT_EXCEEDED")
    return (data + "\n").encode("utf-8")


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
    parser = argparse.ArgumentParser(prog="python -m cad_engine")
    parser.add_argument("operation", choices=["inspect", "extract"])
    parser.add_argument("input", type=Path)
    parser.add_argument("--request", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args(argv)
    paths = (args.input, args.request, args.output)
    if (
        any(path.is_symlink() for path in paths)
        or len({path.resolve() for path in paths}) != 3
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
            request = parse_request(raw_request, args.operation)
            envelope["context"] = request["context"]
            verify_artifact(args.input, request["context"])
            drawing = reader(args.input, request)
            operation = inspect if args.operation == "inspect" else extract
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
        signal.signal(signal.SIGTERM, previous_term_handler)
