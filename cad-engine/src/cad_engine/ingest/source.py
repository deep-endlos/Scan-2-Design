"""Verify a private input snapshot and load it through ezdxf."""

import hashlib
import re
from collections import Counter
from dataclasses import dataclass, field
from io import BytesIO, TextIOWrapper
from pathlib import Path

import ezdxf
from ezdxf.audit import Auditor
from ezdxf.document import Drawing
from ezdxf.entities import Dimension
from ezdxf.filemanagement import dxf_stream_info
from ezdxf.layouts import BlockLayout
from ezdxf.lldxf.const import BLK_EXTERNAL, DXFError, DXFStructureError
from ezdxf.lldxf.tagger import ascii_tags_loader
from ezdxf.recover import Recover

from ..contracts.wire import Artifact, DXF_MAX_BYTES
from ..diagnostics import EngineError
from . import limits

SUPPORTED_REVISIONS = frozenset({
    "AC1009", "AC1012", "AC1014", "AC1015", "AC1018", "AC1021", "AC1024", "AC1027", "AC1032",
})
HEADER_FIELDS = {"$ACADVER", "$INSUNITS", "$LUNITS", "$MEASUREMENT", "$DIMLFAC"}
HANDLE = re.compile(r"[0-9A-F]{1,16}")


def is_local_block(block: BlockLayout | None) -> bool:
    if block is None:
        return False
    definition = block.block
    return not (definition.is_xref or definition.is_xref_overlay or definition.dxf.flags & BLK_EXTERNAL or definition.dxf.get("xref_path", ""))


def verified_bytes(path: Path, artifact: Artifact) -> bytes:
    try:
        if not path.is_file() or path.is_symlink() or path.stat().st_size != artifact["sizeBytes"]:
            raise EngineError("ARTIFACT_MISMATCH")
        with path.open("rb") as source:
            contents = source.read(min(artifact["sizeBytes"], DXF_MAX_BYTES) + 1)
    except OSError:
        raise EngineError("ARTIFACT_MISMATCH") from None
    if len(contents) != artifact["sizeBytes"] or hashlib.sha256(contents).hexdigest() != artifact["sha256"]:
        raise EngineError("ARTIFACT_MISMATCH")
    if contents.startswith((b"AutoCAD Binary DXF", b"AC10")) or b"\x00" in contents:
        raise EngineError("UNSUPPORTED_FORMAT")
    return contents


@dataclass(slots=True)
class AuthoredEntity:
    entity_type: str
    section: str
    owner: str | None = None
    layer: str = "0"
    paper: bool = False
    layout: str | None = None
    # File-order position among BLOCKS and ENTITIES records, and the containing
    # block for BLOCKS records. Used only to derive a reference for an entity
    # that has no authored handle.
    ordinal: int = -1
    block: str | None = None


@dataclass(slots=True)
class SourceInventory:
    header: dict[str, str] = field(default_factory=dict)
    entities: dict[str, AuthoredEntity] = field(default_factory=dict)
    unhandled: int = 0
    unhandled_entities: list[AuthoredEntity] = field(default_factory=list)
    tags: int = 0
    missing_eof: bool = False
    encoding: str = "cp1252"


class BoundedTagStream(TextIOWrapper):
    def readline(self, size: int = -1) -> str:
        limit = limits.MAX_TEXT + 2
        line = super().readline(limit if size < 0 else min(size, limit))
        limits.check_limit(len(line.removesuffix("\n")), limits.MAX_TEXT)
        return line


