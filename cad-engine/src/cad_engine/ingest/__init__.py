from pathlib import Path
from typing import Protocol

from ..contracts.wire import IngestedDrawing, Request
from ..diagnostics import EngineError


class CadReader(Protocol):
    def __call__(self, input_path: Path, request: Request) -> IngestedDrawing: ...


def read_dxf(input_path: Path, request: Request) -> IngestedDrawing:
    """Agent 10 plugs in the ezdxf reader, preserving this callable."""
    raise EngineError("NOT_IMPLEMENTED")
