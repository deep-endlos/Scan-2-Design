import type { ErrorBody, ErrorCode } from "@scan-design/shared";

export class SourceProcessingError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SourceProcessingError";
  }
}

export function sourceError(error: unknown): ErrorBody {
  if (error instanceof SourceProcessingError)
    return { code: error.code, message: error.message };
  return {
    code: "JOB_FAILED",
    message: "Source processing could not complete.",
  };
}
