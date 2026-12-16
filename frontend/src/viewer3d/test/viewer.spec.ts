import { expect, test, type Page } from "@playwright/test";

async function openHarness(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.viewerTest));
}

async function waitForReady(page: Page) {
  await expect
    .poll(() => page.evaluate(() => window.viewerTest.stats().ready))
    .toBe(1);
}

for (const fixture of [
  "simple-1bhk",
  "l-shaped-2bhk",
  "with-columns",
] as const) {
  test(`renders ${fixture}`, async ({ page }) => {
    await openHarness(page);
    await page.evaluate((name) => window.viewerTest.mount(name), fixture);
    await waitForReady(page);
    await expect(
      page.getByRole("region", { name: "3D floorplan" }),
    ).toHaveScreenshot(`${fixture}.png`, {
      maxDiffPixelRatio: 0.015,
      timeout: 15_000,
    });
  });
}

test("clicks both wall sides using their metadata, highlights, and updates by ID", async ({
  page,
}) => {
  await openHarness(page);
  await page.evaluate(() => window.viewerTest.mount("picking"));
  await waitForReady(page);
  const canvas = page.getByLabel("3D model", { exact: true });
  for (const fromNorth of [true, false]) {
    const side = fromNorth ? "A" : "B";
    await page.evaluate(
      (north) => window.viewerTest.lookAtBothSides(north),
      fromNorth,
    );
    await canvas.hover();
    await expect
      .poll(() => page.evaluate(() => window.viewerTest.outlinedSides()))
      .toContain(side);
    await canvas.click();
    await expect
      .poll(() => page.evaluate(() => window.viewerTest.report()))
      .toEqual({ kind: "wall", id: "wall_pick", side, levelId: "level_pick" });
  }
  await page.getByRole("button", { name: "Fit to model" }).hover();
  await expect
    .poll(() => page.evaluate(() => window.viewerTest.outlinedSides()))
    .toEqual([]);
  await page.evaluate(() =>
    window.viewerTest.mount("picking", {
      kind: "wall",
      id: "wall_pick",
      side: "A",
      levelId: "level_pick",
    }),
  );
  await expect
    .poll(() => page.evaluate(() => window.viewerTest.outlinedSides()))
    .toEqual(["A"]);
  expect(await page.evaluate(() => window.viewerTest.checkDiff())).toEqual({
    retained: true,
    disposed: true,
    added: true,
    changed: true,
    override: true,
  });
});

test("keeps north up and east right in the top-down camera and toggles the ceiling", async ({
  page,
}) => {
  await openHarness(page);
  await page.evaluate(() => window.viewerTest.mount("l-shaped-2bhk"));
  await waitForReady(page);
  await page.getByRole("button", { name: "Top-down" }).click();
  const { southwest, east, north } = await page.evaluate(() => ({
    southwest: window.viewerTest.project(0.5, 0.5),
    east: window.viewerTest.project(8.5, 0.5),
    north: window.viewerTest.project(0.5, 6.5),
  }));
  expect(east.x).toBeGreaterThan(southwest.x);
  expect(north.y).toBeLessThan(southwest.y);
  const ceiling = page.getByRole("button", { name: "Ceiling" });
  expect(await page.evaluate(() => window.viewerTest.visibleCeilings())).toBe(
    0,
  );
  await ceiling.click();
  await expect(ceiling).toHaveAttribute("aria-pressed", "true");
  expect(
    await page.evaluate(() => window.viewerTest.visibleCeilings()),
  ).toBeGreaterThan(0);
  const box = (await page
    .getByLabel("3D model", { exact: true })
    .boundingBox())!;
  const before = await page.evaluate(() => window.viewerTest.orbitAngle());
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 75, box.y + box.height / 2, {
    steps: 5,
  });
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.viewerTest.orbitAngle()))
    .not.toBe(before);

  const previousWidth = await page.evaluate(() =>
    window.viewerTest.drawingWidth(),
  );
  await page.setViewportSize({ width: 360, height: 600 });
  await expect
    .poll(() => page.evaluate(() => window.viewerTest.drawingWidth()))
    .toBeLessThan(previousWidth);
  await page.evaluate(() => window.viewerTest.zoomIn());
  const zoomedDistance = await page.evaluate(() =>
    window.viewerTest.fitDistance(),
  );
  await page.getByRole("button", { name: "Fit to model" }).click();
  expect(
    await page.evaluate(() => window.viewerTest.fitDistance()),
  ).toBeGreaterThan(zoomedDistance);
});

