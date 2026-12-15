import { expect, test, type Page } from "@playwright/test";
import {
  assertFloorplanIntegrity,
  floorplanDocumentSchema,
} from "@scan-design/shared";
import { fitPlan, planToScreen } from "../coordinates";

async function readLevel(page: Page) {
  const json = await page.getByTestId("document").textContent();
  const document = floorplanDocumentSchema.parse(JSON.parse(json ?? ""));
  assertFloorplanIntegrity(document);
  return document.levels[0]!;
}

test("keeps undo and redo after a save returns rederived rooms", async ({
  page,
}) => {
  await page.goto("/?story=save-acknowledgement");
  const initial = await readLevel(page);
  await page.getByLabel("Plan element").selectOption({ label: "Wall 1" });
  await page.getByLabel("Thickness (mm)").fill("215");
  await page
    .getByRole("group", { name: "Wall", exact: true })
    .getByRole("button", { name: "Apply" })
    .click();
  const saved = await readLevel(page);
  expect(saved.walls[0]?.thicknessMm).toBe(215);
  await expect
    .poll(async () => (await readLevel(page)).rooms)
    .not.toEqual(initial.rooms);

  await page
    .getByLabel("Floor plan. Use arrow keys to pan and plus or minus to zoom.")
    .focus();
  await page.keyboard.press("Control+z");
  expect((await readLevel(page)).walls[0]?.thicknessMm).toBe(
    initial.walls[0]?.thicknessMm,
  );
  await page.keyboard.press("Control+Shift+z");
  expect((await readLevel(page)).walls[0]?.thicknessMm).toBe(215);
});

test("edits DXF fixture geometry and metadata with accessible controls and keyboard history", async ({
  page,
}) => {
  await page.goto("/?story=with-columns");
  const entity = page.getByLabel("Plan element");
  await entity.selectOption({ label: "Wall 1" });
  await page.getByLabel("Thickness (mm)").fill("220");
  await page
    .getByRole("group", { name: "Wall", exact: true })
    .getByRole("button", { name: "Apply" })
    .click();
  expect((await readLevel(page)).walls[0]?.thicknessMm).toBe(220);
  const canvas = page.getByLabel(
    "Floor plan. Use arrow keys to pan and plus or minus to zoom.",
  );
  await canvas.focus();
  await page.keyboard.press("Control+z");
  expect((await readLevel(page)).walls[0]?.thicknessMm).not.toBe(220);
  await page.keyboard.press("Control+Shift+z");
  expect((await readLevel(page)).walls[0]?.thicknessMm).toBe(220);

  const room = (await readLevel(page)).rooms[0]!;
  await entity.selectOption(JSON.stringify(["room", room.id]));
  await page.getByLabel("Room type").selectOption("study");
  expect((await readLevel(page)).rooms[0]?.type).toBe("study");

  await page.getByRole("button", { name: /suggestion 1/ }).click();
  await page.getByLabel("Width (mm)", { exact: true }).fill("380");
  await page
    .getByRole("group", { name: /dimensions/ })
    .getByRole("button", { name: "Apply" })
    .click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  expect(
    (await readLevel(page)).structural.some(
      ({ status, geometry }) =>
        status === "confirmed" && geometry.widthMm === 380,
    ),
  ).toBe(true);

  const level = await readLevel(page);
  const wallIndex = level.walls.findIndex(
    (wall) => !level.openings.some(({ wallId }) => wallId === wall.id),
  );
  await entity.selectOption({ label: `Wall ${wallIndex + 1}` });
  await page.getByRole("button", { name: "Add opening" }).click();
  await page.getByLabel("Width (mm)", { exact: true }).fill("700");
  await page.getByLabel("Offset (mm)").fill("150");
  await page.getByRole("button", { name: "Place opening" }).click();
  expect((await readLevel(page)).openings.at(-1)).toMatchObject({
    widthMm: 700,
    offsetMm: 150,
  });
  await page.getByLabel("Offset (mm)").fill("250");
  await page.getByRole("button", { name: "Apply opening" }).click();
  expect((await readLevel(page)).openings.at(-1)?.offsetMm).toBe(250);
  await canvas.focus();
  await page.keyboard.press("Delete");
  expect((await readLevel(page)).openings).toHaveLength(level.openings.length);
});

