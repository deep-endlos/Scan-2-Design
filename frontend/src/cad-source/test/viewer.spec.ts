import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { toCadPlanCamera } from "@scan-design/shared";
import type { HarnessInput } from "./harness";
import {
  annotationDrawing,
  denseDrawing,
  geometryDrawing,
  testShx,
} from "./controls";

const root = new URL("../../../../", import.meta.url);
const output = new URL("cad-benchmark-results/source-viewer/", root);
const fixturePath = (path: string) => new URL(path, root);
const fileFixtures = {
  rectangle: [
    "datasets/cad/sample_rectangle_centerline_mm.dxf",
    "AC1024",
    "4379b022a0dd9ce3a61e68d5d832f510b381a0c67ddbbd84e04192a3c47b4484",
  ],
  house: [
    "datasets/cad/sample_house_mm.dxf",
    "AC1024",
    "593dcd633a85fab38684d77cb5be550410a42c213bbbd615637a433d2c5acf7b",
  ],
  office: [
    "datasets/cad/704.dxf",
    "AC1014",
    "ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759",
  ],
} as const;

function input(id: string, bytes: Buffer, dxfRevision: string): HarnessInput {
  return {
    id,
    artifact: {
      sourceKind: "dxf",
      sizeBytes: bytes.length,
      dxfRevision,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
  };
}

async function openHarness(page: Page) {
  const external: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (entry) => {
    if (entry.type() === "error") errors.push(entry.text());
  });
  await page.context().route("**/*", (route) => {
    const origin = process.env.CAD_TEST_ORIGIN ?? "http://127.0.0.1:4199";
    if (new URL(route.request().url()).origin === origin)
      return route.fallback();
    external.push(route.request().url());
    return route.abort();
  });
  await page.goto("/src/cad-source/test/harness.html");
  await page.waitForFunction(() => !!window.cadTest);
  return { external, errors };
}

async function select(page: Page, value: HarnessInput | null) {
  await page.evaluate((next) => window.cadTest.select(next), value);
}

async function ready(page: Page) {
  const fit = page.getByRole("button", { name: "Fit drawing" });
  await expect(fit.or(page.getByRole("alert"))).toBeVisible({
    timeout: 35_000,
  });
  await expect(fit).toBeVisible({ timeout: 1000 });
  await expect(page.locator("iframe")).toHaveCount(1);
}

async function benchmark(page: Page) {
  return page.evaluate(async () => {
    const { view, readyMs } = window.cadTest;
    if (!view?.modelViewport) throw new Error("No model-space view.");
    const canvas = document
      .querySelector("iframe")!
      .contentDocument!.querySelector("canvas")!;
    const camera = view.modelViewport.getCamera();
    const deltas = await new Promise<number[]>((resolve) => {
      let previous = performance.now();
      const times: number[] = [];
      const tick = (now: number) => {
        times.push(now - previous);
        previous = now;
        view.pan({
          x: times.length % 2 ? 2 : -2,
          y: times.length % 2 ? 1 : -1,
        });
        if (times.length < 45) requestAnimationFrame(tick);
        else resolve(times.slice(1));
      };
      requestAnimationFrame(tick);
    });
    view.modelViewport.setCamera(camera);
    deltas.sort((a, b) => a - b);
    return {
      readyMs,
      camera,
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      layers: view.getLayers().length,
      layouts: view.getLayouts().length,
      frameP50Ms: deltas[Math.floor(deltas.length * 0.5)],
      frameP95Ms: deltas[Math.ceil(deltas.length * 0.95) - 1],
    };
  });
}

