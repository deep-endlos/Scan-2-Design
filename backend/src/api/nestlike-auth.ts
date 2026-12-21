import type { Request } from "express";
import { z } from "zod";
import { ApiError } from "./errors.js";

const sessionSchema = z.object({
  user: z.object({
    _id: z.string().min(1),
    s2dVerified: z.boolean(),
  }),
});

export type AuthenticateAccount = (request: Request) => Promise<string>;

/** Reuse the existing customer access cookie and the NestLIKE session endpoint. */
export function createNestlikeAuthenticator(
  authOrigin: string,
  fetchSession: typeof fetch = fetch,
): AuthenticateAccount {
  const sessionUrl = new URL("/api/auth/me", authOrigin);
  return async (request) => {
    const accessCookie = request
      .get("Cookie")
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("accessToken="));
    if (!accessCookie)
      throw new ApiError(
        401,
        "AUTH_REQUIRED",
        "Sign in to your NestLIKE account.",
        {
          authCode: "MISSING_ACCESS_TOKEN",
        },
      );
    let response: globalThis.Response;
    try {
      response = await fetchSession(sessionUrl, {
        headers: { Cookie: accessCookie, Accept: "application/json" },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw new ApiError(
        503,
        "INTERNAL_ERROR",
        "NestLIKE sign-in is temporarily unavailable.",
      );
    }
    const payload: unknown = await response.json().catch(() => undefined);
    if (response.status === 401) {
      const reason = z.object({ code: z.string() }).safeParse(payload);
      throw new ApiError(
        401,
        "AUTH_REQUIRED",
        "Sign in to your NestLIKE account.",
        {
          authCode: reason.success ? reason.data.code : "INVALID_SESSION",
        },
      );
    }
    const session = sessionSchema.safeParse(payload);
    if (!response.ok || !session.success)
      throw new ApiError(
        503,
        "INTERNAL_ERROR",
        "NestLIKE sign-in is temporarily unavailable.",
      );
    if (!session.data.user.s2dVerified)
      throw new ApiError(
        403,
        "FORBIDDEN",
        "Complete your Scan to Design verification in NestLIKE.",
      );
    return session.data.user._id;
  };
}