test("keeps multiple doors visible and independently pickable beneath a continuous beam", async ({
  page,
}) => {
  await page.goto("/?story=door-beam-overlap");
  const level = await readLevel(page);
  expect(level.openings).toHaveLength(2);
  expect(level.openings.every(({ wallId }) => wallId === "wall_1")).toBe(true);
  const canvas = page.getByLabel(
    "Floor plan. Use arrow keys to pan and plus or minus to zoom.",
  );
  await page.getByRole("button", { name: "Fit to view" }).click();
  const viewport = page.locator("[data-plan-viewport]");
  const box = (await viewport.boundingBox())!;
  const fitted = fitPlan(
    { width: box.width, height: box.height },
    { min: { x: -75, y: -75 }, max: { x: 8075, y: 6575 } },
  );

  const firstDoor = planToScreen({ x: 825, y: 0 }, fitted);
  await page.mouse.click(box.x + firstDoor.x, box.y + firstDoor.y);
  await expect(page.getByLabel("Plan element")).toHaveValue(
    JSON.stringify(["opening", level.openings[0]!.id]),
  );

  const exposedBeam = planToScreen({ x: 2200, y: 0 }, fitted);
  await page.mouse.click(box.x + exposedBeam.x, box.y + exposedBeam.y);
  await expect(page.getByLabel("Plan element")).toHaveValue(
    JSON.stringify(["structural", "beam_overlapping_doors"]),
  );

  const secondDoor = planToScreen({ x: 3100, y: 0 }, fitted);
  await page.mouse.click(box.x + secondDoor.x, box.y + secondDoor.y);
  await expect(page.getByLabel("Plan element")).toHaveValue(
    JSON.stringify(["opening", level.openings[1]!.id]),
  );
  await expect(canvas.locator("canvas")).toHaveCount(2);
});

