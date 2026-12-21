import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: process.env.SD_CATALOGUE_ACCEPTANCE
    ? "catalogue.spec.ts"
    : process.env.SD_STUDIO_ACCEPTANCE
      ? "studio.spec.ts"
      : process.env.SD_CAD_ACCEPTANCE
        ? "cad.spec.ts"
        : "product.spec.ts",
  outputDir: process.env.SD_PRODUCT_OUTPUT_DIR ?? "../test-results/product",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  workers: 1,
  use: {
    baseURL: process.env.SD_PRODUCT_URL ?? "http://127.0.0.1:5173",
    browserName: "chromium",
    channel:
      process.env.SD_PRODUCT_BROWSER === "chromium" ||
      process.env.SD_PRODUCT_BROWSER === "msedge"
        ? process.env.SD_PRODUCT_BROWSER
        : "chrome",
    viewport: { width: 1440, height: 950 },
    trace: "retain-on-failure",
    launchOptions: {
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
  },
  ...(process.env.SD_COMPOSE_CHECKPOINT
    ? {}
    : { grepInvert: /@compose-(seed|resume)/ }),
});