test("verifies original and derived bytes, renews signed access, retries, and discards stale loads", async ({
  page,
}) => {
  const { external, errors } = await openHarness(page);
  const bytes = await readFile(
    fixturePath("shared/fixtures/dxf/simple-centerline.dxf"),
  );
  const source = input("original", bytes, "AC1015");
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/local-fixture/stale", async (route) => {
    await waiting;
    await route.fulfill({ body: bytes }).catch(() => undefined);
  });
  let fail = true;
  await page.route("**/local-fixture/original*", async (route) => {
    if (fail)
      await route.fulfill({
        body: Buffer.from(bytes).fill(0, bytes.length - 8),
      });
    else await route.fulfill({ body: bytes });
  });
  const requested = page.waitForRequest((request) =>
    request.url().endsWith("/local-fixture/stale"),
  );
  await select(page, { ...source, id: "stale" });
  try {
    await requested;
    await select(page, source);
    await expect(page.getByRole("alert")).toContainText(
      "could not be downloaded or verified",
    );
    await expect(page.locator("iframe")).toHaveCount(0);
    fail = false;
    await page.getByRole("button", { name: "Retry drawing" }).click();
    await ready(page);
  } finally {
    release();
  }

  const derived: HarnessInput = {
    ...source,
    id: "derived",
    expire: true,
    artifact: {
      ...source.artifact,
      sourceKind: "dwg",
      conversion: {
        provider: "libredwg",
        providerVersion: "test-only",
        originalSha256: "a".repeat(64),
        originalRevision: "AC1015",
      },
    },
  };
  const urls: string[] = [];
  await page.route("**/local-fixture/derived*", async (route) => {
    urls.push(new URL(route.request().url()).search);
    await route.fulfill({ body: bytes });
  });
  await select(page, { ...derived, renewWith: source.artifact });
  await expect(page.getByRole("alert")).toContainText(
    "could not be downloaded or verified",
  );
  expect(urls).toEqual([]);
  await select(page, { ...derived, id: "derived-accepted" });
  await ready(page);
  expect(urls).toEqual(["?renewed"]);
  await select(page, null);
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(await page.evaluate(() => window.cadTest.view)).toBeNull();
  expect(external).toEqual([]);
  expect(
    errors.filter((error) => !error.includes("Failed to load resource")),
  ).toEqual([]);
});

test("keeps an orthographic CSS-pixel camera across pan, zoom, resize and paper switches", async ({
  page,
}) => {
  const { external } = await openHarness(page);
  const bytes = await readFile(
    fixturePath("shared/fixtures/dxf/simple-centerline.dxf"),
  );
  await page.route("**/local-fixture/camera", (route) =>
    route.fulfill({ body: bytes }),
  );
  await select(page, input("camera", bytes, "AC1015"));
  await ready(page);
  const check = await page.evaluate(() => {
    const view = window.cadTest.view!;
    const camera = view.modelViewport!;
    const target = {
      centerWcs: { x: -385.5, y: 142.25 },
      drawingUnitsPerCssPixel: 3.75,
    };
    let updates = 0;
    const unsubscribe = camera.onCameraChange(() => {
      updates += 1;
    });
    camera.setCamera(target);
    const canvas = document
      .querySelector("iframe")!
      .contentDocument!.querySelector("canvas")!;
    const points = [
      { x: -449, y: 175 },
      { x: 124, y: -180 },
      { x: -50, y: 90 },
    ];
    const landmarks = points.map((point) => ({
      point,
      screen: view.drawingToCss(point),
      roundTrip: view.cssToDrawing(view.drawingToCss(point)),
    }));
    Object.assign(window.cadTest, { getUpdates: () => updates, unsubscribe });
    return {
      target,
      actual: camera.getCamera(),
      landmarks,
      size: { width: canvas.clientWidth, height: canvas.clientHeight },
    };
  });
  expect(check.actual.centerWcs.x).toBeCloseTo(check.target.centerWcs.x, 6);
  expect(check.actual.centerWcs.y).toBeCloseTo(check.target.centerWcs.y, 6);
  expect(check.actual.drawingUnitsPerCssPixel).toBeCloseTo(3.75, 6);
  for (const { point, screen, roundTrip } of check.landmarks) {
    expect(screen.x).toBeCloseTo(
      check.size.width / 2 + (point.x + 385.5) / 3.75,
      5,
    );
    expect(screen.y).toBeCloseTo(
      check.size.height / 2 - (point.y - 142.25) / 3.75,
      5,
    );
    expect(roundTrip.x).toBeCloseTo(point.x, 6);
    expect(roundTrip.y).toBeCloseTo(point.y, 6);
  }
  await page.evaluate(() => window.cadTest.resize(900, 650));
  await expect
    .poll(() =>
      page
        .frameLocator("iframe")
        .locator("canvas")
        .first()
        .evaluate((canvas) => canvas.clientWidth),
    )
    .toBe(900);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.cadTest.view!.modelViewport!.getCamera()
            .drawingUnitsPerCssPixel,
      ),
    )
    .toBeCloseTo(3.75, 5);
  await page.evaluate(() => {
    window.cadTest.view!.pan({ x: 20, y: -12 });
    window.cadTest.view!.zoom(2);
  });
  const after = await page.evaluate(() =>
    window.cadTest.view!.modelViewport!.getCamera(),
  );
  expect(after.centerWcs.x).toBeCloseTo(-460.5, 5);
  expect(after.centerWcs.y).toBeCloseTo(97.25, 5);
  expect(after.drawingUnitsPerCssPixel).toBeCloseTo(1.875, 5);

  const iframeBox = (await page.locator("iframe").boundingBox())!;
  await page.mouse.move(iframeBox.x + 240, iframeBox.y + 240);
  await page.mouse.down();
  await page.mouse.move(iframeBox.x + 290, iframeBox.y + 270, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(
        () => window.cadTest.view!.modelViewport!.getCamera().centerWcs.x,
      ),
    )
    .not.toBeCloseTo(after.centerWcs.x, 2);
  await page.mouse.wheel(0, -180);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.cadTest.view!.modelViewport!.getCamera()
            .drawingUnitsPerCssPixel,
      ),
    )
    .toBeLessThan(1.875);
  const beforeKey = await page.evaluate(
    () => window.cadTest.view!.modelViewport!.getCamera().centerWcs.x,
  );
  await page
    .frameLocator("iframe")
    .locator("canvas")
    .first()
    .press("ArrowLeft");
  await expect
    .poll(() =>
      page.evaluate(
        () => window.cadTest.view!.modelViewport!.getCamera().centerWcs.x,
      ),
    )
    .toBeLessThan(beforeKey);
  await page.getByRole("button", { name: "High contrast" }).click();
  await expect(
    page.getByRole("button", { name: "High contrast" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByText("Layers", { exact: true }).click();
  await page.getByRole("checkbox", { name: "A-WALL" }).uncheck();
  expect(
    await page.evaluate(
      () =>
        window.cadTest
          .view!.getLayers()
          .find((layer) => layer.name === "A-WALL")?.visible,
    ),
  ).toBe(false);
  await page.getByRole("checkbox", { name: "A-WALL" }).check();
  const unsubscribed = await page.evaluate(() => {
    const harness = window.cadTest as typeof window.cadTest & {
      unsubscribe: () => void;
      getUpdates: () => number;
    };
    const count = harness.getUpdates();
    harness.unsubscribe();
    window.cadTest.view!.zoom(1.5);
    return new Promise<{ count: number; newCount: number }>((resolve) => {
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          resolve({ count, newCount: harness.getUpdates() }),
        ),
      );
    });
  });
  expect(unsubscribed.count).toBeGreaterThan(0);
  expect(unsubscribed.newCount).toBe(unsubscribed.count);

  const paper = await page.evaluate(
    () =>
      window.cadTest.view!.getLayouts().find(({ space }) => space === "paper")
        ?.name,
  );
  if (paper) {
    await page.getByLabel("Layout").selectOption(paper);
    expect(
      await page.evaluate(() => window.cadTest.view!.modelViewport === null),
    ).toBe(true);
    await page.getByLabel("Layout").selectOption("Model");
    expect(
      await page.evaluate(() => window.cadTest.view!.modelViewport !== null),
    ).toBe(true);
  }
  expect(external).toEqual([]);
});

