import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import {
  API_BASE_PATH,
  floorplanVersionSchema,
  projectDetailsSchema,
  sourceDetailsSchema,
} from "@scan-design/shared";
import { fitPlan, planToScreen } from "../src/editor2d/coordinates";

const workflow = (page: Page) =>
  page.getByRole("navigation", { name: "Project workflow" });
const currentStep = (page: Page) =>
  workflow(page).locator('[aria-current="step"]');
const saved = (page: Page) =>
  page.getByRole("status").filter({ hasText: /^Saved · version \d+$/ });
const sourceReview = (page: Page) =>
  page.getByRole("heading", { name: /^Review (DXF|PNG|JPG|PDF) source$/ });
const layout = (page: Page) =>
  page.getByRole("heading", { name: "Review the 2D layout" });
const planElement = (page: Page) => page.getByLabel("Plan element");
const finalButton = (page: Page) =>
  page.getByRole("button", { name: "Run final validation" });
const studio = (page: Page) =>
  page.getByRole("heading", { name: "Design Studio" });

function projectUrl(page: Page) {
  const projectId = new URL(page.url()).pathname.split("/")[3];
  return `${API_BASE_PATH}/projects/${projectId}`;
}

async function readProject(page: Page) {
  const response = await page.request.get(projectUrl(page));
  expect(response.ok()).toBe(true);
  return projectDetailsSchema.parse(await response.json());
}

async function readVersion(page: Page) {
  const response = await page.request.get(projectUrl(page) + "/floorplan");
  expect(response.ok()).toBe(true);
  return floorplanVersionSchema.parse(await response.json());
}

async function readSource(page: Page) {
  const project = await readProject(page);
  const response = await page.request.get(
    projectUrl(page) + "/sources/" + project.currentSourceId,
  );
  return sourceDetailsSchema.parse(await response.json());
}

