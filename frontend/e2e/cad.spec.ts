import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import {
  API_BASE_PATH,
  cadArtifactAccessSchema,
  cadArtifactIdentitySchema,
  floorplanVersionSchema,
  projectDetailsSchema,
} from "@scan-design/shared";

const files = {
  rectangle: [
    "sample_rectangle_centerline_mm.dxf",
    "4379b022a0dd9ce3a61e68d5d832f510b381a0c67ddbbd84e04192a3c47b4484",
  ],
  house: [
    "sample_house_mm.dxf",
    "593dcd633a85fab38684d77cb5be550410a42c213bbbd615637a433d2c5acf7b",
  ],
  office: [
    "704.dxf",
    "ef38a03094f1560c9a5243dcd686c4298779c9168bdf278f886635a2c43ee759",
  ],
} as const;
const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
const projects = `${API_BASE_PATH}/projects`;
const drawing = (page: Page) =>
  page.locator('.cad-source__drawing[data-ready="true"]');

async function browserMetrics(page: Page) {
  const session = await page.context().newCDPSession(page);
  try {
    const heap = await session.send("Runtime.getHeapUsage");
    const renderer = await page
      .locator('iframe[title="CAD drawing viewport"]')
      .first()
      .evaluate((frame) => {
        const canvas = (
          frame as HTMLIFrameElement
        ).contentDocument?.querySelector("canvas");
        const gl = canvas?.getContext("webgl2") ?? canvas?.getContext("webgl");
        const detail = gl?.getExtension("WEBGL_debug_renderer_info");
        return detail
          ? String(gl?.getParameter(detail.UNMASKED_RENDERER_WEBGL))
          : null;
      });
    return { javascriptHeapUsedBytes: heap.usedSize, renderer };
  } finally {
    await session.detach();
  }
}

async function createProject(page: Page, name: string) {
  const response = await page.request.post(projects, {
    data: { name, propertyType: "apartment" },
  });
  expect(response.status()).toBe(201);
  const { id } = projectDetailsSchema.parse(await response.json());
  await page.goto("/scan-design/projects/" + id);
  return `${projects}/${id}`;
}

async function project(page: Page, path: string) {
  const response = await page.request.get(path);
  return projectDetailsSchema.parse(await response.json());
}

async function floorplan(page: Page, path: string) {
  const response = await page.request.get(path + "/floorplan");
  expect(response.status()).toBe(200);
  return floorplanVersionSchema.parse(await response.json());
}

async function upload(page: Page, path: string, fixture: keyof typeof files) {
  const [name, sha256] = files[fixture];
  const buffer = await readFile(
    new URL("../../datasets/cad/" + name, import.meta.url),
  );
  expect(digest(buffer)).toBe(sha256);
  return uploadBytes(page, path, name, buffer);
}

async function uploadBytes(
  page: Page,
  path: string,
  name: string,
  buffer: Buffer,
) {
  const sha256 = digest(buffer);
  await page
    .getByLabel("Choose a floor plan file")
    .setInputFiles({ name, buffer, mimeType: "application/dxf" });
  const started = performance.now();
  await page.getByRole("button", { name: "Upload floor plan" }).click();
  await expect
    .poll(async () => (await project(page, path)).currentSource?.validation?.ok)
    .toBe(true);
  return { started, accepted: performance.now(), sha256, size: buffer.length };
}

async function captureDrawing(page: Page) {
  await expect(drawing(page)).toBeVisible();
  await page.getByRole("button", { name: "Fit drawing" }).click();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  return page.locator('iframe[title="CAD drawing viewport"]').screenshot();
}