test("edits a zero-room CAD draft with unknown vertical evidence and canonical feature identities", async ({
  page,
}) => {
  await page.goto("/?story=cad-draft");
  const picker = page.getByLabel("Plan element");
  await picker.selectOption({ label: "Door 2" });
  await expect(picker).toHaveValue(
    JSON.stringify(["opening", "open_overlap_second"]),
  );
  await expect(page.getByText(/Source elevations are unknown/)).toBeVisible();
  await expect(page.getByLabel("Opening height (mm)")).toHaveValue("2100");
  // A typed value stays the user's even when it equals the default.
  await page.getByLabel("Opening height (mm)").fill("2100");
  await page.getByRole("button", { name: "Apply dimensions" }).click();
  await expect(page.getByTestId("cad-draft")).toContainText(
    '"status":"user_confirmed"',
  );
  const origin = page.locator(".cad-origin");
  await expect(origin).toHaveText("Entered by you");
  await page.getByLabel("Opening height (mm)").fill("2050");
  await page.getByRole("button", { name: "Apply dimensions" }).click();
  await expect(origin).toHaveText("Entered by you");
  const setCeiling = async (value: string) => {
    await page.getByLabel("Height (mm)", { exact: true }).fill(value);
    await page
      .getByRole("button", { name: /height/, exact: false })
      .filter({ hasText: /^(Confirm|Apply) height$/ })
      .click();
  };
  // A ceiling edit refreshes a proposal that has not been accepted.
  await picker.selectOption({ label: "Beam 1" });
  await expect(page.getByText("Source confidence unavailable.")).toBeVisible();
  await expect(page.getByLabel("Bottom (mm)")).toHaveValue("2400");
  await setCeiling("2800");
  await expect(page.getByLabel("Bottom (mm)")).toHaveValue("2500");
  await picker.selectOption({ label: "Window 1" });
  await expect(picker).toHaveValue(JSON.stringify(["opening", "open_window"]));
  await expect(page.getByLabel("Opening height (mm)")).toHaveValue("1200");
  await expect(page.getByLabel("Sill (mm)")).toHaveValue("900");
  await expect(origin).toHaveText("Not in the drawing");
  await page
    .getByRole("button", { name: "Accept all suggested dimensions" })
    .click();
  await expect(page.getByLabel("Opening height (mm)")).toHaveValue("1200");
  await expect(origin).toHaveText("Suggested default");
  const draft = JSON.parse(
    (await page.getByTestId("cad-draft").textContent()) ?? "{}",
  ) as { level: { openings: Feature[]; structural: Feature[] } };
  type Feature = {
    id: string;
    vertical: { status: string; policyId?: string; confirmationId?: string };
  };
  const features = [...draft.level.openings, ...draft.level.structural];
  const accepted = features.filter(
    ({ vertical }) => vertical.status === "assumed",
  );
  expect(accepted.length).toBeGreaterThan(1);
  expect(
    new Set(accepted.map(({ vertical }) => vertical.confirmationId)).size,
  ).toBe(1);
  expect(
    accepted.every(
      ({ vertical }) => vertical.policyId === "residential_defaults_v1",
    ),
  ).toBe(true);
  // The individual override stays a typed value.
  expect(
    features.find(({ id }) => id === "open_overlap_second")?.vertical.status,
  ).toBe("user_confirmed");
  await picker.selectOption({ label: "Door 2" });
  await expect(page.getByLabel("Opening height (mm)")).toHaveValue("2050");
  await expect(origin).toHaveText("Entered by you");
  // A later ceiling edit keeps the accepted beam but asks to reconfirm it.
  await picker.selectOption({ label: "Beam 1" });
  await expect(page.getByLabel("Bottom (mm)")).toHaveValue("2500");
  await setCeiling("3000");
  await expect(page.getByLabel("Bottom (mm)")).toHaveValue("2500");
  await expect(origin).toHaveText("Suggested default, needs reconfirming");
  const suggestions = page.getByRole("region", {
    name: "Suggested dimensions",
  });
  await expect(suggestions).toContainText("The ceiling height changed.");
  await suggestions
    .getByRole("button", { name: "Reconfirm suggested dimensions" })
    .click();
  await expect(page.getByLabel("Bottom (mm)")).toHaveValue("2700");
  await expect(origin).toHaveText("Suggested default");
  await expect(suggestions).toHaveCount(0);
  const after = JSON.parse(
    (await page.getByTestId("cad-draft").textContent()) ?? "{}",
  ) as { level: { openings: Feature[]; structural: Feature[] } };
  const byId = new Map(
    [...after.level.openings, ...after.level.structural].map((feature) => [
      feature.id,
      feature.vertical,
    ]),
  );
  const firstBatch = accepted[0]!.vertical.confirmationId;
  const reconfirmed = [...byId.values()].filter(
    (vertical) =>
      vertical.status === "assumed" && vertical.confirmationId !== firstBatch,
  );
  // One new batch for the ceiling-dependent defaults only.
  expect(reconfirmed.length).toBeGreaterThan(0);
  expect(new Set(reconfirmed.map((v) => v.confirmationId)).size).toBe(1);
  expect(byId.get("open_window")).toEqual(
    features.find(({ id }) => id === "open_window")!.vertical,
  );
  expect(byId.get("open_overlap_second")?.status).toBe("user_confirmed");
  const alerts = page.getByRole("region", { name: "Structural alerts" });
  if (await alerts.count()) {
    await alerts
      .getByRole("button", { name: "Confirm all structural alerts" })
      .click();
    await expect(alerts).toHaveCount(0);
  }
  await expect(page.getByTestId("cad-draft")).toContainText('"rooms":[]');
});

