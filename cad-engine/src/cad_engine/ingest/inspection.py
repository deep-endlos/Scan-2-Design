from ..contracts.wire import IngestedDrawing, InspectionReady, Request, ReviewRequired
from ..diagnostics import EngineError


def inspect_drawing(drawing: IngestedDrawing, request: Request) -> InspectionReady | ReviewRequired:
    """Agent 10 returns the inspection decision from the frozen records."""
    raise EngineError("NOT_IMPLEMENTED")
