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

test("studio view shortcuts, walk controls, visibility and outlines", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 850 });
  await openHarness(page);
  await page.evaluate(() => window.viewerTest.studio());
  const state = () => page.evaluate(() => window.viewerTest.state());
  const press = (key: string) => page.keyboard.press(key);
  await press("2");
  await expect(page.getByText(/Ceiling plan/)).toBeVisible();
  await press("1");
  await expect(page.getByText(/Ceiling plan/)).toHaveCount(0);
  await press("4");
  await expect.poll(async () => (await state()).type).toBe("UniversalCamera");
  const start = await state();
  await page.keyboard.down("w");
  await expect
    .poll(async () => (await state()).z)
    .toBeGreaterThan(start.z + 0.05);
  await page.keyboard.up("w");
  const menu = (name: string) =>
    page.locator(".fp-switch summary").filter({ hasText: name }).click();
  await menu("Camera");
  await page.getByRole("spinbutton", { name: "Walk height" }).fill("1423");
  await press("Enter");
  await expect.poll(async () => (await state()).y).toBeCloseTo(1.423);
  await page.getByRole("spinbutton", { name: "FOV" }).fill("90");
  await press("Enter");
  await expect.poll(async () => (await state()).fov).toBeCloseTo(Math.PI / 2);
  await press("3");
  await expect.poll(async () => (await state()).type).toBe("ArcRotateCamera");
  await menu("Display");
  await page.getByRole("button", { name: "black", exact: true }).click();
  await expect.poll(async () => (await state()).edge).toBeCloseTo(0.025);
  await page.getByRole("button", { name: "white", exact: true }).click();
  await expect.poll(async () => (await state()).edge).toBe(1);
  await menu("Visibility");
  await page.getByRole("checkbox", { name: "Walls", exact: true }).uncheck();
  await expect.poll(async () => (await state()).walls).toBe(0);
  await press("Alt+h");
  await expect.poll(async () => (await state()).walls).toBeGreaterThan(0);
  await menu("Camera");
  const lock = page.getByRole("checkbox", { name: "Lock camera rotation" });
  await lock.check();
  const canvas = page.getByLabel("3D model", { exact: true });
  const rect = (await canvas.boundingBox())!;
  const x = rect.x + rect.width / 2,
    y = rect.y + rect.height / 2;
  async function drag() {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 100, y + 40, { steps: 6 });
    await page.mouse.up();
  }
  const before = (await state()).alpha;
  await drag();
  expect((await state()).alpha).toBeCloseTo(before);
  await menu("Camera");
  await lock.uncheck();
  await page
    .getByRole("group", { name: "Rotation center" })
    .getByLabel("Mouse")
    .check();
  await drag();
  await expect.poll(async () => (await state()).alpha).not.toBeCloseTo(before);
  await press("3");
  await menu("Visibility");
  await page.getByLabel("Center point distance").check();
  await page.mouse.click(x, y);
  await page.mouse.click(x + 35, y);
  await expect(page.locator(".sd-measure text")).toContainText("mm");
  await menu("Visibility");
  await page.getByLabel("Margin distance").check();
  await expect(page.locator(".sd-measure")).toBeVisible();
  await page.getByLabel("Hide dimension lines").check();
  await expect(page.locator(".sd-measure")).toBeHidden();
  await menu("Camera");
  await page
    .getByRole("group", { name: "Zoom center" })
    .getByLabel("Mouse")
    .check();
  const distance = await page.evaluate(() => window.viewerTest.fitDistance());
  await page.mouse.move(x + 110, y - 70);
  await page.mouse.wheel(0, -120);
  await expect
    .poll(() => page.evaluate(() => window.viewerTest.fitDistance()))
    .toBeLessThan(distance);
  expect(errors).toEqual([]);
});