test("picks image calibration points and traces a numeric-length wall in millimetres", async ({
  page,
}) => {
  await page.goto("/?story=raster");
  const image = page.getByLabel("Calibration image");
  await expect(image.locator("canvas")).toHaveCount(1);
  const imageBox = (await image.boundingBox())!;
  const scale = (imageBox.height - 64) / 480;
  const left = imageBox.x + (imageBox.width - 640 * scale) / 2;
  const top = imageBox.y + 32;
  await page.mouse.click(left + 120 * scale, top + 90 * scale);
  await page.mouse.click(left + 520 * scale, top + 90 * scale);
  const a = Number(await page.getByLabel("A X (px)").inputValue());
  const b = Number(await page.getByLabel("B X (px)").inputValue());
  expect(Math.abs(a - 120)).toBeLessThanOrEqual(1);
  expect(Math.abs(b - 520)).toBeLessThanOrEqual(1);
  await page.getByLabel("Real distance (mm)").fill(String((b - a) * 10));
  await expect(page.getByLabel("Scale preview")).toContainText("1 px = 10 mm");
  await page.getByRole("button", { name: "Apply scale" }).click();
  expect((await readLevel(page)).underlay?.scale).toBe(10);
  expect((await readLevel(page)).ceilingHeightMm).toBeNull();
  await page.getByLabel("Display units").selectOption("ft-in");
  await expect(page.getByLabel("Feet", { exact: true })).toHaveValue("8");
  await page.getByRole("button", { name: "Confirm height" }).click();
  expect((await readLevel(page)).ceilingHeightMm).toBe(2700);

  await page.getByRole("button", { name: "Fit to view" }).click();
  await page.getByRole("button", { name: "Add wall" }).click();
  await page.getByLabel("Wall length (mm)").fill("1200");
  const plan = page.locator("[data-plan-viewport]");
  await expect(plan.locator("canvas")).toHaveCount(2);
  const box = (await plan.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.45);
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.46);
  await expect(page.getByLabel("Preview wall length")).toHaveText("1.2 m");
  expect((await plan.boundingBox())?.y).toBe(box.y);
  await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.46);
  const traced = await readLevel(page);
  expect(traced.walls).toHaveLength(1);
  expect(traced.walls[0]?.source.kind).toBe("trace");
  expect(traced.nodes[1]!.x - traced.nodes[0]!.x).toBeCloseTo(1200);
  expect(traced.nodes[1]!.y).toBe(traced.nodes[0]!.y);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const viewport = (await plan.boundingBox())!;
  const fitted = fitPlan(viewport, {
    min: { x: 0, y: -4800 },
    max: { x: 6400, y: 0 },
  });
  const secondNode = planToScreen(traced.nodes[1]!, fitted);
  await page.mouse.move(viewport.x + secondNode.x, viewport.y + secondNode.y);
  await page.mouse.down();
  await page.mouse.move(
    viewport.x + secondNode.x,
    viewport.y + secondNode.y - 24,
    { steps: 5 },
  );
  await page.mouse.up();
  const dragged = await readLevel(page);
  expect(dragged.nodes[1]!.y - traced.nodes[1]!.y).toBeCloseTo(
    24 / fitted.scale,
    0,
  );
  expect(dragged.walls[0]!.endNodeId).toBe(dragged.nodes[1]!.id);
  await page.getByLabel("Plan element").selectOption({ label: "Node 2" });
  await page.getByLabel("Y (mm)").fill(String(traced.nodes[1]!.y + 500));
  await page
    .getByRole("group", { name: "Node position" })
    .getByRole("button", { name: "Apply" })
    .click();
  expect((await readLevel(page)).nodes[1]!.y).toBeCloseTo(
    traced.nodes[1]!.y + 500,
  );
});

