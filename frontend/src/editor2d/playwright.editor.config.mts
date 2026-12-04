import { defineConfig } from "@playwright/test";

const executablePath = process.env.SD_EDITOR_BROWSER_EXECUTABLE;
const existingServer = process.env.SD_EDITOR_STORIES_URL;
const baseURL = existingServer ?? "http://127.0.0.1:4183";

export default defineConfig({
  testDir: "./stories",
  outputDir: "./test-results",
  testMatch: "**/*.spec.ts",
  use: {
    baseURL,
    viewport: { width: 1240, height: 900 },
    launchOptions: executablePath ? { executablePath } : {},
  },
  ...(existingServer
    ? {}
    : {
        webServer: {
          command:
            "vite --config stories/vite.config.mts --host 127.0.0.1 --port 4183 --strictPort",
          url: baseURL,
        },
      }),
});