def inspect_source(contents: bytes) -> SourceInventory:
    """Use ezdxf's tag reader to bound input and capture pre-repair identity."""
    inventory = SourceInventory()
    section = ""
    seen_sections: set[str] = set()
    next_section = False
    variable = ""
    authored: AuthoredEntity | None = None
    authored_handle: str | None = None
    in_control = 0
    count = 0
    ordinal = 0
    block: str | None = None
    block_header = False
    eof = False

    def finish_entity() -> None:
        if authored is None:
            return
        if authored_handle is None:
            inventory.unhandled += 1
            inventory.unhandled_entities.append(authored)
        elif authored_handle in inventory.entities:
            raise EngineError("DXF_PARSE_FAILED")
        else:
            inventory.entities[authored_handle] = authored

    with BoundedTagStream(BytesIO(contents), encoding="latin-1") as stream:
        for code, raw in ascii_tags_loader(stream, skip_comments=False):
            inventory.tags += 1
            limits.check_limit(inventory.tags, limits.MAX_TAGS)
            if code == 999:
                continue
            value = raw.strip()
            if next_section:
                if code != 2 or not value or value in seen_sections:
                    raise EngineError("DXF_PARSE_FAILED")
                section = value
                seen_sections.add(section)
                next_section = False
            elif code == 0:
                finish_entity()
                authored, authored_handle, in_control = None, None, 0
                block_header = section == "BLOCKS" and value == "BLOCK"
                if block_header or value == "ENDBLK":
                    block = None
                if value == "SECTION" and not section:
                    next_section = True
                elif value == "ENDSEC" and section:
                    section = ""
                elif value == "EOF" and not section:
                    eof = True
                    break
                elif section and section != "HEADER" and value not in {"SECTION", "ENDSEC", "EOF"}:
                    count += 1
                    limits.check_limit(count, limits.MAX_SOURCE_RECORDS)
                    if section in {"BLOCKS", "ENTITIES"} and value not in {"BLOCK", "ENDBLK", "SEQEND", "VERTEX"}:
                        authored = AuthoredEntity(value, section, ordinal=ordinal,
                                                  block=block if section == "BLOCKS" else None)
                        ordinal += 1
                elif not seen_sections:
                    raise EngineError("UNSUPPORTED_FORMAT")
                else:
                    raise EngineError("DXF_PARSE_FAILED")
            elif section == "HEADER":
                if code == 9:
                    variable = value
                elif variable in HEADER_FIELDS:
                    if variable in inventory.header:
                        raise EngineError("DXF_PARSE_FAILED")
                    inventory.header[variable] = value
                    variable = ""
            elif block_header and code == 2 and block is None:
                block = value
            elif authored is not None:
                if code == 102 and value.startswith("{"):
                    in_control += 1
                elif code == 102 and value == "}":
                    in_control = max(0, in_control - 1)
                elif not in_control:
                    if code == 5 and authored_handle is None and HANDLE.fullmatch(value.upper()) and int(value, 16):
                        authored_handle = value.upper()
                    elif code == 330 and authored.owner is None:
                        authored.owner = value.upper()
                    elif code == 8:
                        authored.layer = value
                    elif code == 67:
                        authored.paper = value == "1"
                    elif code == 410:
                        authored.layout = value
            elif not section:
                raise EngineError("DXF_PARSE_FAILED" if seen_sections else "UNSUPPORTED_FORMAT")

        if section or next_section or "HEADER" not in seen_sections or "ENTITIES" not in seen_sections:
            raise EngineError("DXF_PARSE_FAILED" if seen_sections else "UNSUPPORTED_FORMAT")
        if not eof:
            inventory.missing_eof = True
        else:
            for trailing in iter(lambda: stream.read(65536), ""):
                if trailing.strip():
                    raise EngineError("DXF_PARSE_FAILED")
    return inventory


class BoundedAuditor(Auditor):
    def add_error(self, *args, **kwargs) -> None:
        limits.check_limit(len(self.errors) + len(self.fixes) + 1, limits.MAX_AUDIT_FINDINGS)
        super().add_error(*args, **kwargs)

    def fixed_error(self, *args, **kwargs) -> None:
        limits.check_limit(len(self.errors) + len(self.fixes) + 1, limits.MAX_AUDIT_FINDINGS)
        super().fixed_error(*args, **kwargs)

    def check_block_reference_cycles(self) -> None:
        # The stock detector recursively rescans the block graph. The reader
        # instead checks cycles on its bounded, source-reachable traversal.
        pass

    def trash(self, entity) -> None:
        if isinstance(entity, Dimension) and entity.dxf.get("geometry", "*") not in self.doc.blocks:
            # Missing display graphics still leave usable dimension definition points.
            return
        super().trash(entity)


def decode(contents: bytes, expected_revision: str) -> tuple[Drawing, SourceInventory, bool, dict[int, int]]:
    try:
        inventory = inspect_source(contents)
        revision = inventory.header.get("$ACADVER", "")
        if not re.fullmatch(r"AC[0-9]{4}", revision):
            raise EngineError("DXF_PARSE_FAILED")
        if revision != expected_revision:
            raise EngineError("ARTIFACT_MISMATCH")
        if revision not in SUPPORTED_REVISIONS:
            raise EngineError("UNSUPPORTED_FORMAT")

        with TextIOWrapper(BytesIO(contents), encoding="latin-1") as stream:
            inventory.encoding = dxf_stream_info(stream).encoding

        recovered = False
        fixes: Counter[int] = Counter()
        try:
            if inventory.missing_eof:
                raise DXFStructureError("Missing terminal marker")
            with TextIOWrapper(BytesIO(contents), encoding=inventory.encoding, errors="strict") as stream:
                doc = ezdxf.read(stream)
        except (DXFStructureError, ValueError):
            limits.check_limit(len(contents), limits.MAX_RECOVERY_BYTES)
            limits.check_limit(inventory.tags, limits.MAX_RECOVERY_TAGS)
            recovery = Recover.run(BytesIO(contents), errors="strict")
            limits.check_limit(len(recovery.errors) + len(recovery.fixes), limits.MAX_AUDIT_FINDINGS)
            if recovery.errors:
                raise EngineError("DXF_PARSE_FAILED")
            # This is the load step used by ezdxf.recover.read in the pinned
            # release. Audit separately so both decoding paths use our budget.
            doc = Drawing()
            doc._load_section_dict(recovery.section_dict)
            fixes.update(code for code, _ in recovery.fixes)
            recovered = True

        if doc.loaded_dxfversion != revision:
            raise EngineError("DXF_PARSE_FAILED")
        auditor = BoundedAuditor(doc)
        auditor.run()
        if auditor.errors:
            raise EngineError("DXF_PARSE_FAILED")
        fixes.update(entry.code for entry in auditor.fixes)
        return doc, inventory, recovered, dict(fixes)
    except RecursionError:
        raise EngineError("LIMIT_EXCEEDED") from None
    except (DXFError, ValueError, IndexError, KeyError, TypeError, AttributeError, OverflowError, ZeroDivisionError, AssertionError):
        raise EngineError("DXF_PARSE_FAILED") from None
