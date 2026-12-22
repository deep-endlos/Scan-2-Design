import { test, expect } from "@playwright/test";

// Runs against a seeded local stack, like catalogue.spec.ts.
test("the renovation worker plays over a saved finish and never replaces it", async ({
  page,
  request,
}) => {
  test.setTimeout(120000);
  page.setDefaultTimeout(15000);
  const base = "/api/v1/scan-design/projects";
  const { id } = await (
    await request.post(base, {
      data: {
        name: "Renovation acceptance",
        starter: "one-bedroom",
        propertyType: "apartment",
      },
    })
  ).json();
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
  const saved = async () =>
    (await (await request.get(url + "/design")).json()).finishes;
  const canvas = page.locator(".fp-studio canvas[aria-label='3D model']");
  const sidebar = page.getByRole("complementary", { name: "Catalogue" });
  async function open() {
    const worker = page.waitForResponse(/renovation\/worker\.glb/);
    await page.goto("/scan-design/projects/" + id + "/design-studio");
    await page.getByRole("button", { name: "3D", exact: true }).click();
    await worker;
    await page.getByLabel("Room floor").selectOption({ label: "Living" });
    await sidebar
      .getByRole("navigation")
      .getByRole("button", { name: "Solid colours", exact: true })
      .click();
  }
  const colour = (i: number) =>
    sidebar.locator("article button").nth(i).click();

  await open();
  await page.waitForTimeout(3000);
  await colour(1);
  await expect(canvas).toHaveAttribute("data-renovation", "working");
  const [first] = await saved();
  // A second pick is saved at once and takes over the effect.
  await colour(2);
  await expect
    .poll(async () => (await saved())[0].assetId)
    .not.toBe(first.assetId);
  await expect(canvas).toHaveAttribute("data-renovation", "working");
  await page.getByRole("button", { name: /Undo/ }).click();
  await expect(canvas).toHaveAttribute("data-renovation", "idle");
  await expect.poll(async () => (await saved())[0].assetId).toBe(first.assetId);

  await page.getByLabel("Renovation animations").uncheck();
  await colour(3);
  await expect
    .poll(async () => (await saved())[0].assetId)
    .not.toBe(first.assetId);
  await expect(canvas).toHaveAttribute("data-renovation", "idle");

  // Without its files the worker stays away and finishes still apply.
  await page.route("**/renovation/*.glb", (route) => route.abort());
  await page.reload();
  await page.getByLabel("Renovation animations").check();
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.getByLabel("Room floor").selectOption({ label: "Living" });
  await sidebar
    .getByRole("navigation")
    .getByRole("button", { name: "Solid colours", exact: true })
    .click();
  const before = (await saved())[0].assetId;
  await colour(5);
  await expect.poll(async () => (await saved())[0].assetId).not.toBe(before);
  await expect(canvas).not.toHaveAttribute("data-renovation", /./);
});
