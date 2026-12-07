"""Read-only artifact verification. Never repair, expand INSERTs, or resolve references."""

import json
import sys
from pathlib import Path

import ezdxf

MAX_BYTES = 100 * 1024 * 1024
MAX_LINE = 64 * 1024
MAX_GROUPS = 8_000_000
MAX_RECORDS = 500_000
REVISION = b"AC1032"
REQUIRED_SECTIONS = {b"HEADER", b"CLASSES", b"TABLES", b"BLOCKS", b"ENTITIES", b"OBJECTS"}
RECORD_SECTIONS = REQUIRED_SECTIONS - {b"HEADER"}
EXTERNAL_TYPES = {
    b"IMAGE", b"IMAGEDEF", b"PDFUNDERLAY", b"PDFDEFINITION", b"DWFUNDERLAY",
    b"DWFDEFINITION", b"DGNUNDERLAY", b"DGNDEFINITION", b"POINTCLOUD",
    b"POINTCLOUDDEF", b"POINTCLOUDEX", b"POINTCLOUDDEFEX", b"ACAD_PROXY_ENTITY",
}


class Rejected(ValueError):
    pass


class LimitReached(Rejected):
    pass


class ExternalReference(Rejected):
    pass


def framed_revision(path):
    if path.stat().st_size > MAX_BYTES:
        raise LimitReached
    section = None
    sections = set()
    entity = None
    revision = None
    awaiting_revision = False
    groups = records = 0
    with path.open("rb") as stream:
        while code_line := stream.readline(MAX_LINE + 1):
            value_line = stream.readline(MAX_LINE + 1)
            groups += 1
            if max(len(code_line), len(value_line)) > MAX_LINE or groups > MAX_GROUPS:
                raise LimitReached
            code_text = code_line.strip()
            if not code_text.isdigit() or len(code_text) > 4 or not value_line:
                raise Rejected
            if b"\0" in value_line or b"\r" in value_line.rstrip(b"\r\n"):
                raise Rejected
            code = int(code_text)
            value = value_line.strip()
            if section == b"":
                if code != 2 or not value or value in sections:
                    raise Rejected
                section = value
                sections.add(value)
                continue
            if awaiting_revision:
                if code != 1 or value != REVISION:
                    raise Rejected
                revision, awaiting_revision = value, False
                continue
            if section == b"HEADER" and code == 9 and value == b"$ACADVER":
                if revision:
                    raise Rejected
                awaiting_revision = True
            if code == 0:
                if value == b"SECTION" and section is None:
                    section = b""
                elif value == b"ENDSEC" and section:
                    section, entity = None, None
                elif value == b"EOF" and section is None:
                    if any(chunk.strip() for chunk in iter(lambda: stream.read(64 * 1024), b"")):
                        raise Rejected
                    if not revision or not REQUIRED_SECTIONS <= sections:
                        raise Rejected
                    return revision.decode("ascii")
                elif section in RECORD_SECTIONS and value not in {b"SECTION", b"EOF"}:
                    entity = value.upper()
                    records += 1
                    if entity in EXTERNAL_TYPES:
                        raise ExternalReference
                    if records > MAX_RECORDS:
                        raise LimitReached
                else:
                    raise Rejected
            elif section is None and code != 999:
                raise Rejected
            # BLOCK XREF/overlay/dependent flags and a nonempty reference path.
            elif entity == b"BLOCK" and ((code == 70 and int(value) & 124) or (code == 1 and value)):
                raise ExternalReference
    raise Rejected


def verify(path):
    revision = framed_revision(path)
    drawing = ezdxf.readfile(path, errors="strict")
    if drawing.dxfversion != revision or not any(len(layout) for layout in drawing.layouts):
        raise Rejected
    audit = drawing.audit()
    if audit.errors or audit.fixes:
        raise Rejected
    return revision


def main():
    try:
        print(json.dumps({"revision": verify(Path(sys.argv[1]))}))
        return 0
    except (MemoryError, LimitReached):
        return 121
    except ExternalReference:
        return 122
    except (ezdxf.DXFError, OSError, ValueError, TypeError, AttributeError, IndexError, KeyError, RecursionError):
        return 123


if __name__ == "__main__":
    sys.exit(main())