test("@dwg-generated verified derivative reaches the signed product viewer", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  const controls = process.env.SD_CAD_QUAL_CONTROLS;
  if (!controls)
    throw new Error(
      "Set SD_CAD_QUAL_CONTROLS to the local directory of generated, verified DWG derivatives.",
    );
  const { join } = await import("node:path");
  const measurements = [];
  for (const fixture of ["rectangle", "house"] as const) {
    const original = files[fixture][0];
    const native = await createProject(page, "Native viewer reference");
    await upload(page, native, fixture);
    await expect(
      page.getByRole("heading", { name: "Review the 2D layout" }),
    ).toBeVisible();
    const reference = await captureDrawing(page);
    for (const revision of ["AC1021", "AC1032"]) {
      const stem = original.replace(/\.dxf$/, "") + "-" + revision;
      const provenance = cadArtifactIdentitySchema.parse(
        JSON.parse(await readFile(join(controls, stem + ".json"), "utf8")),
      );
      if (
        provenance.sourceKind !== "dwg" ||
        provenance.conversion.originalRevision !== revision
      )
        throw new Error(
          "Expected a verified derivative with the nominated original revision.",
        );
      const bytes = await readFile(join(controls, stem + ".dxf"));
      expect(digest(bytes)).toBe(provenance.sha256);
      expect(bytes.length).toBe(provenance.sizeBytes);
      const remote = await createProject(
        page,
        "Generated DWG qualification derivative",
      );
      const route = remote + "/sources/*/cad-artifact";
      const injectProvenance = async (
        intercepted: import("@playwright/test").Route,
      ) => {
        const response = await intercepted.fetch();
        if (!response.ok()) return intercepted.fulfill({ response });
        const access = cadArtifactAccessSchema.parse(await response.json());
        expect(access.artifact.sha256).toBe(provenance.sha256);
        return intercepted.fulfill({
          response,
          json: { ...access, artifact: provenance },
        });
      };
      await page.route(route, injectProvenance);
      try {
        const input = await uploadBytes(page, remote, stem + ".dxf", bytes);
        await expect(
          page.getByRole("heading", { name: "Review the 2D layout" }),
        ).toBeVisible();
        const canonical = await floorplan(page, remote);
        expect(canonical.cad?.registration.dxfSha256).toBe(provenance.sha256);
        await artifact(page, remote, input);
        const screenshot = await captureDrawing(page);
        const difference = await page.evaluate(
          async ([expected, actual]) => {
            const pixels = async (encoded: string) => {
              const image = new Image();
              image.src = "data:image/png;base64," + encoded;
              await image.decode();
              const canvas = document.createElement("canvas");
              canvas.width = image.width;
              canvas.height = image.height;
              const context = canvas.getContext("2d")!;
              context.drawImage(image, 0, 0);
              return context.getImageData(0, 0, image.width, image.height).data;
            };
            const left = await pixels(expected);
            const right = await pixels(actual);
            if (left.length !== right.length)
              return { difference: 1, inkOverlap: 0 };
            let changed = 0;
            let inkUnion = 0;
            let inkIntersection = 0;
            const ink = (pixels: Uint8ClampedArray, offset: number) =>
              [0, 1, 2].some(
                (channel) =>
                  Math.abs(pixels[offset + channel]! - pixels[channel]!) > 32,
              );
            for (let i = 0; i < left.length; i += 4) {
              if (
                [0, 1, 2].some(
                  (channel) =>
                    Math.abs(left[i + channel]! - right[i + channel]!) > 16,
                )
              )
                changed++;
              const inkLeft = ink(left, i);
              const inkRight = ink(right, i);
              if (inkLeft || inkRight) inkUnion++;
              if (inkLeft && inkRight) inkIntersection++;
            }
            return {
              difference: changed / (left.length / 4),
              inkOverlap: inkUnion ? inkIntersection / inkUnion : 0,
            };
          },
          [
            reference.toString("base64"),
            screenshot.toString("base64"),
          ] as const,
        );
        expect(difference.difference).toBeLessThan(0.025);
        expect(difference.inkOverlap).toBeGreaterThan(0.82);
        measurements.push({
          fixture,
          revision,
          fractionOfPixelsDifferent: difference.difference,
          inkOverlap: difference.inkOverlap,
        });
      } finally {
        await page.unroute(route, injectProvenance);
      }
    }
  }
  await info.attach("derived-viewer-equivalence", {
    contentType: "application/json",
    body: JSON.stringify(measurements),
  });
});

async function artifact(
  page: Page,
  path: string,
  input: { sha256: string; size: number },
) {
  const current = await project(page, path);
  const artifactPath = `${path}/sources/${current.currentSourceId}/cad-artifact`;
  const response = await page.request.get(artifactPath);
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  const access = cadArtifactAccessSchema.parse(await response.json());
  expect(access.sourceId).toBe(current.currentSourceId);
  expect(access.artifact).toMatchObject({
    sourceKind: "dxf",
    sha256: input.sha256,
    sizeBytes: input.size,
  });
  const object = await page.request.get(access.download.url, {
    headers: { Origin: new URL(page.url()).origin },
  });
  expect(object.status()).toBe(200);
  expect(digest(await object.body())).toBe(input.sha256);
  return { access, artifactPath };
}

