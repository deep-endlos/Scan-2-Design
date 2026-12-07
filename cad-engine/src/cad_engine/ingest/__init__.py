from pathlib import Path
from typing import Protocol

from ..contracts.wire import IngestedDrawing, Request


class CadReader(Protocol):
    def __call__(self, input_path: Path, request: Request) -> IngestedDrawing: ...


def read_dxf(input_path: Path, request: Request) -> IngestedDrawing:
    """Return bounded neutral records from the verified ASCII artifact."""
    from .reader import read_dxf as read_verified_dxf

    return read_verified_dxf(input_path, request)
