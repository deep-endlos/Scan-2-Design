import { test, expect } from "@playwright/test";
test("browse, preview and persist floor and wall finishes in the unified workspace", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(180000);
  page.setDefaultTimeout(15000);
  const base = "/api/v1/scan-design/projects";
  const created = await request.post(base, {
    data: {
      name: "Catalogue acceptance",
      starter: "one-bedroom",
      propertyType: "apartment",
    },
  });
  expect(created.ok()).toBeTruthy();
  const { id } = await created.json();
  const url = base + "/" + id;
  expect((await request.get(url + "/design")).status()).toBe(409);
  await page.goto("/scan-design/projects/" + id + "/design-studio");
  await expect(
    page.getByRole("button", { name: "Design Studio", exact: true }),
  ).toBeDisabled();
  await page.goto("about:blank");
  for (const stage of ["review", "final"]) {
    const response = await request.post(url + "/floorplan/validate", {
      data: { baseVersion: 1, stage },
    });
    expect(response.ok()).toBeTruthy();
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
  await page.goto("/scan-design/projects/" + id);
  await page
    .getByRole("button", { name: "Design Studio", exact: true })
    .click();
  const sidebar = page.getByRole("complementary", { name: "Catalogue" });
  const category = (name: string) =>
    sidebar.getByRole("navigation").getByRole("button", { name, exact: true });
  const items = sidebar.locator("article");
  await expect(items).toHaveCount(24);
  await sidebar.getByRole("button", { name: "Next page" }).click();
  await expect(sidebar.locator("footer")).toContainText("2 / 2");
  await category("Living room").click();
  await expect(items).toHaveCount(2);
  await category("Side tables").click();
  await expect(items).toHaveCount(1);
  await expect(items).toContainText("450 × 600 × 600 mm");
  await expect(items.getByRole("button")).toBeDisabled();
  const model = await request.get(
    "/api/v1/scan-design/catalogue/lv-st-001/1/model",
  );
  expect(model.headers()["content-type"]).toContain("model/gltf-binary");
  expect((await model.body()).subarray(0, 4).toString()).toBe("glTF");
  await category("Bedroom").click();
  await expect(sidebar.getByText("No items here yet.")).toBeVisible();
  await category("Wallpaper").click();
  await expect(
    items.getByRole("button", { name: "Wallpaper002C" }),
  ).toBeDisabled();
  await category("Floor tiles").click();
  await expect(items).toHaveCount(1);
  await category("Finishes").click();
  await sidebar.getByRole("searchbox").fill("wood");
  await expect(
    sidebar.getByRole("button", { name: "WoodFloor007" }),
  ).toBeVisible();
  await expect(items).toHaveCount(1);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const props = page.locator(".finish-actions");
  const status = page.locator(".fp-studio header small");
  const canvas = page.locator(".sd-viewer3d canvas");
  const plan = page.locator(".finish-plan path");
  const saved = async (revision: number) =>
    expect(status).toContainText("r" + revision);
  const design = async () => (await request.get(url + "/design")).json();
  await sidebar.getByRole("searchbox").fill("");
  await sidebar.getByRole("button", { name: "ambientCG" }).click();
  await expect(items).toHaveCount(3);
  await button("3D").click();
  await expect(canvas).toBeVisible();
  await button("Fit to model").click();
  // Fixed one-bedroom template and orbit at 1440 x 900.
  await page.mouse.click(812, 386);
  await expect(props.locator("strong").first()).toContainText("Bedroom");
  await button("Edit Floor").click();
  const load = page.waitForResponse(
    (r) => r.url().endsWith("/1/normalGL") && r.ok(),
    { timeout: 15000 },
  );
  await button("WoodFloor007").click();
  await load;
  await expect(plan).toHaveCount(4);
  await expect(button("Floor Plan")).toBeDisabled();
  await button("Cancel").click();
  expect((await design()).revision).toBe(0);

  await button("WoodFloor007").click();
  await saved(1);

  await button("2D").click();
  await expect(
    page.locator(".finish-plan path[fill*=woodfloor007]"),
  ).toHaveCount(1);
  const state = await design();
  const { levelId, roomId } = state.finishes[0];
  const data = {
    levelId,
    roomId,
    baseRevision: 0,
    versionId: state.versionId,
    asset: null,
  };
  expect((await request.post(url + "/design", { data })).status()).toBe(409);
  expect(
    (
      await request.post(url + "/design", {
        data: {
          ...data,
          baseRevision: 1,
          asset: { assetId: "ambientcg-wallpaper002c", revision: 1 },
        },
      })
    ).status(),
  ).toBe(400);
  const label = page
    .locator(".fp-main .fp-label")
    .filter({ hasText: "Bathroom" });
  await expect(label).toBeVisible();
  await label.click({ force: true });
  await expect(props.locator("strong").first()).toContainText("Bathroom");
  await button("Tiles043").click();
  await saved(2);
  const floors = (await design()).finishes;
  await expect(page.locator(".finish-plan path[fill*=tiles043]")).toHaveCount(
    1,
  );
  await page.screenshot({ path: testInfo.outputPath("2d.png") });
  await button("3D").click();
  await expect
    .poll(() => canvas.evaluate((c) => (c as HTMLCanvasElement).width))
    .toBeGreaterThan(800);
  await page.mouse.click(891, 445);
  await expect(props).toContainText("face B");
  await expect(button("WoodFloor007")).toBeDisabled();
  await button("Edit Wall").click();
  await button("Wallpaper002C").click();
  await button("Apply").click();
  await saved(3);
  const after = await design();
  expect(after.finishes).toHaveLength(3);
  expect(after.finishes.slice(0, 2)).toEqual(floors);
  expect(after.finishes[2]).toMatchObject({
    side: "B",
    assetId: "ambientcg-wallpaper002c",
  });
  await page.screenshot({ path: testInfo.outputPath("3d.png") });
  await page.getByRole("button", { name: /Undo/ }).click();
  await saved(4);
  expect((await design()).finishes).toEqual(after.finishes.slice(0, 2));
  await page.getByRole("button", { name: /Redo/ }).click();
  await saved(5);
  expect((await design()).finishes).toEqual(after.finishes);
  const elements = await page.locator(".fp-view canvas").elementHandles();
  expect(elements).toHaveLength(2);
  for (let i = 0; i < 3; i++) {
    await button("Floor Plan").click();
    await expect(page.locator(".fp-library")).toBeVisible();
    await button("Design Studio").click();
    await expect(props).toContainText("Wallpaper002C");
  }
  for (const el of elements)
    expect(await el.evaluate((e) => e.isConnected)).toBe(true);
  await page.setViewportSize({ width: 1180, height: 720 });
  await expect
    .poll(() => canvas.evaluate((c) => c.clientWidth))
    .toBeLessThan(800);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollHeight <= innerHeight,
    ),
  ).toBe(true);
  await button("Top-down").click();
  await page.reload();
  await saved(5);
  await expect(page.locator(".finish-plan line[data-face=B]")).toHaveCount(1);
  await expect(page.locator(".finish-plan path[fill^=url]")).toHaveCount(2);
  await page.getByLabel("Room floor").selectOption({ label: "Bedroom" });
  await button("Remove finish").click();
  await saved(6);
  await expect(page.locator(".finish-plan path[fill^=url]")).toHaveCount(1);
  await category("Solid colours").click();
  await category("Greens").click();
  await expect(items).toHaveCount(4);
  await button("Sage").click();
  await saved(7);
  await expect(page.locator('.finish-plan path[fill="#c5d3bc"]')).toHaveCount(
    1,
  );
  await expect(props).toContainText("#C5D3BC");
  await page.screenshot({ path: testInfo.outputPath("solid.png") });
  expect(errors).toEqual([]);
});