async function createProject(page: Page, label: string) {
  await page.goto("/scan-design");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name").fill(label);
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(
    page.getByRole("heading", { name: label, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Upload a floor plan" }),
  ).toBeVisible();
}

test("scanner handoff offers all layout methods and renders a local desktop QR", async ({ page }) => {
  const project = {
    id: "scanner-web-fixture",
    name: "Scanner web fixture",
    propertyType: "apartment",
    source: "upload",
    status: "draft",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const code = "a".repeat(43);
  const channels: string[] = [];
  await page.route("**/api/v1/scan-design/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === API_BASE_PATH + "/projects") {
      return route.fulfill({ status: request.method() === "POST" ? 201 : 200,
        json: request.method() === "POST" ? project : { items: [], page: 1, pageSize: 12, total: 0 } });
    }
    if (path.endsWith("/scanner-pairing")) {
      channels.push(request.postDataJSON().channel);
      return route.fulfill({ status: 201, json: {
        code, handoffUrl: "https://scanner.example.invalid/pair#code=" + code,
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      } });
    }
    if (path.endsWith("/events"))
      return route.fulfill({ contentType: "text/event-stream", body: ": connected\n\n" });
    if (path.endsWith("/scans/latest"))
      return route.fulfill({ json: { scan: {
        projectId: project.id, scanId: "0f8b6c1e-2f4a-4d0b-9a53-1c2d3e4f5a6b", expectedRevision: "r",
        status: "failed", expiresAt: new Date(Date.now() + 300_000).toISOString(),
        error: { code: "SCAN_GEOMETRY_INVALID", message: "A room is not closed." },
      } } });
    if (path.endsWith("/" + project.id)) return route.fulfill({ json: project });
    return route.fulfill({ status: 404, json: { error: { code: "INVALID_REQUEST", message: "Unexpected fixture request" } } });
  });
  await createProject(page, project.name);
  await expect(page.getByRole("button", { name: /^Draw Start/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Upload Import/ })).toBeVisible();
  await page.getByRole("button", { name: /^Scan Capture/ }).click();
  const qr = page.getByRole("img", { name: /scan to pair this project/i });
  await expect(qr).toBeVisible();
  await expect(qr).toHaveAttribute("src", /^data:image\/png;base64,/);
  expect(channels).toEqual(["qr"]);
  await expect(page.getByRole("alert")).toContainText(
    "Your last phone scan couldn’t be used. A room is not closed.",
  );
  await page.getByRole("button", { name: /^Draw Start/ }).click();
  await expect(page.getByRole("heading", { name: "Choose a drawing template" })).toBeVisible();
  await page.getByRole("button", { name: /^Upload Import/ }).click();
  await expect(page.getByRole("heading", { name: "Upload a floor plan" })).toBeVisible();
  await page.goto("/pair#code=" + code);
  await expect(page.getByRole("heading", { name: "Open the NestLIKE scanner" })).toBeVisible();
  await expect(page).toHaveURL(/\/pair$/);
});

test("scanner handoff offers a Universal Link on iOS and handles unavailable pairing", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { get: () => "iPhone" });
  });
  const project = {
    id: "scanner-mobile-fixture",
    name: "Mobile scanner fixture",
    propertyType: "apartment",
    source: "upload",
    status: "draft",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const code = "b".repeat(43);
  let calls = 0;
  await page.route("**/api/v1/scan-design/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/scanner-pairing")) {
      expect(request.postDataJSON().channel).toBe("universal_link");
      if (++calls === 1)
        return route.fulfill({ status: 503, json: { error: { code: "NOT_IMPLEMENTED", message: "Account integration unavailable" } } });
      return route.fulfill({ status: 201, json: {
        code, handoffUrl: "https://scanner.example.invalid/pair#code=" + code,
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      } });
    }
    if (path.endsWith("/events"))
      return route.fulfill({ contentType: "text/event-stream", body: ": connected\n\n" });
    return route.fulfill({ json: project });
  });
  await page.goto("/scan-design/projects/" + project.id);
  await page.getByRole("button", { name: /^Scan Capture/ }).click();
  await expect(page.getByRole("alert")).toContainText("Account integration unavailable");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("link", { name: "Open Scanner" })).toHaveAttribute("href", "https://scanner.example.invalid/pair#code=" + code);
  await expect(page.getByRole("img", { name: /scan to pair this project/i })).toHaveCount(0);
});

test("scanner app password can be set once from a code account", async ({ page }) => {
  let password: string | undefined;
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({ json: { user: {
      email: "asha@example.com", s2dVerified: true, isPasswordSet: !!password,
    } } }),
  );
  await page.route("**/api/user/set-password", (route) => {
    password = route.request().postDataJSON().password;
    return route.fulfill({ json: { success: true } });
  });
  await page.route("**/api/v1/scan-design/**", (route) =>
    route.fulfill({ json: { items: [], page: 1, pageSize: 12, total: 0 } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Set app password" }).click();
  await page.getByLabel(/^Password/).fill("a long enough one");
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByRole("button", { name: "Set app password" })).toHaveCount(0);
  expect(password).toBe("a long enough one");
});

async function dxfFile(beam = false) {
  const drawing = await readFile(
    new URL("../../shared/fixtures/dxf/simple-centerline.dxf", import.meta.url),
    "utf8",
  );
  const line =
    [0, "LINE", 8, "S-BEAM", 10, 100, 20, 500, 11, 2100, 21, 500].join("\n") +
    "\n";
  return {
    name: "synthetic.dxf",
    mimeType: "application/dxf",
    buffer: Buffer.from(
      beam
        ? drawing.replace(/0\r?\nENDSEC\r?\n0\r?\nEOF/, (end) => line + end)
        : drawing,
    ),
  };
}

async function imageFile(page: Page, mimeType = "image/png") {
  const base64 = await page.evaluate((type) => {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 320;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 480, 320);
    ctx.lineWidth = 3;
    ctx.strokeRect(60, 55, 345, 210);
    return canvas.toDataURL(type).split(",")[1]!;
  }, mimeType);
  return {
    name: mimeType === "image/jpeg" ? "synthetic.jpg" : "synthetic.png",
    mimeType,
    buffer: Buffer.from(base64, "base64"),
  };
}

