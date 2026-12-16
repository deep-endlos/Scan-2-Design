import { test, expect } from "@playwright/test";
test("draw from a template, edit, swap views and resume", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/scan-design");
  await page.getByRole("button", { name: "Draw floor plan" }).click();
  await page
    .locator(".starter-options")
    .getByRole("button", { name: /1 BHK/ })
    .click();
  await page.getByLabel("Project name").fill("Courtyard · 1 BHK");
  await page
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  const canvas = page.locator(".fp-pixi canvas");
  await expect(canvas).toBeVisible();
  await expect(page.locator(".fp-label")).toHaveCount(4);
  await expect(page.locator(".fp-mini canvas")).toBeVisible();
  const box = (await canvas.boundingBox())!;
  const c = { x: box.width / 2, y: box.height / 2 };
  const scale = Math.min(box.width / 8500, box.height / 6500) / 1.23;
  const at = (x: number, y: number) => ({
    position: { x: c.x + (x - 4000) * scale, y: c.y + (3000 - y) * scale },
  });
  const tile = (s: string) =>
    page.locator(".fp-library").getByRole("button", { name: s, exact: true });
  await tile("Column").hover();
  await tile("Circle column").click();
  await canvas.click(at(2000, 1600));
  await expect(page.getByLabel("Diameter")).toBeVisible();
  await page.getByLabel("Diameter").fill("500");
  await page.getByLabel("Diameter").press("Enter");
  await page.getByRole("button", { name: /Undo/ }).click();
  await page.getByRole("button", { name: /Redo/ }).click();
  await tile("Column").hover();
  await tile("Square column").click();
  await canvas.click(at(700, 2600));
  await tile("Beam").click();
  await canvas.click(at(2200, 5100));
  await tile("Staircase").hover();
  await tile("U-shaped stairs").click();
  await canvas.click(at(6300, 4200));
  await expect(page.locator(".fp-properties h2")).toContainText(
    "U-shaped stairs",
  );
  await tile("Floor opening").click();
  await canvas.click(at(3300, 2000));
  await expect(page.locator(".fp-properties h2")).toContainText(
    "Floor opening",
  );
  await tile("Door").hover();
  await tile("Sliding door").click();
  await canvas.click(at(6800, 6000));
  await expect(page.getByLabel("Style")).toHaveValue("sliding");
  await expect(page.locator(".fp-studio header small")).toContainText("Saved");
  await page.locator(".fp-switch").getByText("3D").click();
  await expect(page.locator(".fp-main .sd-viewer3d canvas")).toBeVisible();
  await page.locator(".fp-expand").click();
  await page.reload();
  await expect(canvas).toBeVisible();
  const result = await page.request.get(
    "/api/v1/scan-design/projects/" +
      page.url().split("/").at(-1) +
      "/floorplan",
  );
  const level = (await result.json()).document.levels[0];
  expect(level.fixtures.map((f: { kind: string }) => f.kind)).toEqual([
    "round",
    "u-stair",
    "void",
  ]);
  expect(level.fixtures[0].widthMm).toBe(500);
  expect(level.structural.map((s: { kind: string }) => s.kind)).toEqual([
    "column",
    "beam",
  ]);
  expect(level.openings.at(-1).swing).toBe("sliding");
  expect(errors).toEqual([]);
});
test("divide a rectangle and save a second room", async ({ page }) => {
  await page.goto("/scan-design");
  await page.getByRole("button", { name: "Draw floor plan" }).click();
  await page.getByLabel("Project name").fill("Two rooms");
  await page
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  const canvas = page.locator(".fp-pixi canvas");
  await expect(canvas).toBeVisible();
  const b = (await canvas.boundingBox())!;
  const s = Math.min(b.width / 8500, b.height / 6500) / 1.23;
  await page
    .getByRole("button", { name: "Straight wall", exact: true })
    .click();
  for (const y of [-3000, 3000])
    await canvas.click({
      position: { x: b.width / 2, y: b.height / 2 + y * s },
    });
  await expect(page.locator(".fp-label")).toHaveCount(2);
  await expect(page.locator(".fp-studio header small")).toContainText(
    "Saved · v2",
  );
  await page.reload();
  await expect(page.locator(".fp-label")).toHaveCount(2);
  const path =
    "/api/v1/scan-design/projects/" +
    page.url().split("/").at(-1) +
    "/floorplan";
  await canvas.evaluate((e) => e.setAttribute("data-live", "yes"));
  await page.getByRole("button", { name: /Review & validate/ }).click();
  await page.getByRole("button", { name: "Run layout validation" }).click();
  await expect(
    page.getByRole("button", { name: "Generate 3D model" }),
  ).toBeEnabled({ timeout: 20000 });
  await expect(canvas).toHaveAttribute("data-live", "yes");
  await expect
    .poll(
      async () =>
        (await (await page.request.get(path)).json()).validation?.review?.report
          ?.passed,
    )
    .toBe(true);
  await page.getByRole("button", { name: "Generate 3D model" }).click();
  await expect(page.locator(".fp-main .sd-viewer3d canvas")).toBeVisible();
  await page.getByRole("button", { name: "Run final validation" }).click();
  await expect(page.locator("#report-final")).toBeVisible({timeout:20000});
  await page.locator(".issue-list button").first().click();
  await expect(page.locator(".fp-main .fp-pixi canvas")).toBeVisible();
  await expect(canvas).toHaveAttribute("data-live", "yes");
});
test("import DXF and edit with the original drawing underneath", async ({
  page,
}) => {
  const project = await (
    await page.request.post("/api/v1/scan-design/projects", {
      data: { name: "CAD rectangle", propertyType: "apartment" },
    })
  ).json();
  await page.goto("/scan-design/projects/" + project.id);
  await page
    .getByLabel("Choose a floor plan file")
    .setInputFiles("../datasets/cad/sample_rectangle_centerline_mm.dxf");
  await page.getByRole("button", { name: "Upload floor plan" }).click();
  await expect(
    page.getByRole("button", { name: "Trace over CAD", exact: true }),
  ).toHaveAttribute("aria-pressed", "true", { timeout: 30000 });
  await expect(
    page.locator('.fp-source .cad-source__drawing[data-ready="true"]'),
  ).toBeVisible();
  const canvas = page.locator(".fp-pixi canvas");
  const frame = page.locator(".fp-source iframe");
  for (const key of ["x", "y", "width", "height"] as const) {
    expect(
      Math.abs(
        (await canvas.boundingBox())![key] - (await frame.boundingBox())![key],
      ),
    ).toBeLessThan(1);
  }
  // Hover clear of the room name, which takes the pointer in Select mode.
  await canvas.hover({ position: { x: 60, y: 60 } });
  await page.mouse.wheel(0, -125);
  await page
    .locator(".fp-library")
    .getByRole("button", { name: "Column", exact: true })
    .hover();
  await page.getByRole("button", { name: "Square column" }).click();
  await canvas.click();
  await expect(page.locator(".fp-studio header small")).toContainText(
    "Saved · v2",
  );
  await page.reload();
  await expect(canvas).toBeVisible();
  const v = await (
    await page.request.get(
      "/api/v1/scan-design/projects/" + project.id + "/floorplan",
    )
  ).json();
  expect(v.cadV3.draft.level.structural.at(-1).kind).toBe("column");
});