test("decodes legacy fractions, renders MTEXT stacks and uses a catalogued SHX font", async ({
  page,
}) => {
  const { external } = await openHarness(page);
  const bytes = annotationDrawing();
  await page.route("**/cad-fonts/fonts.json", (route) =>
    route.fulfill({
      json: [
        {
          name: ["Noto Sans", "NotoSans-Regular"],
          file: "NotoSans-Regular.ttf",
          type: "mesh",
        },
        { name: ["cad-control"], file: "cad-control.shx", type: "shx" },
      ],
    }),
  );
  let shxLoads = 0;
  await page.route("**/cad-fonts/cad-control.shx", (route) => {
    shxLoads += 1;
    return route.fulfill({ body: testShx() });
  });
  await page.route("**/local-fixture/annotations", (route) =>
    route.fulfill({ body: bytes }),
  );
  await select(page, input("annotations", bytes, "AC1014"));
  await ready(page);
  await page.evaluate(() => {
    window.cadTest.view!.modelViewport!.setCamera({
      centerWcs: { x: 250, y: 215 },
      drawingUnitsPerCssPixel: 0.5,
    });
  });
  expect(shxLoads).toBeGreaterThan(0);
  const viewer = page.frameLocator("iframe").locator("canvas").first();
  const shot = await viewer.screenshot({ scale: "css" });
  const masks = await page.evaluate(async (png) => {
    const bytes = Uint8Array.from(atob(png), (byte) => byte.charCodeAt(0));
    const bitmap = await createImageBitmap(
      new Blob([bytes], { type: "image/png" }),
    );
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const sample = (x: number, y: number, dy: number) => {
      const screen = window.cadTest.view!.drawingToCss({ x, y });
      const cx = Math.round(screen.x) - 8;
      const cy = Math.round(screen.y) + dy;
      const occupied: number[] = [];
      for (let row = 0; row < 95; row += 1) {
        for (let column = 0; column < 115; column += 1) {
          const offset = 4 * ((cy + row) * bitmap.width + cx + column);
          if ((data[offset] ?? 0) > 130) occupied.push(row * 115 + column);
        }
      }
      return occupied;
    };
    return {
      legacy: sample(80, 320, -65),
      escaped: sample(235, 320, -65),
      question: sample(390, 320, -65),
      shx: sample(80, 200, -65),
      font: sample(235, 200, -65),
      rotated: sample(390, 200, -65),
      stacked: sample(80, 135, -12),
      inline: sample(235, 135, -12),
    };
  }, shot.toString("base64"));
  for (const mask of Object.values(masks))
    expect(mask.length).toBeGreaterThan(20);
  expect(masks.legacy).toEqual(masks.escaped);
  expect(masks.legacy).not.toEqual(masks.question);
  expect(masks.shx).not.toEqual(masks.font);
  expect(masks.rotated).not.toEqual(masks.font);
  expect(masks.stacked).not.toEqual(masks.inline);
  await expect(
    page.getByText("Drawing fidelity warnings", { exact: false }),
  ).toBeVisible();
  expect(external).toEqual([]);
  await mkdir(output, { recursive: true });
  await writeFile(new URL("annotation-control.png", output), shot);
});

