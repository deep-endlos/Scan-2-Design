import {
  API_BASE_PATH,
  apiErrorSchema,
  apiRoutes,
  type ApiRequestBody,
  type ApiResponseBody,
  type ApiRoutes,
  type ErrorBody,
  type ListProjectsQuery,
} from "@scan-design/shared";

type HttpRoute = Exclude<keyof ApiRoutes, "projectEvents">;
type Parameters<Path extends string> =
  Path extends `${string}:${infer Name}/${infer Rest}`
    ? Name | Parameters<Rest>
    : Path extends `${string}:${infer Name}`
      ? Name
      : never;
type RouteParams<K extends HttpRoute> = Parameters<ApiRoutes[K]["path"]>;
type RequestOptions<K extends HttpRoute> = { signal?: AbortSignal } & ([
  RouteParams<K>,
] extends [never]
  ? unknown
  : { params: Record<RouteParams<K>, string> }) &
  ([ApiRequestBody<K>] extends [never]
    ? unknown
    : { body: ApiRequestBody<K> }) &
  (K extends "listProjects" ? { query?: ListProjectsQuery } : unknown);

export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: ErrorBody,
  ) {
    super(body.message);
  }
}

export function errorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Something went wrong. Try again.";
}

const origin =
  (import.meta.env.VITE_SD_API_ORIGIN as string | undefined)?.replace(
    /\/$/,
    "",
  ) ?? "";
const base = origin + API_BASE_PATH;

export function projectEventsUrl(id: string) {
  return (
    base + apiRoutes.projectEvents.path.replace(":id", encodeURIComponent(id))
  );
}

export async function request<K extends HttpRoute>(
  name: K,
  options: RequestOptions<K>,
): Promise<ApiResponseBody<K>> {
  const route = apiRoutes[name];
  const params =
    "params" in options ? (options.params as Record<string, string>) : {};
  const path = route.path.replace(/:(\w+)/g, (_, key: string) =>
    encodeURIComponent(params[key]!),
  );
  const query = new URLSearchParams();
  if ("query" in options && options.query) {
    for (const [key, value] of Object.entries(options.query)) {
      if (value !== undefined) query.set(key, String(value));
    }
  }
  const init: RequestInit = { method: route.method, cache: "no-store" };
  if (options.signal) init.signal = options.signal;
  if ("body" in options) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(options.body);
  }
  const response = await fetch(
    base + path + (query.size ? `?${query}` : ""),
    init,
  );
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = apiErrorSchema.safeParse(payload);
    if (parsed.success)
      throw new RequestError(response.status, parsed.data.error);
    throw new Error(
      `The Scan To Design API returned HTTP ${response.status}. Check that the local API is running.`,
    );
  }
  const schema = (
    route.responses as Record<number, { parse: (value: unknown) => unknown }>
  )[response.status];
  if (!schema)
    throw new Error("The Scan To Design API returned an unexpected response.");
  return schema.parse(payload) as ApiResponseBody<K>;
}
