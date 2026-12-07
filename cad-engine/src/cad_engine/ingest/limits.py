from dataclasses import dataclass

from ..diagnostics import EngineError

MAX_TAGS = 2_000_000
MAX_SOURCE_RECORDS = 500_000
MAX_RECOVERY_BYTES = 16 * 1024 * 1024
MAX_RECOVERY_TAGS = 250_000
MAX_AUDIT_FINDINGS = 10_000
MAX_INSERT_DEPTH = 32
MAX_EXPANSION = 500_000  # Includes INSERT visits and empty array cells.
MAX_RECORDS = 500_000
MAX_PATH_VERTICES = 8_192
MAX_VERTICES = 1_000_000
MAX_HATCH_RINGS = 128
MAX_TEXT = 16_384
MAX_TOTAL_TEXT = 1_000_000
MAX_NAME = 1_024  # UTF-16 units, matching the inspection schema.
MAX_LAYERS = 4_096
MAX_COORDINATE = 1e12


def check_limit(value: int, maximum: int) -> None:
    if value > maximum:
        raise EngineError("LIMIT_EXCEEDED")


@dataclass(slots=True)
class ExpansionBudget:
    visits: int = 0
    vertices: int = 0
    text: int = 0

    def visit(self) -> None:
        self.visits += 1
        check_limit(self.visits, MAX_EXPANSION)

    def vertex(self, path_count: int) -> None:
        check_limit(path_count, MAX_PATH_VERTICES)
        self.vertices += 1
        check_limit(self.vertices, MAX_VERTICES)

    def annotation(self, text: str) -> str:
        check_limit(len(text), MAX_TEXT)
        self.text += len(text)
        check_limit(self.text, MAX_TOTAL_TEXT)
        return text