test("@cad rectangle source, linking, validation and 3D handoff", async ({
  page,
}, info) => {
  const path = await createProject(page, "CAD acceptance rectangle");
  const input = await upload(page, path, "rectangle");
  await expect(
    page.getByRole("heading", { name: "Review the 2D layout" }),
  ).toBeVisible();
  const layoutReady = performance.now();
  const imported = await floorplan(page, path);
  expect(imported.cad?.registration.measurement).toEqual({
    unit: "mm",
    mmPerDrawingUnit: 1,
  });
  expect(imported.document.levels[0]?.walls).toHaveLength(4);
  expect(imported.document.levels[0]?.rooms).toHaveLength(1);
  await expect(drawing(page)).toBeVisible();
  const viewerReady = performance.now();
  const browser = await browserMetrics(page);
  const { access, artifactPath } = await artifact(page, path, input);
  expect(access.artifact.dxfRevision).toBe("AC1024");
  expect((await page.request.get("/src/cad-source/frame.html")).status()).toBe(
    200,
  );
  await expect(
    page.getByRole("checkbox", { name: "Link Model and plan views" }),
  ).toBeChecked();
  const frame = page.frameLocator('iframe[title="CAD drawing viewport"]');
  const canvas = frame.locator("canvas").first();
  await expect(canvas).toBeVisible();
  await page.locator("[data-plan-viewport]").press("+");

  const other = await page.request.post(projects, {
    data: { name: "CAD access control", propertyType: "office" },
  });
  const otherId = projectDetailsSchema.parse(await other.json()).id;
  const wrong = await page.request.get(
    `${projects}/${otherId}/sources/${access.sourceId}/cad-artifact`,
  );
  expect(wrong.status()).toBe(404);
  expect((await wrong.json()).error.code).toBe("SOURCE_NOT_FOUND");
  expect(
    cadArtifactAccessSchema.parse(
      await (await page.request.get(artifactPath)).json(),
    ).artifact,
  ).toEqual(access.artifact);
  const dwg = await page.request.post(
    `${projects}/${otherId}/sources/presign`,
    {
      data: {
        fileName: "unsupported.dwg",
        mimeType: "application/dxf",
        sizeBytes: 20,
      },
    },
  );
  expect(dwg.status()).toBe(415);
  expect((await dwg.json()).error.code).toBe("UNSUPPORTED_FORMAT");

  const doc = imported.document;
  doc.levels[0]!.ceilingHeightMm = 2700;
  doc.levels[0]!.rooms[0]!.type = "living";
  expect(
    (
      await page.request.post(path + "/floorplan/versions", {
        data: { baseVersion: imported.version, document: doc },
      })
    ).status(),
  ).toBe(201);
  await page.reload();
  await page.getByRole("button", { name: "Run layout validation" }).click();
  const sceneCheck = performance.now();
  await page.getByRole("button", { name: "Generate 3D model" }).click();
  await expect(page.getByLabel("3D model", { exact: true })).toBeVisible();
  const modelReady = performance.now();
  await page.getByRole("button", { name: "Run final validation" }).click();
  await page.getByRole("button", { name: "Continue to Design Studio" }).click();
  await expect(
    page.getByRole("heading", { name: "Design Studio" }),
  ).toBeVisible();
  await info.attach("rectangle-timings", {
    contentType: "application/json",
    body: JSON.stringify({
      uploadToAcceptanceMs: input.accepted - input.started,
      uploadToLayoutMs: layoutReady - input.started,
      uploadToViewerMs: viewerReady - input.started,
      reviewToModelCanvasMs: modelReady - sceneCheck,
      ...browser,
    }),
  });
});

