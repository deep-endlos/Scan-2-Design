import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "viewer.spec.ts",
  outputDir: "./test-results",
  workers: 1,
  timeout: 45_000,
  use: {
    browserName: "chromium",
    channel: "chrome",
    baseURL: "http://127.0.0.1:5184",
    viewport: { width: 800, height: 600 },
    deviceScaleFactor: 1,
    launchOptions: {
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
  },
  webServer: {
    command:
      "node ../../../node_modules/vite/bin/vite.js --config vite.config.mts --host 127.0.0.1 --port 5184 --strictPort",
    url: "http://127.0.0.1:5184",
  },
});
