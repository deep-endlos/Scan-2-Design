import { mkdir, readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { model: { type: "boolean" }, chrome: { type: "string" } },
});
if (positionals.length !== 2)
  throw new Error(
    "Usage: capture.mjs [--model] [--chrome path] detailed-report.json ignored-output-directory",
  );
const [report, output] = positionals;
const allowedOutput = fileURLToPath(
  new URL("../../cad-benchmark-results/", import.meta.url),
);
const outputPath = resolve(output);
const relativeOutput = relative(allowedOutput, outputPath);
if (
  relativeOutput === ".." ||
  relativeOutput.startsWith(`..${sep}`) ||
  isAbsolute(relativeOutput)
)
  throw new Error(
    "Save CAD captures under the ignored cad-benchmark-results directory.",
  );
const text = (await readFile(report, "utf8")).replace(/^\uFEFF/, "");
const { source, architecture } = JSON.parse(text);
if (!source.layerPreview || !Array.isArray(source.layers))
  throw new Error("Capture requires a report written with --detailed.");
await mkdir(outputPath, { recursive: true });
// Only the existing component inputs are sent to the localhost browser.
const data = JSON.stringify({
  source: {
    layers: source.layers,
    units: source.units,
    unitSource: source.unitSource,
    boundsInDrawingUnits: source.boundsInDrawingUnits,
    layerPreview: source.layerPreview,
  },
  architecture: { level: architecture.level },
});
const server = await createServer({
  configFile: false,
  root: fileURLToPath(new URL("../", import.meta.url)),
  oxc: { jsx: { runtime: "automatic" } },
  server: { host: "127.0.0.1", port: 0 },
  plugins: [
    {
      name: "local-benchmark-data",
      configureServer(vite) {
        vite.middlewares.use(
          "/cad-benchmark-evidence",
          (_request, response) => {
            response.setHeader("content-type", "application/json");
            response.setHeader("cache-control", "no-store");
            response.end(data);
          },
        );
      },
    },
  ],
});
let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  browser = await chromium.launch({
    executablePath: values.chrome,
    args: ["--disable-background-networking"],
  });
  const page = await browser.newPage({
    viewport: { width: 1360, height: 1000 },
  });
  const browserErrors = [];
  page.on("pageerror", (error) => browserErrors.push(error));
  const origin = `http://127.0.0.1:${address.port}`;
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await page.goto(`${origin}/cad-benchmark/${values.model ? "?model" : ""}`);
  for (const kind of ["source", ...(architecture.level ? ["editor"] : [])]) {
    const viewport = page.locator(`[data-capture="${kind}"] .sd2d-canvas`);
    await viewport.locator("canvas").first().waitFor();
    await viewport.screenshot({ path: resolve(outputPath, `${kind}.png`) });
  }
  if (values.model && architecture.level) {
    await page.locator('body[data-model-ready="true"]').waitFor();
    await page
      .locator('[data-capture="model"] canvas')
      .screenshot({ path: resolve(outputPath, "model.png") });
  }
  if (browserErrors.length)
    throw new AggregateError(browserErrors, "Benchmark browser errors");
} finally {
  await browser?.close();
  await server.close();
}