function pdfFile() {
  const stream = (content: string) =>
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R >>",
    stream("0 0 0 RG 2 w 20 15 160 70 re S"),
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] /Contents 6 0 R >>",
    stream("0 0 0 RG 2 w 15 25 70 150 re S"),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += "xref\n0 7\n0000000000 65535 f \n";
  for (const offset of offsets)
    pdf += String(offset).padStart(10, "0") + " 00000 n \n";
  pdf += `trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return {
    name: "two-pages.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(pdf),
  };
}

async function pickFile(
  page: Page,
  file: { name: string; mimeType: string; buffer: Buffer },
) {
  await page.getByLabel("Choose a floor plan file").setInputFiles(file);
  await page.getByRole("button", { name: "Upload floor plan" }).click();
}

async function normalize(page: Page) {
  await expect(
    page.getByLabel("DXF layer preview").locator("canvas"),
  ).toHaveCount(1);
  await expect(
    page.getByRole("combobox", { name: "Drawing units", exact: true }),
  ).toHaveValue("mm");
  await page.getByLabel("Confirm drawing units").check();
  await page.getByLabel("Double-line walls").uncheck();
  await page.getByRole("button", { name: "Normalize drawing" }).click();
  await expect(layout(page)).toBeVisible();
  await expect(currentStep(page)).toContainText("2D layout");
}

async function confirmHeight(page: Page) {
  await page.getByRole("button", { name: "Confirm height" }).click();
  await expect(saved(page)).toBeVisible();
  expect((await readVersion(page)).document.levels[0]?.ceilingHeightMm).toBe(
    2700,
  );
}

async function thickness(page: Page, value: number) {
  await planElement(page).selectOption({ label: "Wall 1" });
  await page.getByLabel("Thickness (mm)").fill(String(value));
  await page
    .getByRole("group", { name: "Wall", exact: true })
    .getByRole("button", { name: "Apply" })
    .click();
}

async function typeRooms(page: Page) {
  const level = (await readVersion(page)).document.levels[0]!;
  expect(level.rooms.length).toBeGreaterThan(0);
  for (const room of level.rooms) {
    await planElement(page).selectOption(JSON.stringify(["room", room.id]));
    await page.getByLabel("Room type").selectOption("living");
  }
  await expect(saved(page)).toBeVisible();
  expect(
    (await readVersion(page)).document.levels[0]!.rooms.every(
      (room) => room.type === "living",
    ),
  ).toBe(true);
}

async function buildModel(page: Page) {
  await page.getByRole("button", { name: "Run layout validation" }).click();
  await expect(
    page.getByRole("region", { name: "Layout validation" }),
  ).toContainText("Passed");
  await page
    .getByRole("button", { name: /Generate 3D model|Return to 3D model/ })
    .click();
  await expect(page.getByLabel("3D model", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Top-down" })).toBeEnabled();
  await expect(
    page.getByText("The 3D viewer could not start.", { exact: false }),
  ).toHaveCount(0);
}

async function acceptModel(page: Page) {
  await finalButton(page).click();
  await expect(
    page.getByRole("region", { name: "Final validation" }),
  ).toContainText("Passed");
  await page.getByRole("button", { name: "Continue to Design Studio" }).click();
  await expect(studio(page)).toBeVisible();
  await expect(page).toHaveURL(/\/design-studio$/);
  await expect(page.getByLabel("3D model", { exact: true })).toBeVisible();
  expect((await readProject(page)).status).toBe("ready_for_design");
  const latest = await readVersion(page);
  expect(latest.validation?.final?.floorplanVersionId).toBe(latest.id);
  await expect(
    page.getByText(`Validated floor plan, version ${latest.version}`, {
      exact: false,
    }),
  ).toBeVisible();
}

async function trace(page: Page, width: number, height: number) {
  await expect(
    page.getByLabel("Calibration image").locator("canvas"),
  ).toHaveCount(1);
  const data = {
    "A X (px)": "30",
    "A Y (px)": "30",
    "B X (px)": "230",
    "B Y (px)": "30",
    "Real distance (mm)": "2000",
  };
  for (const [label, value] of Object.entries(data))
    await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole("button", { name: "Apply scale" }).click();
  await expect(layout(page)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Refresh underlay link" }),
  ).toBeVisible();
  await expect
    .poll(
      async () => (await readVersion(page)).document.levels[0]?.underlay?.scale,
    )
    .toBe(10);
  // The viewport fits the real underlay when its image finishes loading.
  await expect(page.getByText("Loading the calibrated underlay…")).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Add wall" }).click();
  const viewport = page.locator("[data-plan-viewport] .fp-pixi");
  await viewport.scrollIntoViewIfNeeded();
  const box = (await viewport.boundingBox())!;
  const camera = fitPlan(box, {
    min: { x: 0, y: -10 * height },
    max: { x: 10 * width, y: 0 },
  });
  const rectangle = [
    { x: width * 1.25, y: -height * 1.5 },
    { x: width * 8.25, y: -height * 1.5 },
    { x: width * 8.25, y: -height * 8 },
    { x: width * 1.25, y: -height * 8 },
  ];
  for (const [index, start] of rectangle.entries()) {
    const end = rectangle[(index + 1) % rectangle.length]!;
    for (const point of [start, end]) {
      const screen = planToScreen(point, camera);
      await viewport.click({ position: screen });
    }
  }
  await expect(saved(page)).toBeVisible();
  const level = (await readVersion(page)).document.levels[0]!;
  expect(level.walls).toHaveLength(4);
  expect(
    level.rooms,
    JSON.stringify({ nodes: level.nodes, walls: level.walls }),
  ).toHaveLength(1);
  expect(level.walls.every((wall) => wall.source.kind === "trace")).toBe(true);
}

function health(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") {
      problems.push(
        message.text().replace(/\?X-Amz-[^\s'"]+/gi, "?[signed parameters]"),
      );
    }
  });
  page.on("response", (response) => {
    if (response.status() >= 400)
      problems.push(
        `HTTP ${response.status()} ${new URL(response.url()).pathname}`,
      );
  });
  page.on("requestfailed", (request) => {
    const error = request.failure()?.errorText;
    if (error !== "net::ERR_ABORTED")
      problems.push(`${error} ${new URL(request.url()).pathname}`);
  });
  return () => expect(problems).toEqual([]);
}

test("DXF resumes, edits and reviews structural suggestions, navigates an issue, and opens Design Studio @compose-path", async ({
  page,
}) => {
  const checkHealth = health(page);
  await createProject(page, "DXF apartment");
  await page.reload();
  await pickFile(page, await dxfFile(true));
  await expect(sourceReview(page)).toBeVisible();
  await page.reload();
  await normalize(page);
  await confirmHeight(page);
  await thickness(page, 215);
  await expect(saved(page)).toBeVisible();
  await page.getByRole("button", { name: /suggestion 1/ }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(saved(page)).toBeVisible();
  const edited = await readVersion(page);
  expect(edited.document.levels[0]?.walls[0]?.thicknessMm).toBe(215);
  expect(
    edited.document.levels[0]?.structural.some(
      (item) => item.kind === "beam" && item.status === "confirmed",
    ),
  ).toBe(true);
  await buildModel(page);
  await page.reload();
  await expect(page.getByLabel("3D model", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Top-down" }).click();
  await page.getByLabel("3D model", { exact: true }).click();
  await workflow(page).getByRole("button", { name: "2D layout" }).click();
  await expect(planElement(page)).toHaveValue(
    /^\["(room|wall|opening|structural)","/,
  );
  await workflow(page).getByRole("button", { name: "3D model" }).click();
  await finalButton(page).click();
  const failed = page.getByRole("region", { name: "Final validation" });
  await expect(failed).toContainText("Corrections required");
  await page.reload();
  await expect(currentStep(page)).toContainText("Validation");
  await failed
    .getByRole("button", { name: /room type/i })
    .first()
    .click();
  await expect(planElement(page)).toHaveValue(/^\["room","/);
  await typeRooms(page);
  await buildModel(page);
  await acceptModel(page);
  await page.reload();
  await expect(studio(page)).toBeVisible();
  await page.getByRole("button", { name: "Floor Plan", exact:true }).click();
  await thickness(page, 225);
  await expect(saved(page)).toBeVisible();
  expect((await readProject(page)).status).toBe("model_review");
  expect((await readVersion(page)).validation?.final).toBeUndefined();
  await expect(studio(page)).toHaveCount(0);
  checkHealth();
});

test("PNG signed underlay renews, then calibration and a manually traced room reach Design Studio @compose-path", async ({
  page,
}) => {
  const checkHealth = health(page);
  await createProject(page, "PNG trace");
  await pickFile(page, await imageFile(page));
  await expect(sourceReview(page)).toBeVisible();
  const source = await readSource(page);
  await expect(
    page.getByLabel("Calibration image").locator("canvas"),
  ).toHaveCount(1);
  const signedPath = new URL(source.underlay!.url).pathname;
  const renewalTimeout = Math.max(
    35_000,
    Date.parse(source.underlay!.expiresAt) - Date.now() + 10_000,
  );
  test.setTimeout(Math.max(test.info().timeout, renewalTimeout + 60_000));
  const renewal = page.waitForResponse(
    (response) => {
      const url = new URL(response.url());
      return (
        url.searchParams.has("X-Amz-Signature") &&
        url.pathname === signedPath &&
        response.ok()
      );
    },
    { timeout: renewalTimeout },
  );
  const renewed = await renewal;
  expect(renewed.url()).not.toBe(source.underlay?.url);
  await trace(page, source.raster!.widthPx, source.raster!.heightPx);
  await page.reload();
  await expect(layout(page)).toBeVisible();
  await confirmHeight(page);
  await thickness(page, 180);
  await expect(saved(page)).toBeVisible();
  await typeRooms(page);
  await buildModel(page);
  await acceptModel(page);
  checkHealth();
});

test("PDF renders a different page, resets the calibration form and completes validation @compose-path", async ({
  page,
}) => {
  const checkHealth = health(page);
  await createProject(page, "PDF trace");
  await pickFile(page, pdfFile());
  await expect(page.getByText("Showing page 1 of 2")).toBeVisible();
  const pageOne = await readSource(page);
  await page.getByLabel("A X (px)").fill("30");
  await page.getByLabel("PDF page").selectOption("2");
  await page.getByRole("button", { name: "Render page" }).click();
  await expect(page.getByText("Showing page 2 of 2")).toBeVisible();
  await expect(page.getByLabel("A X (px)")).toHaveValue("");
  const pageTwo = await readSource(page);
  expect(pageTwo.raster?.rasterKey).not.toBe(pageOne.raster?.rasterKey);
  expect(pageTwo.raster!.heightPx).toBeGreaterThan(pageTwo.raster!.widthPx);
  await page.reload();
  await expect(page.getByText("Showing page 2 of 2")).toBeVisible();
  await trace(page, pageTwo.raster!.widthPx, pageTwo.raster!.heightPx);
  await confirmHeight(page);
  await typeRooms(page);
  await buildModel(page);
  await acceptModel(page);
  checkHealth();
});

const checkpointFile = process.env.SD_COMPOSE_CHECKPOINT;

function rectangleDxfFile() {
  const nodes = [
    [0, 0],
    [6000, 0],
    [6000, 4000],
    [0, 4000],
  ] as const;
  const header = [
    0,
    "SECTION",
    2,
    "HEADER",
    9,
    "$INSUNITS",
    70,
    4,
    0,
    "ENDSEC",
    0,
    "SECTION",
    2,
    "ENTITIES",
  ];
  const walls = nodes.flatMap(([x, y], index) => {
    const [nextX, nextY] = nodes[(index + 1) % nodes.length]!;
    return [0, "LINE", 8, "A-WALL", 10, x, 20, y, 11, nextX, 21, nextY];
  });
  return {
    name: "rectangle-6000x4000.dxf",
    mimeType: "application/dxf",
    buffer: Buffer.from(
      [...header, ...walls, 0, "ENDSEC", 0, "EOF", ""].join("\n"),
    ),
  };
}

test(
  "deployed DXF streams job events and saves a validated model",
  { tag: "@compose-seed" },
  async ({ page }) => {
    test.skip(!checkpointFile, "Run with the isolated Compose smoke runner.");
    const checkHealth = health(page);
    await createProject(page, "Compose persistence apartment");
    const events = await fetch(
      new URL(projectUrl(page) + "/events", page.url()),
      {
        signal: AbortSignal.timeout(45_000),
      },
    );
    expect(events.headers.get("content-type")).toContain("text/event-stream");
    const stream = events
      .body!.pipeThrough(new TextDecoderStream())
      .getReader();
    try {
      expect((await stream.read()).value).toContain(": connected");
      await pickFile(page, rectangleDxfFile());
      await expect(sourceReview(page)).toBeVisible();
      let received = "";
      while (!received.includes("event: job.done\n")) {
        const chunk = await stream.read();
        expect(chunk.done).toBe(false);
        received += chunk.value;
      }
    } finally {
      await stream.cancel().catch(() => undefined);
    }
    await page.reload();
    await expect(sourceReview(page)).toBeVisible();
    await normalize(page);
    const extracted = (await readVersion(page)).document.levels[0]!;
    expect(extracted.walls).toHaveLength(4);
    expect(extracted.rooms).toHaveLength(1);
    expect(Math.max(...extracted.nodes.map(({ x }) => x))).toBe(6000);
    expect(Math.max(...extracted.nodes.map(({ y }) => y))).toBe(4000);
    await confirmHeight(page);
    await typeRooms(page);
    await buildModel(page);
    await acceptModel(page);
    await page.reload();
    await expect(studio(page)).toBeVisible();
    const version = await readVersion(page);
    const source = await readSource(page);
    await writeFile(
      checkpointFile!,
      JSON.stringify({
        path: new URL(page.url()).pathname,
        versionId: version.id,
        sourceId: source.id,
      }),
    );
    checkHealth();
  },
);

test(
  "deployed model and signed source survive a complete stack restart",
  { tag: "@compose-resume" },
  async ({ page }) => {
    test.skip(!checkpointFile, "Run with the isolated Compose smoke runner.");
    const checkpoint = JSON.parse(await readFile(checkpointFile!, "utf8")) as {
      path: string;
      versionId: string;
      sourceId: string;
    };
    const checkHealth = health(page);
    await page.goto(checkpoint.path);
    await expect(studio(page)).toBeVisible();
    await expect(page.getByLabel("3D model", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Top-down" })).toBeEnabled();
    expect((await readProject(page)).status).toBe("ready_for_design");
    const version = await readVersion(page);
    expect(version.id).toBe(checkpoint.versionId);
    expect(version.validation?.final?.floorplanVersionId).toBe(
      checkpoint.versionId,
    );
    expect(version.validation?.final?.report.passed).toBe(true);
    expect(
      version.document.levels[0]?.rooms.every((room) => room.type === "living"),
    ).toBe(true);
    const source = await readSource(page);
    expect(source.id).toBe(checkpoint.sourceId);
    const download = new URL(source.download!.url);
    expect(download.origin).toBe(new URL(page.url()).origin);
    const response = await page.request.get(download.href);
    expect(response.ok()).toBe(true);
    expect(await response.body()).toEqual(rectangleDxfFile().buffer);
    checkHealth();
  },
);

test("cancels a pending PUT, recovers retryable worker failure without SSE, and resets the source", async ({
  page,
  request,
}) => {
  const fault = process.env.SD_E2E_STORAGE_FAULT_URL;
  expect(
    fault,
    "Run this suite with the isolated production harness.",
  ).toBeTruthy();
  await createProject(page, "Upload recovery");
  const putPattern = (url: URL) =>
    url.searchParams.has("X-Amz-Signature") && url.pathname.includes("staging");
  let releasePut!: () => void;
  let started!: () => void;
  const putIntercepted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const release = new Promise<void>((resolve) => {
    releasePut = resolve;
  });
  const delayPut = async (route: Route) => {
    if (route.request().method() !== "PUT") {
      await route.continue();
      return;
    }
    started();
    await release;
    await route.abort().catch(() => undefined);
  };
  await page.route(putPattern, delayPut);
  await pickFile(page, await dxfFile());
  await putIntercepted;
  await page.getByRole("button", { name: "Cancel upload" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: /Upload canceled/ }),
  ).toBeVisible();
  releasePut();
  await page.unroute(putPattern, delayPut);
  expect((await readProject(page)).status).toBe("draft");

  const ssePattern = "**/projects/*/events";
  let disconnected = 0;
  const abortStream = (route: Route) => {
    disconnected++;
    return route.abort("connectionreset");
  };
  await page.route(ssePattern, abortStream);
  await page.reload();
  await request.post(fault!);
  try {
    await pickFile(page, await dxfFile());
    await expect(
      page.getByRole("alert").getByText(/Could not read the verified source/),
    ).toBeVisible();
    await expect.poll(() => disconnected).toBeGreaterThan(0);
    expect((await readProject(page)).currentJob?.status).toBe("failed");
  } finally {
    await request.delete(fault!);
  }
  await page.unroute(ssePattern, abortStream);
  const liveStream = page.waitForResponse(
    (response) => response.url().endsWith("/events") && response.ok(),
  );
  await page.getByRole("button", { name: "Retry processing" }).click();
  await expect(sourceReview(page)).toBeVisible();
  await liveStream;
  const before = await readProject(page);
  expect(before.currentJob?.attempts).toBe(2);
  page.once("dialog", (dialog) => void dialog.dismiss());
  await page.getByRole("button", { name: "Upload again" }).click();
  await expect(sourceReview(page)).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Upload again" }).click();
  await expect(
    page.getByRole("heading", { name: "Upload a floor plan" }),
  ).toBeVisible();
  // Interrupt the API submission after the browser has uploaded the real bytes.
  let resumeCompletion!: () => void;
  let completing!: () => void;
  const completionStarted = new Promise<void>((resolve) => {
    completing = resolve;
  });
  const releaseCompletion = new Promise<void>((resolve) => {
    resumeCompletion = resolve;
  });
  const holdCompletion = async (route: Route) => {
    completing();
    await releaseCompletion;
    await route.abort().catch(() => undefined);
  };
  const completionRoute = "**/sources/*/complete";
  await page.route(completionRoute, holdCompletion);
  await pickFile(page, await imageFile(page));
  await completionStarted;
  await page.reload({ waitUntil: "domcontentloaded" });
  resumeCompletion();
  await page.unroute(completionRoute, holdCompletion);
  await page.getByRole("button", { name: "Finish previous upload" }).click();
  await expect(sourceReview(page)).toHaveText("Review PNG source");
  expect((await readProject(page)).currentSourceId).not.toBe(
    before.currentSourceId,
  );
});

test("lists and renames a saved project and resumes it from the dashboard", async ({
  page,
}) => {
  const checkHealth = health(page);
  await createProject(page, "Dashboard resume");
  const jpeg = await imageFile(page, "image/jpeg");
  const transfer = await page.evaluateHandle(
    ({ name, mimeType, bytes }) => {
      const data = new DataTransfer();
      data.items.add(
        new File([new Uint8Array(bytes)], name, { type: mimeType }),
      );
      return data;
    },
    { name: jpeg.name, mimeType: jpeg.mimeType, bytes: [...jpeg.buffer] },
  );
  await page
    .locator(".drop-area")
    .dispatchEvent("drop", { dataTransfer: transfer });
  await transfer.dispose();
  await page.getByRole("button", { name: "Upload floor plan" }).click();
  await expect(sourceReview(page)).toHaveText("Review JPG source");
  await expect(
    page.getByLabel("Calibration image").locator("canvas"),
  ).toHaveCount(1);
  await page.getByRole("link", { name: "All projects" }).click();
  const edit = page.getByRole("button", {
    name: "Edit details for Dashboard resume",
  });
  await expect(edit).toBeVisible();
  await edit.click();
  await page.getByLabel("Project name").fill("Renamed apartment");
  await page
    .getByRole("combobox", { name: "Property type" })
    .selectOption("villa");
  await page.getByRole("button", { name: "Save project details" }).click();
  await page.getByRole("link", { name: "Open Renamed apartment" }).click();
  await expect(
    page.getByRole("heading", { name: "Renamed apartment" }),
  ).toBeVisible();
  await expect(sourceReview(page)).toBeVisible();
  expect((await readProject(page)).propertyType).toBe("villa");
  checkHealth();
});

test("serializes rapid edits and preserves undo, redo and a conflicting draft", async ({
  page,
}) => {
  await createProject(page, "Concurrent editing");
  await pickFile(page, await dxfFile());
  await expect(sourceReview(page)).toBeVisible();
  await normalize(page);
  const versionRoute = "**/floorplan/versions";
  const original = await readVersion(page);
  const bases: number[] = [];
  let release!: () => void;
  let firstSaved!: () => void;
  const savedAtServer = new Promise<void>((resolve) => {
    firstSaved = resolve;
  });
  const holdAcknowledgement = new Promise<void>((resolve) => {
    release = resolve;
  });
  const holdSave = async (route: Route) => {
    const body = route.request().postDataJSON() as { baseVersion: number };
    bases.push(body.baseVersion);
    if (bases.length === 1) {
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      firstSaved();
      await holdAcknowledgement;
      await route.fulfill({ response });
    } else await route.continue();
  };
  await page.route(versionRoute, holdSave);
  await thickness(page, 210);
  await savedAtServer;
  await thickness(page, 230);
  await expect(page.getByLabel("Thickness (mm)")).toHaveValue("230");
  expect(bases).toEqual([original.version]);
  release();
  await expect(saved(page)).toBeVisible();
  expect(bases).toEqual([original.version, original.version + 1]);
  expect(
    (await readVersion(page)).document.levels[0]?.walls[0]?.thicknessMm,
  ).toBe(230);
  await page.unroute(versionRoute, holdSave);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(saved(page)).toBeVisible();
  expect(
    (await readVersion(page)).document.levels[0]?.walls[0]?.thicknessMm,
  ).toBe(210);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(saved(page)).toBeVisible();
  const common = await readVersion(page);
  expect(common.document.levels[0]?.walls[0]?.thicknessMm).toBe(230);
  const collide = async (route: Route) => {
    const external = structuredClone(common.document);
    external.levels[0]!.walls[0]!.thicknessMm = 250;
    const accepted = await page.request.post(
      projectUrl(page) + "/floorplan/versions",
      {
        data: { baseVersion: common.version, document: external },
      },
    );
    expect(accepted.status()).toBe(201);
    await route.continue();
  };
  await page.route(versionRoute, collide);
  const conflict = page.waitForResponse(
    (response) =>
      response.url().endsWith("/floorplan/versions") &&
      response.status() === 409,
  );
  await thickness(page, 285);
  await conflict;
  await expect(page.getByText("Save conflict", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Thickness (mm)")).toHaveValue("285");
  expect(
    (await readVersion(page)).document.levels[0]?.walls[0]?.thicknessMm,
  ).toBe(250);
  const backup = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download unsaved draft" }).click();
  const download = await backup;
  expect(
    JSON.parse(await readFile((await download.path())!, "utf8")).levels[0]
      .walls[0].thicknessMm,
  ).toBe(285);
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Load server version" }).click();
  await planElement(page).selectOption({ label: "Wall 1" });
  await expect(page.getByLabel("Thickness (mm)")).toHaveValue("250");
  await expect(saved(page)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Undo", exact: true }),
  ).toBeDisabled();
});
