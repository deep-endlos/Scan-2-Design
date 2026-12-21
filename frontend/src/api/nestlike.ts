import { apiErrorSchema } from "@scan-design/shared";

function configuredUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    const url = new URL(value);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return undefined;
    return url;
  } catch {
    return undefined;
  }
}

const authOrigin = configuredUrl(import.meta.env.VITE_SD_NESTLIKE_AUTH_ORIGIN);
export const nestlikeAuthConfigured = !!authOrigin;
export const nestlikeLoginUrl = configuredUrl(
  import.meta.env.VITE_SD_NESTLIKE_LOGIN_URL,
)?.href;
export const accountCredentials = authOrigin
  ? ("include" as const)
  : ("same-origin" as const);

/** Raised when the local session ends, so the sign-in gate can take over. */
export const SIGNED_OUT_EVENT = "sd:signed-out";

let refreshPromise: Promise<boolean> | undefined;

export function refreshNestlikeSession(authCode: unknown): Promise<boolean> {
  if (!["TOKEN_EXPIRED", "MISSING_ACCESS_TOKEN"].includes(String(authCode)))
    return Promise.resolve(false);
  // Without an external NestLIKE origin this service holds the session itself.
  const path = "/api/auth/refresh";
  refreshPromise ??= fetch(authOrigin ? new URL(path, authOrigin) : path, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    redirect: "error",
  })
    .then(
      (response) => response.ok,
      () => false,
    )
    .finally(() => {
      refreshPromise = undefined;
    });
  return refreshPromise;
}

export async function fetchWithNestlikeSession(
  url: string,
  init: RequestInit = {},
) {
  const options = { ...init, credentials: accountCredentials };
  const response = await fetch(url, options);
  if (response.status !== 401) return response;
  const payload: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  const parsed = apiErrorSchema.safeParse(payload);
  const details = parsed.success ? parsed.data.error.details : undefined;
  const authCode =
    details && typeof details === "object" && !Array.isArray(details)
      ? details.authCode
      : undefined;
  if (await refreshNestlikeSession(authCode)) return fetch(url, options);
  if (!authOrigin && url !== "/api/auth/me" && typeof window !== "undefined")
    window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
  return response;
}
