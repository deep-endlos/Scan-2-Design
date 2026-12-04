import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["test/**/*.infra.test.ts"],
    testTimeout: 25_000,
    hookTimeout: 25_000,
  },
});