test("WASD pans the overview and top-down views, and the small plan moves the camera", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 850 });
  await openHarness(page);
  await page.evaluate(() => window.viewerTest.studio());
  const state = () => page.evaluate(() => window.viewerTest.state());
  const hold = async (key: string) => {
    await page.keyboard.down(key);
    await page.waitForTimeout(400);
    await page.keyboard.up(key);
  };
  await page.keyboard.press("3");
  await expect.poll(async () => (await state()).type).toBe("ArcRotateCamera");
  // Overview: W must pan the camera, not switch to the wall tool and leave 3D.
  const overview = await state();
  await hold("d");
  await expect.poll(async () => (await state()).tx).not.toBeCloseTo(overview.tx!);
  await expect(page.getByLabel("3D floorplan")).toBeVisible();
  await expect(page.getByRole("button", { name: "Move the camera focus" })).toBeVisible();

  // Top-down: W goes up the screen (plan +y, world +z), D goes right (+x).
  await page.getByRole("button", { name: "Top-down" }).first().click();
  await expect.poll(async () => (await state()).alpha).toBeCloseTo(-Math.PI / 2);
  const top = await state();
  await hold("w");
  await expect.poll(async () => (await state()).tz).toBeGreaterThan(top.tz! + 0.2);
  const up = await state();
  expect(up.tx).toBeCloseTo(top.tx!);
  await hold("d");
  await expect.poll(async () => (await state()).tx).toBeGreaterThan(top.tx! + 0.2);
  await hold("ArrowDown");
  await expect.poll(async () => (await state()).tz).toBeLessThan(up.tz! - 0.05);

  // Drag the dot on the small plan: the camera focus follows.
  const dot = page.getByRole("button", { name: "Move the camera focus" });
  const box = (await dot.boundingBox())!;
  const before = await state();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 40, box.y + box.height / 2 + 30, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await state()).tx).toBeLessThan(before.tx!);
  await expect.poll(async () => (await state()).tz).toBeLessThan(before.tz!);

  // Walk: the dot is the person; dragging it carries them across the plan.
  await page.keyboard.press("4");
  await expect.poll(async () => (await state()).type).toBe("UniversalCamera");
  const person = page.getByRole("button", { name: "Move the viewer" });
  await expect(person).toBeVisible();
  const from = await state();
  const pb = (await person.boundingBox())!;
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await page.mouse.down();
  await page.mouse.move(pb.x + pb.width / 2 + 45, pb.y + pb.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await state()).x).toBeGreaterThan(from.x + 0.3);
  expect(Math.abs((await state()).z - from.z)).toBeLessThan(0.3);
  // The knob on the view cone turns the walker.
  const yaw = () => page.evaluate(() => window.viewerTest.state().yaw);
  const turnFrom = await yaw();
  const knob = (await page.getByRole("button", { name: "Turn the view" }).boundingBox())!;
  const body = (await person.boundingBox())!;
  await page.mouse.move(knob.x + knob.width / 2, knob.y + knob.height / 2);
  await page.mouse.down();
  await page.mouse.move(body.x + body.width / 2, body.y + body.height / 2 - 40, { steps: 6 });
  await page.mouse.up();
  await expect.poll(yaw).not.toBeCloseTo(turnFrom!);
  expect(errors).toEqual([]);
});

test("places, flips, edits and removes a niche without piercing the opposite wall", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openHarness(page);
  await page.evaluate(() => window.viewerTest.studio("picking"));
  const plan = page.locator(".fp-main .fp-pixi canvas");
  await expect(plan).toBeVisible();
  await page.getByRole("button", { name: "Niche", exact: true }).click();
  const box = (await plan.boundingBox())!;
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y - 8);
  await expect(page.getByText(/Face A .*mm to ends/)).toBeVisible();
  await page.mouse.click(x, y - 8);
  const hit = (north: boolean) =>
    page.evaluate((n) => window.viewerTest.wallHit(n), north);
  await expect(page.getByText("Wall face A")).toBeVisible();
  await expect.poll(async () => (await hit(true)).z).toBeCloseTo(0.024, 4);
  expect((await hit(true)).kind).toBe("opening");
  expect((await hit(false)).z).toBeCloseTo(-0.075, 4);
  await page.getByRole("button", { name: "Flip side" }).click();
  await page.getByLabel("Depth (mm)", { exact: true }).fill("60");
  await page.getByRole("button", { name: "Apply niche" }).click();
  await expect.poll(async () => (await hit(false)).z).toBeCloseTo(-0.015, 4);
  expect((await hit(true)).z).toBeCloseTo(0.075, 4);
  await page.getByRole("button", { name: "Delete niche" }).click();
  await expect.poll(async () => (await hit(false)).kind).toBe("wall");
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await hit(false)).kind).toBe("opening");
});

test("asks for heights and structural decisions before relying on the room count", async({page})=>{
  await page.setViewportSize({width:1440,height:850});
  await openHarness(page);
  await page.evaluate(()=>window.viewerTest.studio("column-review"));
  const dialog=page.getByRole("dialog",{name:"Review before room detection"});
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("full-height columns");
  await dialog.getByRole("button",{name:"Review later"}).click();
  await expect(page.getByRole("heading",{name:/Rooms .* 0/})).toBeVisible();
  await page.getByRole("button",{name:/Review heights & alerts/}).click();
  await dialog.getByRole("button",{name:"Confirm height"}).click();
  await dialog.getByRole("button",{name:"Accept all suggested dimensions"}).click();
  await expect(dialog).toContainText("1 pending");
  await dialog.getByRole("button",{name:"Confirm all structural alerts"}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("heading",{name:/Rooms .* 1/})).toBeVisible();
  await expect(page.locator(".fp-pending")).toHaveCount(0);
});

test("the ceiling looks the same colour as the walls inside a room", async ({
  page,
}) => {
  await openHarness(page);
  await page.evaluate(() => window.viewerTest.studio());
  await page.keyboard.press("4");
  await expect
    .poll(() => page.evaluate(() => window.viewerTest.state().type))
    .toBe("UniversalCamera");
  const { ceiling, ...walls } = await page.evaluate(() =>
    window.viewerTest.surfaceColours(),
  );
  const faces = Object.values(walls);
  expect(faces.length).toBeGreaterThan(2);
  // Walls differ slightly by the way they face. The ceiling stays among them.
  for (const c of [0, 1, 2]) {
    const values = faces.map((face) => face[c]!);
    expect(ceiling![c]).toBeGreaterThan(Math.min(...values) - 4);
    expect(ceiling![c]).toBeLessThan(Math.max(...values) + 4);
  }
});
