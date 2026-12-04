import { defineConfig } from "@playwright/test";

const existingServer = process.env.SD_VIEWER_URL;
const baseURL = existingServer ?? "http://127.0.0.1:5184";

export default defineConfig({
  testDir: ".",
  testMatch: "viewer.spec.ts",
  outputDir: "./test-results",
  workers: 1,
  timeout: 45_000,
  use: {
    browserName: "chromium",
    channel: "chrome",
    baseURL,
    viewport: { width: 800, height: 600 },
    deviceScaleFactor: 1,
    launchOptions: {
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
  },
  ...(existingServer
    ? {}
    : {
        webServer: {
          command:
            "node ../../../node_modules/vite/bin/vite.js --config vite.config.mts --host 127.0.0.1 --port 5184 --strictPort",
          url: baseURL,
        },
      }),
});