test("fits visible geometry on a non-plotting model layer", async ({
  page,
}) => {
  await openHarness(page);
  const bytes = Buffer.from(
    [
      0,
      "SECTION",
      2,
      "HEADER",
      9,
      "$ACADVER",
      1,
      "AC1015",
      0,
      "ENDSEC",
      0,
      "SECTION",
      2,
      "TABLES",
      0,
      "TABLE",
      2,
      "LAYER",
      70,
      1,
      0,
      "LAYER",
      5,
      "20",
      100,
      "AcDbSymbolTableRecord",
      100,
      "AcDbLayerTableRecord",
      2,
      "PLAN",
      70,
      0,
      62,
      7,
      6,
      "CONTINUOUS",
      290,
      0,
      0,
      "ENDTAB",
      0,
      "ENDSEC",
      0,
      "SECTION",
      2,
      "ENTITIES",
      0,
      "LINE",
      5,
      "100",
      8,
      "PLAN",
      10,
      -8500,
      20,
      22000,
      11,
      -8200,
      21,
      22400,
      0,
      "ENDSEC",
      0,
      "EOF",
      "",
    ].join("\n"),
  );
  await page.route("**/local-fixture/noplot", (route) =>
    route.fulfill({ body: bytes }),
  );
  await select(page, input("noplot", bytes, "AC1015"));
  await ready(page);
  const center = await page.evaluate(
    () => window.cadTest.view!.modelViewport!.getCamera().centerWcs,
  );
  expect(center.x).toBeCloseTo(-8350, 0);
  expect(center.y).toBeCloseTo(22200, 0);
});

test("measures a drawing with 50,000 visible line entities", async ({
  page,
}) => {
  const { external } = await openHarness(page);
  const bytes = denseDrawing();
  await page.route("**/local-fixture/dense", (route) =>
    route.fulfill({ body: bytes }),
  );
  await select(page, input("dense", bytes, "AC1015"));
  await ready(page);
  const measurements = await benchmark(page);
  expect(measurements.camera.centerWcs.x).toBeCloseTo(2496, 0);
  expect(external).toEqual([]);
  await mkdir(output, { recursive: true });
  await writeFile(
    new URL("dense-metrics.json", output),
    JSON.stringify(measurements, null, 2),
  );
});

test("renders hatch fill, curves and nested mirrored, rotated and scaled furniture", async ({
  page,
}) => {
  const { external } = await openHarness(page);
  const bytes = geometryDrawing();
  await page.route("**/local-fixture/geometry", (route) =>
    route.fulfill({ body: bytes }),
  );
  await select(page, input("geometry", bytes, "AC1015"));
  await ready(page);
  const shot = await page
    .frameLocator("iframe")
    .locator("canvas")
    .first()
    .screenshot({ scale: "css" });
  await mkdir(output, { recursive: true });
  await writeFile(new URL("geometry-control.png", output), shot);
  const coverage = await page.evaluate(async (png) => {
    const image = Uint8Array.from(atob(png), (byte) => byte.charCodeAt(0));
    const bitmap = await createImageBitmap(
      new Blob([image], { type: "image/png" }),
    );
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext(
      "2d",
    )!;
    ctx.drawImage(bitmap, 0, 0);
    const landmarks = [
      { x: -65, y: 287 },
      { x: -35, y: 335 },
      { x: 110, y: 100 },
      { x: 250, y: 130 },
      { x: 310, y: 100 },
      { x: 450, y: 130 },
      { x: -5, y: 287 },
    ];
    return landmarks.map((point) => {
      const { x, y } = window.cadTest.view!.drawingToCss(point);
      const { data } = ctx.getImageData(
        Math.round(x) - 3,
        Math.round(y) - 3,
        7,
        7,
      );
      return data.some((value, index) => index % 4 === 0 && value > 65);
    });
  }, shot.toString("base64"));
  expect(coverage).toEqual([true, true, true, true, true, true, false]);
  expect(external).toEqual([]);
});

