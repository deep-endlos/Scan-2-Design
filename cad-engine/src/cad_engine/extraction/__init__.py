from ..contracts.wire import ExtractionReady, IngestedDrawing, Request, ReviewRequired
from ..diagnostics import EngineError


def extract_drawing(drawing: IngestedDrawing, request: Request) -> ExtractionReady | ReviewRequired:
    """Agent 11 returns a review decision or a registered canonical document."""
    raise EngineError("NOT_IMPLEMENTED")
