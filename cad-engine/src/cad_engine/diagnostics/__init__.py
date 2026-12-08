from typing import Literal

ErrorCode = Literal[
    "INVALID_REQUEST", "ARTIFACT_MISMATCH", "DXF_PARSE_FAILED",
    "UNSUPPORTED_FORMAT", "LIMIT_EXCEEDED", "CANCELLED", "ENGINE_FAILURE",
    "NOT_IMPLEMENTED",
]


class EngineError(Exception):
    def __init__(self, code: ErrorCode):
        super().__init__(code)
        self.code = code