test("renders translucent window glass that can be picked from either side", async ({
  page,
}) => {
  await openHarness(page);
  await page.evaluate(() => window.viewerTest.mount("picking"));
  await waitForReady(page);
  const material = await page.evaluate(() => window.viewerTest.glassMaterial());
  expect(material).toMatchObject({ blends: true, doubleSided: true });
  expect(material.alpha).toBeGreaterThan(0);
  expect(material.alpha).toBeLessThan(1);

  const canvas = page.getByLabel("3D model", { exact: true });
  for (const [index, north] of [true, false].entries()) {
    await page.evaluate(
      (fromNorth) => window.viewerTest.lookAtBothSides(fromNorth, true),
      north,
    );
    await canvas.click();
    await expect
      .poll(() => page.evaluate(() => window.viewerTest.pickCount()))
      .toBe(index + 1);
    await expect
      .poll(() => page.evaluate(() => window.viewerTest.report()))
      .toEqual({
        kind: "opening",
        id: "window",
        levelId: "level_pick",
      });
  }
});

test("picks a CAD polygon beam at its explicit elevation and leaves its hole open", async ({
  page,
}) => {
  await openHarness(page);
  await page.evaluate(() => window.viewerTest.mount("cad-polygon"));
  await waitForReady(page);
  const observed = await page.evaluate(() => ({
    cap: window.viewerTest.pickCadFootprint(1, 1.25),
    hole: window.viewerTest.pickCadFootprint(1.75, 1.75),
  }));
  expect(observed.cap?.metadata).toEqual({
    kind: "beam",
    id: "beam_polygon",
    levelId: "level_pick",
  });
  expect(observed.cap?.y).toBeCloseTo(2.3);
  expect(observed.hole).toBeNull();
});

test("disposes 20 StrictMode mounts with no retained Babylon engines or viewer listeners", async ({
  page,
}) => {
  await openHarness(page);
  const cycles = await page.evaluate(() => {
    const baseline = window.viewerTest.stats();
    const samples = Array.from({ length: 20 }, () => {
      window.viewerTest.mount("picking");
      const mounted = window.viewerTest.stats();
      window.viewerTest.unmount();
      return { mounted, disposed: window.viewerTest.stats() };
    });
    return { baseline, samples };
  });
  expect(cycles.samples).toHaveLength(20);
  for (const { mounted, disposed } of cycles.samples) {
    expect(mounted.engines).toBe(cycles.baseline.engines + 1);
    expect(mounted.resizeObservers).toBe(cycles.baseline.resizeObservers + 1);
    expect(mounted.canvasLeaves).toBeGreaterThan(cycles.baseline.canvasLeaves);
    expect(disposed).toEqual(cycles.baseline);
  }

  const fallback = await page.evaluate(() => {
    window.viewerTest.useResizeFallback();
    window.viewerTest.mount("picking");
    const mounted = window.viewerTest.stats();
    window.viewerTest.unmount();
    return { mounted, disposed: window.viewerTest.stats() };
  });
  expect(fallback.mounted.resizeListeners).toBeGreaterThan(
    cycles.baseline.resizeListeners,
  );
  expect(fallback.disposed).toEqual(cycles.baseline);
});

test("renders and orbits a 60-wall plan", async ({ page }, testInfo) => {
  await openHarness(page);
  await page.evaluate(() => window.viewerTest.mount("sixty"));
  await waitForReady(page);
  const frames = await page.evaluate(() => window.viewerTest.sampleFrames());
  const ordered = frames.toSorted((a, b) => a - b);
  const metrics = {
    frames: frames.length,
    medianMs: ordered[Math.floor(ordered.length / 2)],
    p95Ms: ordered[Math.floor(ordered.length * 0.95)],
  };
  await testInfo.attach("frame timings", {
    body: JSON.stringify(metrics),
    contentType: "application/json",
  });
  expect(metrics.frames).toBe(55);
});

test("shades both arc wall faces with smooth radial normals", async ({ page }) => {
  await openHarness(page);
  await page.evaluate(() => window.viewerTest.mount("picking"));
  await waitForReady(page);
  const faces = await page.evaluate(() => window.viewerTest.arcNormals());
  for (const face of faces) {
    expect(face.vertices).toBeGreaterThan(180);
    expect(face.minimum).toBeGreaterThan(0.9998);
  }
});