test("confirms DXF units and emits roles independently from preview visibility", async ({
  page,
}) => {
  await page.goto("/?story=dxf-layers");
  const submit = page.getByRole("button", { name: "Normalize drawing" });
  await expect(submit).toBeDisabled();
  const preview = page.getByLabel("DXF layer preview").locator("canvas");
  await expect(preview).toHaveCount(1);
  const before = await preview.evaluate((canvas: HTMLCanvasElement) =>
    canvas.toDataURL(),
  );
  await page.getByLabel("Show S-COLS in preview").uncheck();
  await expect
    .poll(() =>
      preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL()),
    )
    .not.toBe(before);
  await page
    .getByRole("combobox", { name: "Drawing units", exact: true })
    .selectOption("cm");
  await page.getByLabel("Confirm drawing units").check();
  await page.getByLabel("Double-line walls").uncheck();
  await page.getByLabel("Role for S-COLS").selectOption("beam");
  await submit.click();
  const request = JSON.parse(
    (await page.getByTestId("normalize-request").textContent()) ?? "",
  );
  expect(request).toEqual({
    units: "cm",
    layerMap: { "A-WALL": "wall", "S-COLS": "beam" },
    options: { wallMode: "centerline" },
  });
});

test("pans and wheel-zooms the 60-wall drawing over consecutive animation frames", async ({
  page,
}, testInfo) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.goto("/?story=60-walls");
  expect((await readLevel(page)).walls).toHaveLength(60);
  const content = page.locator("[data-plan-viewport] .konvajs-content");
  const canvas = content.locator("canvas").last();
  const snapshot = () =>
    canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL());
  const before = await snapshot();
  await page.getByRole("button", { name: "Pan", exact: true }).click();
  const box = (await content.boundingBox())!;
  await page.mouse.move(box.x + 180, box.y + 160);
  await page.mouse.down();
  const frameTimes = await content.evaluate(async (element) => {
    const rect = element.getBoundingClientRect();
    const times: number[] = [];
    for (let i = 0; i < 24; i++) {
      const time = await new Promise<number>((resolve) =>
        requestAnimationFrame(resolve),
      );
      times.push(time);
      element.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 1,
          pointerType: "mouse",
          buttons: 1,
          clientX: rect.x + 180 + i * 4,
          clientY: rect.y + 160 + i * 3,
        }),
      );
    }
    return times.slice(1).map((time, index) => time - times[index]!);
  });
  await page.mouse.up();
  await expect.poll(snapshot).not.toBe(before);
  const afterPan = await snapshot();
  await page.mouse.move(box.x + 400, box.y + 170);
  await page.mouse.wheel(0, -80);
  await expect.poll(snapshot).not.toBe(afterPan);
  const p95 = [...frameTimes].sort((a, b) => a - b)[
    Math.ceil(frameTimes.length * 0.95) - 1
  ]!;
  await testInfo.attach("pan frame times (ms)", {
    body: JSON.stringify({ p95, frameTimes }),
    contentType: "application/json",
  });
  console.log(`60-wall pan p95 in this run: ${p95.toFixed(1)} ms`);
  expect(browserErrors).toEqual([]);
});

test("previews column conflicts, snaps and applies a reversible opening fix", async ({
  page,
}) => {
  await page.goto("/?story=cad-draft&column");
  const picker = page.getByLabel("Plan element");
  await picker.selectOption({ label: "Door 1" });
  const offset = page.getByLabel("Offset (mm)", { exact: true });
  const before = await page.getByTestId("cad-draft").textContent();
  await offset.fill("100");
  await expect(
    page.getByRole("status").filter({ hasText: "Overlaps column" }),
  ).toBeVisible();
  await expect(page.getByTestId("cad-draft")).toHaveText(before!);
  await page.getByLabel("Position along wall").press("Home");
  await expect(offset).toHaveValue("300");
  await offset.fill("100");
  await page.getByRole("button", { name: "Apply fix" }).click();
  await expect(offset).toHaveValue("300");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(offset).toHaveValue("350");
  await picker.selectOption({ label: "Window 1" });
  await offset.fill("100");
  await expect(page.getByText(/Overlaps opening, column/)).toBeVisible();
  await page.getByRole("button", { name: "Apply fix" }).click();
  await expect(offset).toHaveValue("1300");
});
