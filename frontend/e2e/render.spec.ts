import { test, expect } from "@playwright/test";

test("render the approved design and reload the gallery", async ({ page }) => {
  test.setTimeout(360000);
  const id = process.env.SD_RENDER_PROJECT;
  test.skip(!id, "Set SD_RENDER_PROJECT to an approved local project.");
  await page.goto("/scan-design/projects/" + id + "/design-studio");
  const open = () =>
    page.getByRole("button", { name: "Render", exact: true }).click();
  await open();
  await expect(page.locator(".fp-main .sd-viewer3d canvas")).toBeVisible();
  await page.getByLabel("Quality").selectOption("draft");
  if (process.env.SD_RENDER_WALL_TEST === "1") {
    // One-bedroom starter. Look through the southern wall from 1 mm
    // outside its face, inside the walk camera's near clipping distance.
    await page.route("**/renders", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const data = route.request().postDataJSON();
      data.camera = {
        position: [3, 1.5, -0.101],
        target: [2.6, 1.4, 0.9],
        verticalFov: Math.PI / 3,
      };
      await route.continue({ postData: JSON.stringify(data) });
    });
  }
  const accepted = page.waitForResponse(
    (r) => r.url().endsWith("/renders") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Render current view" }).click();
  const response = await accepted;
  expect(response.status()).toBe(202);
  const record = await response.json();
  const img = page.locator('img[src*="' + record.id + '"]');
  await expect(img).toBeVisible({ timeout: 300000 });
  await page.reload();
  await open();
  await img.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      img.evaluate((e) => [
        (e as HTMLImageElement).naturalWidth,
        (e as HTMLImageElement).naturalHeight,
      ]),
    )
    .toEqual([512, 288]);
  // A decoded PNG of the right size can still be a black wall interior.
  const visible = await img.evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 36;
    const context = canvas.getContext("2d")!;
    context.drawImage(element as HTMLImageElement, 0, 0, 64, 36);
    return context
      .getImageData(0, 0, 64, 36)
      .data.some((channel, index) => index % 4 !== 3 && channel > 8);
  });
  expect(visible).toBe(true);
  const url = response.url();
  const headers = { Origin: new URL(url).origin };
  for (const [patch, status] of [
    [{ revision: record.settings.revision + 1 }, 409],
    [{ schemaVersion: 2 }, 400],
  ] as const) {
    const rejected = await page.request.post(url, {
      headers,
      data: { ...record.settings, ...patch },
    });
    expect(rejected.status()).toBe(status);
  }
});
