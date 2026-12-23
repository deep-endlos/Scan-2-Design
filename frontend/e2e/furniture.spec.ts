import { test, expect, type Page } from "@playwright/test";

const base = "/api/v1/scan-design/projects";
type Item = { id: string; x: number; y: number; rotationDeg: number };

test("place, move, turn, copy and remove furniture in both views", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(150000);
  page.setDefaultTimeout(15000);
  const created = await request.post(base, {
    data: {
      name: "Furniture acceptance",
      starter: "one-bedroom",
      propertyType: "apartment",
    },
  });
  const { id } = await created.json();
  const url = base + "/" + id;
  for (const stage of ["review", "final"]) {
    await request.post(url + "/floorplan/validate", {
      data: { baseVersion: 1, stage },
    });
    await expect
      .poll(
        async () =>
          (await (await request.get(url + "/floorplan")).json()).validation?.[
            stage
          ]?.report.passed,
      )
      .toBe(true);
    const moved = await request.post(url + "/transitions", {
      data: { to: stage === "review" ? "model_review" : "ready_for_design" },
    });
    expect(moved.ok()).toBeTruthy();
  }
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/scan-design/projects/" + id + "/design-studio");

  const design = async () => (await request.get(url + "/design")).json();
  const items = async (): Promise<Item[]> => (await design()).items;
  const saved = (revision: number) =>
    expect(page.locator(".fp-studio header small")).toContainText(
      "r" + revision,
    );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const card = (name: string) =>
    page.locator(".finish-grid").getByRole("button", { name });
  const props = page.locator(".finish-actions");
  const pieces = page.locator(".fp-main .fp-items [data-item]");
  const centre = async (selector: string) => {
    const box = (await page.locator(selector).first().boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  await page
    .locator(".finish-browser nav")
    .getByRole("button", { name: "Living room" })
    .click();

  // Click to place in the plan, under the room name.
  await card("Round Coffee Table").click();
  await expect(page.locator(".finish-hint")).toContainText("Click a floor");
  const living = await centre(".fp-main .fp-label:has-text('Living')");
  await page.mouse.click(living.x, living.y);
  await saved(1);
  await expect(pieces).toHaveCount(1);
  await expect(props).toContainText("600 × 600 × 400 mm");
  await expect(props.locator(".finish-warning")).toHaveCount(0);
  const [first] = await items();

  // Drag it, then turn it with the keyboard.
  await drag(page, living, { x: living.x + 60, y: living.y - 40 });
  await saved(2);
  const moved = (await items())[0]!;
  expect(moved.x).toBeGreaterThan(first!.x + 300);
  expect(moved.y).toBeGreaterThan(first!.y + 200);
  await page.keyboard.press("r");
  await saved(3);
  expect((await items())[0]!.rotationDeg).toBe(90);
  await page.keyboard.press("Control+z");
  await saved(4);
  expect((await items())[0]).toEqual(moved);

  // Drag from the catalogue into the bedroom.
  const bedroom = await centre(".fp-main .fp-label:has-text('Bedroom')");
  await card("Side Table with Shelves").dragTo(
    page.locator(".fp-main .fp-pixi"),
    { targetPosition: await inside(page, bedroom) },
  );
  await saved(5);
  await expect(pieces).toHaveCount(2);
  await expect(props).toContainText("Side Table with Shelves");

  // The knob turns in steps of 15 degrees.
  const knob = await centre(".fp-main .fp-item circle");
  await drag(page, knob, { x: bedroom.x + 60, y: bedroom.y });
  await saved(6);
  expect((await items())[1]!.rotationDeg).toBe(270);
  await props.getByLabel("Rotation").fill("30");
  await props.getByLabel("Rotation").press("Enter");
  await saved(7);
  expect((await items())[1]!.rotationDeg).toBe(30);

  // Leaving the room is allowed but flagged.
  await drag(page, bedroom, { x: bedroom.x, y: bedroom.y + 146 });
  await saved(8);
  await expect(props.locator(".finish-warning")).toContainText("wall");
  await expect(page.locator(".fp-main .fp-item--issue")).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("plan.png") });
  await button("↶ Undo").click();
  await saved(9);
  await expect(page.locator(".fp-item--issue")).toHaveCount(0);

  await button("Duplicate").click();
  await saved(10);
  await expect(pieces).toHaveCount(3);
  await expect(page.locator(".fp-item--issue")).toHaveCount(0);
  await page.keyboard.press("Delete");
  await saved(11);
  await expect(pieces).toHaveCount(2);

  // Surface edits keep the furniture.
  await page.getByLabel("Room floor").selectOption({ label: "Bathroom" });
  await page.locator(".finish-browser").getByRole("searchbox").fill("");
  await page
    .locator(".finish-browser nav")
    .getByRole("button", { name: "Solid colours" })
    .click();
  await card("Blush").click();
  await saved(12);
  expect(await items()).toHaveLength(2);

  // Place and drag in 3D.
  const model = page.waitForResponse(
    (r) => r.url().endsWith("/lv-ct-001-02/1/model") && r.ok(),
  );
  await page.reload();
  await saved(12);
  await model;
  await button("3D").click();
  await button("Top-down").click();
  const canvas = page.locator(".fp-main .sd-viewer3d canvas");
  await expect
    .poll(() => canvas.evaluate((c) => (c as HTMLCanvasElement).width))
    .toBeGreaterThan(700);
  await page
    .locator(".finish-browser nav")
    .getByRole("button", { name: "Living room" })
    .click();
  await card("Round Coffee Table").click();
  const view = (await canvas.boundingBox())!;
  // Just left of the middle of the house, inside the living room or kitchen.
  const spot = {
    x: view.x + view.width / 2 - 110,
    y: view.y + view.height / 2 + 90,
  };
  await page.waitForTimeout(500);
  await page.mouse.click(spot.x, spot.y);
  await saved(13);
  await expect(props).toContainText("Round Coffee Table");
  const before = (await items())[2]!;
  await page.waitForTimeout(500);
  await drag(page, spot, { x: spot.x - 50, y: spot.y });
  await saved(14);
  const after = (await items())[2]!;
  expect(after.x).toBeLessThan(before.x - 200);
  expect(Math.abs(after.y - before.y)).toBeLessThan(60);
  await page.screenshot({ path: testInfo.outputPath("top.png") });
  await button("Fit to model").click();

  // The server refuses stale, unknown and unsuitable items.
  const state = await design();
  const data = {
    versionId: state.versionId,
    baseRevision: state.revision,
    levelId: state.items[0].levelId,
    itemId: "item_test",
    item: {
      assetId: "lv-st-001",
      revision: 1,
      x: 1000,
      y: 1000,
      rotationDeg: 0,
    },
  };
  for (const [patch, status] of [
    [{ baseRevision: 1 }, 409],
    [{ item: { ...data.item, assetId: "solid-blush" } }, 400],
    [{ item: { ...data.item, rotationDeg: 360 } }, 400],
    [{ item: null }, 400],
    [{ levelId: "missing" }, 400],
  ] as const)
    expect(
      (
        await request.post(url + "/design", { data: { ...data, ...patch } })
      ).status(),
    ).toBe(status);
  expect(errors).toEqual([]);
});

async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}
async function inside(page: Page, at: { x: number; y: number }) {
  const box = (await page.locator(".fp-main .fp-pixi").boundingBox())!;
  return { x: at.x - box.x, y: at.y - box.y };
}
