"""Convert in a separate sandbox invocation before read-only artifact verification."""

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
RECORD_SECTIONS = (REQUIRED_SECTIONS - {b"HEADER"}) | {b"ACDSDATA"}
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


def normalize(source, output):
    from ezdxf.audit import AuditError
    if source.stat().st_size > MAX_BYTES:
        raise LimitReached
    drawing = ezdxf.readfile(source, errors="strict")
    if len(drawing.entitydb) > MAX_RECORDS:
        raise LimitReached
    if not len(drawing.modelspace()):
        raise Rejected
    # AutoCAD can keep unused raster definitions after all images were erased.
    # Never resolve their paths. Reject actual image references below.
    images = drawing.rootdict.get("ACAD_IMAGE_DICT")
    if images and not any(e.dxftype() == "IMAGE" for e in drawing.entitydb.values()):
        for name, definition in list(images.items()):
            if definition.dxftype() == "IMAGEDEF":
                images.remove(name)
                if definition.is_alive:
                    drawing.objects.delete_entity(definition)
    if any(e.dxftype().encode() in EXTERNAL_TYPES for e in drawing.entitydb.values()):
        raise ExternalReference
    inserted = {e.dxf.name.casefold() for e in drawing.entitydb.values()
                if e.dxftype() == "INSERT"}
    for block in drawing.blocks:
        if block.block.dxf.flags & 124:
            raise ExternalReference
        if block.block.dxf.get("xref_path"):
            # Bound, unused definitions can retain an obsolete source path.
            # Never follow it or remove geometry from the definition.
            if block.block.dxf.flags or not len(block) or block.name.casefold() in inserted:
                raise ExternalReference
            block.block.dxf.discard("xref_path")
    # R14 conversion can leave stale object owners. No geometry repairs permitted.
    inventory = [(e.dxf.handle, e.dxftype()) for b in drawing.blocks for e in b]
    audit = drawing.audit()
    if audit.errors or any(f.code != AuditError.INVALID_OWNER_HANDLE for f in audit.fixes):
        raise Rejected
    if inventory != [(e.dxf.handle, e.dxftype()) for b in drawing.blocks for e in b]:
        raise Rejected
    # AutoCAD stores the last viewed tab here and LibreDWG copies it, so a DWG
    # saved from a layout opens on empty paper space. The plan lives in model space.
    drawing.header["$TILEMODE"] = 1
    original = drawing.dxfversion
    drawing.dxfversion = REVISION.decode()
    drawing.saveas(output, fmt="asc")
    return {"revision": original, "version": ezdxf.__version__}


def main():
    try:
        if len(sys.argv) == 3:
            print(json.dumps(normalize(Path(sys.argv[2]), Path(sys.argv[1]))))
        else:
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