for (const [name, [path, revision, digest]] of Object.entries(fileFixtures)) {
  test(`captures the exact local ${name} fixture and measures its viewer`, async ({
    page,
  }) => {
    test.skip(
      !existsSync(fixturePath(path)),
      "The private benchmark dataset is not present in this worktree.",
    );
    const { external, errors } = await openHarness(page);
    const bytes = await readFile(fixturePath(path));
    const source = input(name, bytes, revision);
    expect(source.artifact.sha256).toBe(digest);
    await page.route(`**/local-fixture/${name}`, (route) =>
      route.fulfill({ body: bytes }),
    );
    await select(page, source);
    await ready(page);
    const canvas = page.frameLocator("iframe").locator("canvas").first();
    await mkdir(output, { recursive: true });
    await canvas.screenshot({
      path: fileURLToPath(new URL(`${name}-fit.png`, output)),
      scale: "css",
    });
    await page.evaluate((fixture) => {
      const { view } = window.cadTest;
      if (!view) throw new Error("No ready CAD view.");
      const model = view.getLayouts().find(({ space }) => space === "model")!;
      if (view.getLayout().space !== "model") view.setLayout(model.name);
      if (fixture === "office")
        view.fitRegion({
          min: { x: -15935, y: 13455 },
          max: { x: -15345, y: 14530 },
        });
      else view.fitDrawing();
    }, name);
    const measurements = await benchmark(page);
    expect(measurements.layers).toBeGreaterThan(1);
    expect(external).toEqual([]);
    await canvas.screenshot({
      path: fileURLToPath(new URL(`${name}-working.png`, output)),
      scale: "css",
    });
    const warnings = await page
      .locator(".cad-source__fidelity p")
      .allTextContents();
    await writeFile(
      new URL(`${name}-metrics.json`, output),
      JSON.stringify({ ...measurements, errors, warnings }, null, 2),
    );

    if (name === "office") {
      const plan = toCadPlanCamera(measurements.camera, {
        sourceId: "office",
        dxfSha256: digest,
        space: "model",
        measurement: { unit: "in", mmPerDrawingUnit: 25.4 },
      });
      const separation = await page.evaluate(() => {
        const view = window.cadTest.view!;
        return (
          view.drawingToCss({ x: -15461, y: 14300 }).x -
          view.drawingToCss({ x: -15830, y: 14300 }).x
        );
      });
      expect(separation * plan.mmPerCssPixel).toBeCloseTo(9372.6, 4);
      const annotation = await page.evaluate(() => {
        const view = window.cadTest.view!;
        const viewport = view.modelViewport!;
        viewport.setCamera({
          centerWcs: { x: -15545, y: 14408 },
          drawingUnitsPerCssPixel: 0.22,
        });
        const canvas = document
          .querySelector("iframe")!
          .contentDocument!.querySelector("canvas")!;
        return {
          camera: viewport.getCamera(),
          width: canvas.clientWidth,
          height: canvas.clientHeight,
        };
      });
      await canvas.screenshot({
        path: fileURLToPath(new URL("office-annotations-working.png", output)),
        scale: "css",
      });
      await writeFile(
        new URL("office-annotations-metrics.json", output),
        JSON.stringify(annotation, null, 2),
      );
      const paper = await page.evaluate(() => {
        const view = window.cadTest.view!;
        const layout = view.getLayouts().find(({ space }) => space === "paper");
        if (layout) view.setLayout(layout.name);
        return layout?.name;
      });
      expect(paper).toBeDefined();
      expect(
        await page.evaluate(() => window.cadTest.view!.modelViewport === null),
      ).toBe(true);
      await canvas.screenshot({
        path: fileURLToPath(new URL("office-paper.png", output)),
        scale: "css",
      });
    }
  });
}
