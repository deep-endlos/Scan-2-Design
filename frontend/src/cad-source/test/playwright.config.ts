import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "viewer.spec.ts",
  workers: 1,
  timeout: 75_000,
  outputDir: "../../../test-results/cad-source",
  use: {
    baseURL: process.env.CAD_TEST_ORIGIN ?? "http://127.0.0.1:4199",
    viewport: { width: 1200, height: 900 },
    deviceScaleFactor: 2,
    launchOptions: {
      ...(process.env.CAD_CHROME
        ? { executablePath: process.env.CAD_CHROME }
        : {}),
      args: [
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader",
      ],
    },
  },
});