test("trace a calibrated PNG on the Pixi canvas and resume",async ({page})=>{
 const project=await (await page.request.post("/api/v1/scan-design/projects",{data:{name:"Raster rectangle",propertyType:"apartment"}})).json();
 await page.goto("/scan-design/projects/"+project.id);
 const png=await page.evaluate(()=>{const el=document.createElement("canvas");el.width=480;el.height=320;el.getContext("2d")!.strokeRect(60,60,360,200);return el.toDataURL().split(",")[1]!});
 await page.getByLabel("Choose a floor plan file").setInputFiles({name:"trace.png",mimeType:"image/png",buffer:Buffer.from(png,"base64")});
 await page.getByRole("button",{name:"Upload floor plan"}).click();
 await expect(page.getByLabel("Calibration image").locator("canvas")).toBeVisible({timeout:20000});
 for(const [label,value] of Object.entries({"A X (px)":"30","A Y (px)":"30","B X (px)":"230","B Y (px)":"30","Real distance (mm)":"2000"}))
 await page.getByLabel(label,{exact:true}).fill(value);
 await page.getByRole("button",{name:"Apply scale"}).click();
 const image=page.getByAltText("Calibrated underlay");
 await expect(image).toBeVisible();
 await page.getByRole("button",{name:"Rect wall",exact:true}).click();
 const box=(await image.boundingBox())!;
 for(const k of [0.25,0.75])await page.mouse.click(box.x+k*box.width,box.y+k*box.height);
 await expect(page.locator(".fp-label")).toHaveCount(1);
 await expect(page.locator(".fp-studio header small")).toContainText("Saved");
 await page.reload();
 await expect(image).toBeVisible();
 await expect(page.locator(".fp-label")).toHaveCount(1);
});
test("columns snap by their faces, stretch from grips and the 3D preview stays live", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/scan-design");
  await page.getByRole("button", { name: "Draw floor plan" }).click();
  await page.getByLabel("Project name").fill("Column grips");
  await page
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  const canvas = page.locator(".fp-pixi canvas");
  await expect(canvas).toBeVisible();
  const path =
    "/api/v1/scan-design/projects/" +
    page.url().split("/").at(-1) +
    "/floorplan";
  type Level = {
    nodes: { id: string; x: number; y: number }[];
    walls: { startNodeId: string; endNodeId: string; thicknessMm: number }[];
    structural: {
      geometry: { center: { x: number; y: number }; widthMm: number; depthMm: number };
    }[];
  };
  const level = async (): Promise<Level> =>
    (await (await page.request.get(path)).json()).document.levels[0];
  const start = await level();
  const xs = start.nodes.map((n) => n.x),
    ys = start.nodes.map((n) => n.y);
  const [x0, x1, y0, y1] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  ];
  const half = start.walls[0]!.thicknessMm / 2;
  const b = (await canvas.boundingBox())!;
  const mm = Math.max(
    (x1 - x0 + 500) / b.width,
    (y1 - y0 + 500) / b.height,
  ) * 1.23;
  const at = (x: number, y: number) => ({
    x: b.x + b.width / 2 + (x - (x0 + x1) / 2) / mm,
    y: b.y + b.height / 2 + ((y0 + y1) / 2 - y) / mm,
  });
  // Text-only room labels, no bubble.
  await expect(page.locator(".fp-label").first()).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
  const tile = (s: string) =>
    page.locator(".fp-library").getByRole("button", { name: s, exact: true });
  await tile("Column").hover();
  await tile("Square column").click();
  // Click slightly off the inside corner: the column's corner lands flush on both wall faces.
  const inner = { x: x0 + half, y: y0 + half };
  const near = at(inner.x + 175 + 3 * mm, inner.y + 175 + 4 * mm);
  // Travel over the canvas, not across the library flyouts.
  await page.mouse.move(b.x + b.width / 2, b.y + 20);
  await page.mouse.move(near.x, near.y, { steps: 4 });
  await page.mouse.click(near.x, near.y);
  await expect.poll(async () => (await level()).structural.length).toBe(1);
  expect((await level()).structural[0]!.geometry.center).toEqual({
    x: inner.x + 175,
    y: inner.y + 175,
  });
  // Stretch from the east grip by 600 mm; the west face stays on the wall.
  const east = at(inner.x + 350, inner.y + 175);
  const pulled = at(inner.x + 950, inner.y + 175);
  await page.mouse.move(east.x, east.y);
  await page.mouse.down();
  await page.mouse.move(east.x + 10, east.y, { steps: 3 });
  await page.mouse.move(pulled.x, pulled.y, { steps: 6 });
  await expect(page.locator(".fp-length")).toContainText("× 350");
  await page.mouse.up();
  await expect
    .poll(async () => Math.round((await level()).structural[0]!.geometry.widthMm / 10))
    .toBe(95);
  const stretched = (await level()).structural[0]!.geometry;
  expect(stretched.center.x - stretched.widthMm / 2).toBeCloseTo(inner.x, 0);
  // Drag the body: it moves by the pointer delta rather than jumping to its centre.
  const body = at(stretched.center.x, stretched.center.y);
  const dropped = at(stretched.center.x + 1000, stretched.center.y + 1000);
  await page.mouse.move(body.x, body.y);
  await page.mouse.down();
  await page.mouse.move(dropped.x, dropped.y, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => Math.round((await level()).structural[0]!.geometry.center.y))
    .toBeGreaterThan(stretched.center.y + 900);
  // The mini 3D preview can be orbited in place without swapping views.
  const mini = page.locator(".fp-mini .sd-viewer3d canvas");
  await expect(mini).toBeVisible();
  const m = (await mini.boundingBox())!;
  await page.mouse.move(m.x + m.width / 2, m.y + m.height / 2);
  await page.mouse.down();
  await page.mouse.move(m.x + m.width / 2 + 60, m.y + m.height / 2 + 20, {
    steps: 5,
  });
  await page.mouse.up();
  await expect(page.locator(".fp-main .fp-pixi canvas")).toBeVisible();
  await page.locator(".fp-mini .fp-expand").click();
  await expect(page.locator(".fp-main .sd-viewer3d canvas")).toBeVisible();
  expect(errors).toEqual([]);
});
test("outdoor lawns, rotating stairs and arc walls edit like single objects", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/scan-design");
  await page.getByRole("button", { name: "Draw floor plan" }).click();
  await page.getByLabel("Project name").fill("Lawn and arcs");
  await page
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  const canvas = page.locator(".fp-pixi canvas");
  await expect(canvas).toBeVisible();
  const path =
    "/api/v1/scan-design/projects/" +
    page.url().split("/").at(-1) +
    "/floorplan";
  const level = async () =>
    (await (await page.request.get(path)).json()).document.levels[0];
  const b = (await canvas.boundingBox())!;
  const mm = Math.max(8500 / b.width, 6500 / b.height) * 1.23;
  const at = (x: number, y: number) => ({
    x: b.x + b.width / 2 + (x - 4000) / mm,
    y: b.y + b.height / 2 + (3000 - y) / mm,
  });
  const go = async (x: number, y: number) => {
    const p = at(x, y);
    // Stay clear of the 22 px auto-pan band at the canvas edge.
    await page.mouse.move(b.x + b.width / 2, b.y + 80);
    await page.mouse.move(p.x, p.y, { steps: 3 });
    return p;
  };
  const click = async (x: number, y: number) => {
    const p = await go(x, y);
    await page.mouse.click(p.x, p.y);
  };
  const tile = (s: string) =>
    page.locator(".fp-library").getByRole("button", { name: s, exact: true });

  // Outdoor area: a free lawn outside the house, no walls, no new room.
  await tile("Outdoor area").click();
  for (const [x, y] of [
    [8300, 1000],
    [8800, 1000],
    [8800, 5000],
    [8300, 5000],
  ] as const)
    await click(x, y);
  await expect(page.locator(".fp-hint")).toContainText("Shaded area");
  await expect(page.locator(".fp-steps")).toContainText("4 corners");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await level()).outdoorAreas?.length).toBe(1);
  const lawn = await level();
  expect(lawn.outdoorAreas[0].surface).toBe("lawn");
  expect(lawn.walls).toHaveLength(4);
  expect(lawn.rooms).toHaveLength(1);
  await expect(page.locator(".fp-properties h2")).toContainText("Outdoor area");
  await expect(page.locator(".fp-label.fp-outdoor")).toContainText("2.00 m²");

  // Stairs: R turns a quarter, the round grip turns freely with 15° locks.
  await page.keyboard.press("Escape");
  await tile("Staircase").hover();
  await tile("Straight stairs").click();
  await click(5500, 3000);
  await expect.poll(async () => (await level()).fixtures?.length).toBe(1);
  await page.keyboard.press("r");
  await expect
    .poll(async () => (await level()).fixtures[0].rotationDeg)
    .toBe(90);
  // After a quarter turn the grip sits beside the stair's far end.
  const grip = at(5500 - 1800 - 30 * mm, 3000);
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  const aim = at(5500 - 1000, 3000 + 1000);
  await page.mouse.move(aim.x, aim.y, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(async () => (await level()).fixtures[0].rotationDeg)
    .toBe(45);

  // Arc wall: one click anywhere selects the whole curve; dragging moves it whole.
  await page.keyboard.press("Escape");
  await tile("Arc wall").click();
  await click(1000, 1000);
  await click(1000, 4000);
  await click(2000, 2500);
  await expect
    .poll(async () => (await level()).walls.length)
    .toBeGreaterThan(8);
  await page.keyboard.press("Escape");
  await click(1782, 3312);
  await expect(page.locator(".fp-properties h2")).toContainText("Arc wall");
  await expect(page.locator(".fp-length")).toHaveText(/^R \d+ · [\d.]+° · L \d+ · T 150$/);
  const before = await level();
  const xs = (l: { nodes: { x: number; y: number }[] }) =>
    l.nodes.filter((n) => n.x > 500 && n.x < 2500).map((n) => n.x);
  const from = at(1782, 3312),
    to = at(2282, 3312);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(async () => Math.min(...xs(await level())))
    .toBeGreaterThan(Math.min(...xs(before)) + 400);
  await expect(page.locator(".fp-mini .sd-viewer3d canvas")).toBeVisible();
  expect(errors).toEqual([]);
});
test("dragging a wall moves it live and the form fits the side panel", async ({
  page,
}) => {
  await page.goto("/scan-design");
  await page.getByRole("button", { name: "Draw floor plan" }).click();
  await page.getByLabel("Project name").fill("Live drag");
  await page
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  const canvas = page.locator(".fp-pixi canvas");
  await expect(canvas).toBeVisible();
  const b = (await canvas.boundingBox())!;
  const mm = Math.max(8500 / b.width, 6500 / b.height) * 1.23;
  const at = (x: number, y: number) => ({
    x: b.x + b.width / 2 + (x - 4000) / mm,
    y: b.y + b.height / 2 + (3000 - y) / mm,
  });
  const room = (
    await (
      await page.request.get(
        "/api/v1/scan-design/projects/" + page.url().split("/").at(-1) + "/floorplan",
      )
    ).json()
  ).document.levels[0].rooms[0];
  const xs = room.polygon.map((p: { x: number }) => p.x);
  const wider = String(Math.round(Math.max(...xs) - Math.min(...xs)) + 500);
  const from = at(8000, 3000),
    to = at(8500, 3000);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  // Before release the wall is already drawn at its new place: the room's
  // inside width already reads 500 mm wider on both long sides.
  await expect(page.locator(".fp-dim:not(.fp-extent)").filter({ hasText: wider })).toHaveCount(2);
  await page.mouse.up();
  await expect(page.locator(".fp-studio header small")).toContainText("Saved · v2");
  await expect(page.locator(".fp-dim:not(.fp-extent)").filter({ hasText: wider })).toHaveCount(2);
  // Opening details stack label-over-input in the narrow panel.
  await page.locator(".fp-side").getByRole("button", { name: "Add opening" }).click();
  const field = page.locator(".fp-side .sd2d-fields input").first();
  await expect(field).toBeVisible();
  expect((await field.boundingBox())!.width).toBeGreaterThan(90);
});
test("rooms show inside dimensions and their names drag within the room", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/scan-design");
  await page.getByRole("button", { name: "Draw floor plan" }).click();
  await page.getByLabel("Project name").fill("Dimensions and labels");
  await page
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  const canvas = page.locator(".fp-pixi canvas");
  await expect(canvas).toBeVisible();
  const path =
    "/api/v1/scan-design/projects/" +
    page.url().split("/").at(-1) +
    "/floorplan";
  const level = async () =>
    (await (await page.request.get(path)).json()).document.levels[0];
  const start = await level();
  const room = start.rooms[0];
  const xs = room.polygon.map((p: { x: number }) => p.x),
    ys = room.polygon.map((p: { y: number }) => p.y);
  const inner = {
    w: String(Math.round(Math.max(...xs) - Math.min(...xs))),
    h: String(Math.round(Math.max(...ys) - Math.min(...ys))),
  };
  // Every inside side is measured, plus overall width and depth outside.
  await expect(page.locator(".fp-dim:not(.fp-extent)").filter({ hasText: inner.w })).toHaveCount(2);
  await expect(page.locator(".fp-dim:not(.fp-extent)").filter({ hasText: inner.h })).toHaveCount(2);
  await expect(page.locator(".fp-dim.fp-extent")).toHaveCount(2);

  // Drag the room name: it follows the pointer and is saved where dropped.
  const label = page.locator(".fp-label.fp-drag").first();
  const box = (await label.boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x - 150, from.y + 90, { steps: 8 });
  // Leaving the room keeps it at the last spot inside.
  await page.mouse.move(from.x - 2000, from.y + 90, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await level()).rooms[0].labelPoint).toBeTruthy();
  const saved = (await level()).rooms[0];
  expect(saved.labelPoint.x).toBeGreaterThan(Math.min(...xs));
  expect(saved.labelPoint.x).toBeLessThan(Math.max(...xs));
  await page.reload();
  await expect(canvas).toBeVisible();
  const moved = (await page.locator(".fp-label.fp-drag").first().boundingBox())!;
  expect(moved.x + moved.width / 2).toBeLessThan(from.x - 60);
  // Double-click puts it back to automatic placement.
  await page.locator(".fp-label.fp-drag").first().dblclick();
  await expect.poll(async () => (await level()).rooms[0].labelPoint).toBeUndefined();
  expect(errors).toEqual([]);
});
test("the 2D preview beside the 3D view cannot drag anything", async ({ page }) => {
  await page.goto("/scan-design");
  await page.getByRole("button", { name: "Draw floor plan" }).click();
  await page.getByLabel("Project name").fill("Read-only preview");
  await page
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  await expect(page.locator(".fp-pixi canvas")).toBeVisible();
  const path =
    "/api/v1/scan-design/projects/" +
    page.url().split("/").at(-1) +
    "/floorplan";
  const nodes = async () =>
    JSON.stringify(
      (await (await page.request.get(path)).json()).document.levels[0].nodes,
    );
  const before = await nodes();
  await page.locator(".fp-switch").getByText("3D").click();
  await expect(page.locator(".fp-main .sd-viewer3d canvas")).toBeVisible();
  const mini = page.locator(".fp-mini .fp-pixi canvas");
  const b = (await mini.boundingBox())!;
  const mm = Math.max(8500 / b.width, 6500 / b.height) * 1.23;
  // Grab the right-hand wall and pull it.
  const wall = { x: b.x + b.width / 2 + 4000 / mm, y: b.y + b.height / 2 };
  await page.mouse.move(wall.x, wall.y);
  await page.mouse.down();
  await page.mouse.move(wall.x + 40, wall.y + 10, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(1500);
  expect(await nodes()).toBe(before);
  await expect(page.locator(".fp-studio header small")).toContainText("Saved · v1");
  await expect(page.locator(".fp-main .sd-viewer3d canvas")).toBeVisible();
});
