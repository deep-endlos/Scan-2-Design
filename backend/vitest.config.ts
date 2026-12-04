import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "src/**/*.test.ts", "review/**/*.test.ts"],
    exclude: ["test/**/*.infra.test.ts"],
  },
});
