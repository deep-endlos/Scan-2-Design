import type { ErrorBody, ErrorCode } from "@scan-design/shared";
import type { z } from "zod";

export class ApiError extends Error {
  readonly body: ErrorBody;

  constructor(
    readonly status: number,
    code: ErrorCode,
    message: string,
    details?: ErrorBody["details"],
  ) {
    super(message);
    this.body = {
      code,
      message,
      ...(details === undefined ? {} : { details }),
    };
  }
}

export function parse<S extends z.ZodType>(
  schema: S,
  value: unknown,
): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new ApiError(400, "INVALID_REQUEST", "Check the request fields.", {
    issues: result.error.issues.map(({ path, message }) => ({
      path: path.map(String),
      message,
    })),
  });
}

export function conflict(version: number | null) {
  return new ApiError(
    409,
    "VERSION_CONFLICT",
    "The current floorplan has changed.",
    { currentVersion: version },
  );
}

export function invalidTransition(
  message = "The project cannot perform this action at its current stage.",
) {
  return new ApiError(409, "INVALID_TRANSITION", message);
}