test("@cad house preserves architecture and requires provisional dimension review", async ({
  page,
}, info) => {
  const path = await createProject(page, "CAD acceptance house");
  const input = await upload(page, path, "house");
  await expect(
    page.getByRole("heading", { name: "Review the 2D layout" }),
  ).toBeVisible();
  const layoutReady = performance.now();
  const imported = await floorplan(page, path);
  const doc = imported.document;
  const level = doc.levels[0]!;
  expect(level.walls).toHaveLength(15);
  expect(
    level.openings.filter((opening) => opening.kind === "door"),
  ).toHaveLength(5);
  expect(
    level.openings.filter((opening) => opening.kind === "window"),
  ).toHaveLength(7);
  expect(
    level.structural.filter((element) => element.kind === "column"),
  ).toHaveLength(2);
  expect(
    level.structural.filter((element) => element.kind === "beam"),
  ).toHaveLength(1);
  expect(new Set(level.rooms.map((room) => room.label)).size).toBe(5);
  expect(imported.cad?.dimensionsConfirmed).toBe(false);
  expect(
    (
      await page.request.post(path + "/floorplan/validate", {
        data: { baseVersion: imported.version, stage: "review" },
      })
    ).status(),
  ).toBe(409);
  await expect(drawing(page)).toBeVisible();
  const viewerReady = performance.now();
  const browser = await browserMetrics(page);
  await artifact(page, path, input);
  level.ceilingHeightMm = 2700;
  for (const room of level.rooms) room.type = "other";
  for (const element of level.structural) element.status = "confirmed";
  const response = await page.request.post(path + "/floorplan/versions", {
    data: { baseVersion: imported.version, document: doc },
  });
  expect(response.status()).toBe(201);
  const saved = floorplanVersionSchema.parse(await response.json());
  expect(saved.document.levels[0]!.rooms).toEqual(level.rooms);
  expect(saved.document.levels[0]!.structural).toEqual(level.structural);
  await page.reload();
  await page
    .getByRole("button", { name: "Confirm reviewed CAD dimensions" })
    .click();
  await page.getByRole("button", { name: "Run layout validation" }).click();
  await page.getByRole("button", { name: "Generate 3D model" }).click();
  await expect(page.getByLabel("3D model", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Top-down" })).toBeEnabled();
  await info.attach("house-timings", {
    contentType: "application/json",
    body: JSON.stringify({
      uploadToAcceptanceMs: input.accepted - input.started,
      uploadToLayoutMs: layoutReady - input.started,
      uploadToViewerMs: viewerReady - input.started,
      ...browser,
    }),
  });
});

test("@cad Office 704 source renders and requires region confirmation", async ({
  page,
}, info) => {
  test.setTimeout(130_000);
  const path = await createProject(page, "CAD acceptance Office");
  const input = await upload(page, path, "office");
  await expect(
    page.getByText("Choose the model-space region containing one floor."),
  ).toBeVisible({ timeout: 65_000 });
  const reviewReady = performance.now();
  const initial = await project(page, path);
  const result =
    initial.currentJob?.status === "done" && initial.currentJob.result;
  if (
    !result ||
    result.kind !== "cad-process" ||
    result.outcome.status !== "review_required"
  )
    throw new Error("Expected typed CAD review.");
  expect(result.outcome.inspection.suggestedUnits).toEqual([
    { unit: "in", evidence: ["dimension"] },
  ]);
  expect(initial.currentFloorplanVersionId).toBeUndefined();
  await expect(drawing(page)).toBeVisible();
  const viewerReady = performance.now();
  const browser = await browserMetrics(page);
  const { access } = await artifact(page, path, input);
  expect(access.artifact.dxfRevision).toBe("AC1014");
  await page.getByRole("button", { name: "Show suggested area" }).click();
  await page.getByRole("button", { name: "Use visible area" }).click();
  await expect(page.getByText(/Selected drawing bounds/)).toBeVisible();
  await page.getByRole("button", { name: "Use suggested area" }).click();
  const selectedAt = performance.now();
  await page.getByRole("button", { name: "Extract selected floor" }).click();
  await expect
    .poll(
      async () => {
        const next = (await project(page, path)).currentJob;
        return next?.id !== initial.currentJobId ? next?.status : undefined;
      },
      { timeout: 40_000 },
    )
    .toBe("done");
  const reviewed = await project(page, path);
  const next =
    reviewed.currentJob?.status === "done" && reviewed.currentJob.result;
  if (!next || next.kind !== "cad-process")
    throw new Error("Expected the selected region's processing result.");
  await info.attach("office-timings", {
    contentType: "application/json",
    body: JSON.stringify({
      uploadToAcceptanceMs: input.accepted - input.started,
      uploadToFirstReviewMs: reviewReady - input.started,
      uploadToViewerMs: viewerReady - input.started,
      selectedRegionProcessingMs: performance.now() - selectedAt,
      selectedRegionOutcome: next.outcome.status,
      ...browser,
    }),
  });
});
