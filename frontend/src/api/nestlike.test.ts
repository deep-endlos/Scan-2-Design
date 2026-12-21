import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("refreshes the existing NestLIKE session once and replays concurrent API requests", async () => {
  vi.stubEnv("VITE_SD_NESTLIKE_AUTH_ORIGIN", "https://auth.example.invalid");
  let refreshed = false;
  let refreshes = 0;
  const fetch = vi.fn(async (url: string | URL, options?: RequestInit) => {
    expect(options?.credentials).toBe("include");
    if (String(url).endsWith("/api/auth/refresh")) {
      refreshes++;
      expect(options?.method).toBe("POST");
      await new Promise((resolve) => setTimeout(resolve, 10));
      refreshed = true;
      return Response.json({ success: true });
    }
    if (!refreshed) {
      return Response.json(
        {
          error: {
            code: "AUTH_REQUIRED",
            message: "Sign in",
            details: { authCode: "TOKEN_EXPIRED" },
          },
        },
        { status: 401 },
      );
    }
    return Response.json({ items: [] });
  });
  vi.stubGlobal("fetch", fetch);
  const { fetchWithNestlikeSession } = await import("./nestlike");
  const [first, second] = await Promise.all([
    fetchWithNestlikeSession("/api/v1/scan-design/projects"),
    fetchWithNestlikeSession("/api/v1/scan-design/projects"),
  ]);
  expect(first.ok).toBe(true);
  expect(second.ok).toBe(true);
  expect(refreshes).toBe(1);
});
