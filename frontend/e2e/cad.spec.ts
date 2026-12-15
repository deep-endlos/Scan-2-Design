import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  API_BASE_PATH,
  cadArtifactAccessSchema,
  cadArtifactIdentitySchema,
  cadExtractionOverridesSchema,
  cadStoredEvidenceSchema,
  floorplanVersionSchema,
  jobSchema,
  projectDetailsSchema,
  type CadExtractionOverrides,
  type SceneModel,
  type SceneSurface,
} from "@scan-design/shared";
import { fitPlan, planToScreen } from "../src/editor2d/coordinates";
import { levelBounds } from "../src/editor2d/PlanDrawing";
import {
  buildCadSceneModel,
  cadSceneDependencies,
} from "@scan-design/shared/scene";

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

async function saveMutation(page: Page, action: () => Promise<unknown>) {
  const pending = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/cad-draft/versions"),
    { timeout: 15_000 },
  );
  await action();
  const response = await pending;
  const body = await response.json();
  expect(response.status(), JSON.stringify(body.error ?? {})).toBe(201);
  return floorplanVersionSchema.parse(body);
}

function paintedWallAt(
  scene: SceneModel,
  wallId: string,
  a: { x: number; y: number },
  b: { x: number; y: number },
  station: number,
  height: number,
) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const along = (p: SceneSurface["outer"][number]) =>
    ((p.x - a.x) * (b.x - a.x) + (p.z - a.y) * (b.y - a.y)) / length;
  return scene.meshes.some((mesh) => {
    if (
      mesh.geometry !== "surface" ||
      mesh.metadata.kind !== "wall" ||
      mesh.metadata.id !== wallId ||
      !["A", "B"].includes(mesh.metadata.side ?? "")
    )
      return false;
    const vertices = mesh.outer.concat(...(mesh.holes ?? []));
    for (let i = 0; i < mesh.triangles.length; i += 3) {
      const triangle = mesh.triangles
        .slice(i, i + 3)
        .map((index) => vertices[index]!);
      const signs = triangle.map((p, k) => {
        const q = triangle[(k + 1) % 3]!;
        return (
          (along(q) - along(p)) * (height - p.y) -
          (q.y - p.y) * (station - along(p))
        );
      });
      if (
        signs.every((sign) => sign > 1e-6) ||
        signs.every((sign) => sign < -1e-6)
      )
        return true;
    }
    return false;
  });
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

async function openRectangle() {
  const source = await readFile(
    new URL("../../datasets/cad/" + files.rectangle[0], import.meta.url),
  );
  expect(digest(source)).toBe(files.rectangle[1]);
  const groups = source.toString("ascii").trimEnd().split(/\r?\n/);
  const north = groups.findIndex(
    (value, index) =>
      index % 2 === 0 &&
      value.trim() === "0" &&
      groups[index + 1]?.trim() === "LINE" &&
      groups[index + 2]?.trim() === "5" &&
      groups[index + 3]?.trim() === "32",
  );
  const next = groups.findIndex(
    (value, index) => index > north && index % 2 === 0 && value.trim() === "0",
  );
  expect(north).toBeGreaterThan(0);
  expect(next).toBeGreaterThan(north);
  groups.splice(north, next - north);
  return Buffer.from(groups.join("\n") + "\n", "ascii");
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

async function openCadEditor(page: Page) {
  const edit = page.getByRole("button", { name: "Edit in 2D", exact: true });
  const layout = page.getByRole("heading", { name: "Review the 2D layout" });
  await expect(edit.or(layout)).toBeVisible();
  if (await edit.isVisible()) await edit.click();
}

test.describe("CAD V3 runtime", () => {
  test.skip(
    !process.env.SD_CAD_V3_ACCEPTANCE,
    "Needs the isolated V3 API and worker.",
  );

  test("@cad-v3 direct model projects defaults without writing an unconfirmed version", async ({
    page,
  }) => {
    const path = await createProject(page, "Direct preview");
    await upload(page, path, "house");
    const canvas = page.getByLabel("3D model", { exact: true });
    await expect(canvas).toBeVisible();
    await expect(page.locator(".editor-panel")).toHaveCount(0);
    const original = await floorplan(page, path);
    expect(original.cadV3!.importChecks).toEqual([]);
    expect(original.cadV3!.draft.level.ceilingHeightMm).toBeNull();
    const height = page.getByLabel("Ceiling height", { exact: true });
    await expect(height).toHaveValue("2700");
    await height.fill("2000");
    await expect(canvas).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Save dimensions" }),
    ).toHaveCount(0);
    await height.fill("2900");
    await page.getByRole("button", { name: "View CAD drawing" }).click();
    await expect(
      page.getByRole("button", { name: "Fit drawing" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Hide CAD drawing" }).click();
    await expect(
      page.locator('iframe[title="CAD drawing viewport"]'),
    ).toHaveCount(0);
    await expect(height).toHaveValue("2900");
    await expect(canvas).toBeVisible();
    const saved = await saveMutation(page, () =>
      page.getByRole("button", { name: "Save dimensions" }).click(),
    );
    expect(saved.version).toBe(original.version + 1);
    expect(
      saved.cadV3!.draft.level.openings.every(
        (o) => o.vertical.status === "assumed",
      ),
    ).toBe(true);
    expect(saved.cadV3!.traceRef).toEqual(original.cadV3!.traceRef);
    await page.reload();
    await expect(canvas).toBeVisible();
    await expect(height).toHaveValue("2900");
    await expect(
      page.getByRole("button", { name: "Confirm all structural alerts" }),
    ).toBeVisible();
  });

  test("@cad-v3 house accepts dimensions, checks beam clearance and reaches Design Studio", async ({
    page,
  }, info) => {
    test.setTimeout(150_000);
    const path = await createProject(page, "V3 house");
    const input = await upload(page, path, "house");
    await openCadEditor(page);
    await expect(
      page.getByRole("heading", { name: "Review the 2D layout" }),
    ).toBeVisible();
    await expect(drawing(page)).toBeVisible();
    await expect(
      page.getByRole("checkbox", { name: "Link Model and plan views" }),
    ).toBeChecked();
    await expect(
      page.getByRole("heading", { name: "CAD V3 extraction review" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Generate 3D model" }),
    ).toHaveCount(0);
    const version = await floorplan(page, path);
    expect(version.cad).toBeUndefined();
    const { level } = version.cadV3!.draft;
    expect(version.cadV3!.traceRef.sourceSha256).toBe(input.sha256);
    expect(level.walls).toHaveLength(15);
    expect(level.rooms).toHaveLength(5);
    expect(level.openings.filter(({ kind }) => kind === "door")).toHaveLength(
      5,
    );
    expect(level.openings.filter(({ kind }) => kind === "window")).toHaveLength(
      7,
    );
    expect(level.structural.filter(({ kind }) => kind === "beam")).toHaveLength(
      1,
    );
    expect(level.ceilingHeightMm).toBeNull();
    expect(
      [...level.openings, ...level.structural].every(
        ({ vertical }) => vertical.status === "unknown",
      ),
    ).toBe(true);
    const ref = version.cadV3!.traceRef;
    const tracePath = `${path}/sources/${ref.sourceId}/cad-draft/versions/${ref.floorplanVersionId}/trace`;
    const trace = cadStoredEvidenceSchema.parse(
      await (await page.request.get(tracePath)).json(),
    );
    const door = trace.trace.elements.find(
      ({ kind, sourceRefs }) =>
        kind === "opening" &&
        ["5D", "5E"].every((handle) =>
          sourceRefs.some((source) => source.handle === handle),
        ),
    );
    expect(door).toBeDefined();
    const beam = level.structural.find(({ kind }) => kind === "beam")!;
    const picker = page.getByLabel("Plan element");
    for (const [kind, id] of [
      ["opening", door!.id],
      ["structural", beam.id],
    ]) {
      await picker.selectOption(JSON.stringify([kind, id]));
      await expect(picker).toHaveValue(JSON.stringify([kind, id]));
      await expect(
        page.getByText(/Source elevations are unknown/),
      ).toBeVisible();
    }
    await expect(picker.locator("option", { hasText: /^Door 5$/ })).toHaveCount(
      1,
    );
    await expect(
      picker.locator("option", { hasText: /^Window 8$/ }),
    ).toHaveCount(0);
    await page
      .getByRole("checkbox", { name: "Link Model and plan views" })
      .uncheck();
    const viewport = page.locator("[data-plan-viewport]");
    await page.getByRole("button", { name: "Fit to view" }).click();
    await viewport.scrollIntoViewIfNeeded();
    const box = (await viewport.boundingBox())!;
    const camera = fitPlan(
      { width: Math.floor(box.width), height: box.height },
      levelBounds(version.document.levels[0]!, undefined, level),
    );
    // The committed reference locates the middle-west door and continuous beam.
    for (const [point, selection] of [
      [{ x: 1450, y: 4000 }, ["opening", door!.id]],
      [{ x: 2500, y: 4000 }, ["structural", beam.id]],
    ] as const) {
      const screen = planToScreen(point, camera);
      await page.mouse.click(box.x + screen.x, box.y + screen.y);
      await expect(picker).toHaveValue(JSON.stringify(selection));
    }
    await writeFile(
      info.outputPath("house-source.png"),
      await captureDrawing(page),
    );
    await viewport.screenshot({ path: info.outputPath("house-editor.png") });
    await artifact(page, path, input);
    const navigation = await page.evaluate(() =>
      performance
        .getEntriesByType("measure")
        .filter(({ name }) => name === "cad-v3-publication-to-layout")
        .map(({ duration }) => duration),
    );
    await writeFile(
      info.outputPath("house-observations.json"),
      JSON.stringify({
        ref,
        door: door!.id,
        beam: beam.id,
        uploadToVerifiedDrawingMs: performance.now() - input.started,
        navigation,
      }),
    );
    await picker.selectOption(JSON.stringify(["room", level.rooms[0]!.id]));
    await page.getByLabel("Room type").selectOption("other");
    await expect
      .poll(async () => (await floorplan(page, path)).version)
      .toBeGreaterThan(version.version);
    await page.reload();
    await openCadEditor(page);
    await expect(
      page.getByRole("heading", { name: "Review the 2D layout" }),
    ).toBeVisible();
    const edited = (await floorplan(page, path)).cadV3!;
    expect(edited.traceRef).toEqual(ref);
    expect(edited.draft.level.openings).toEqual(level.openings);
    expect(edited.draft.level.structural).toEqual(level.structural);
    expect(
      edited.draft.level.rooms.find(({ id }) => id === level.rooms[0]!.id)
        ?.type,
    ).toBe("other");
    expect(await (await page.request.get(tracePath)).json()).toEqual(trace);

    await saveMutation(page, () =>
      page.getByRole("button", { name: "Confirm height" }).click(),
    );
    const allOpenings = await saveMutation(page, () =>
      page
        .getByRole("button", { name: "Accept all suggested dimensions" })
        .click(),
    );
    const batch = new Set<string>();
    for (const { vertical } of [
      ...allOpenings.cadV3!.draft.level.openings,
      ...allOpenings.cadV3!.draft.level.structural,
    ]) {
      expect(vertical).toMatchObject({
        status: "assumed",
        policyId: "residential_defaults_v1",
      });
      if (vertical.status === "assumed") batch.add(vertical.confirmationId);
    }
    expect(batch.size).toBe(1);
    for (const opening of allOpenings.cadV3!.draft.level.openings) {
      expect(opening.vertical).toMatchObject({
        bottomMm: opening.kind === "window" ? 900 : 0,
        topMm: 2100,
      });
    }
    expect(
      allOpenings.cadV3!.draft.level.structural.filter(
        ({ kind }) => kind === "column",
      ),
    ).toHaveLength(2);
    for (const { id } of level.structural.filter(
      ({ kind }) => kind === "column",
    )) {
      await picker.selectOption(JSON.stringify(["structural", id]));
      await expect(page.getByLabel("Bottom (mm)")).toHaveValue("0");
      await expect(page.getByLabel("Top (mm)")).toHaveValue("2700");
      await saveMutation(page, () =>
        page.getByRole("button", { name: "Confirm structure" }).click(),
      );
    }
    await picker.selectOption(JSON.stringify(["structural", beam.id]));
    await expect(page.getByLabel("Bottom (mm)")).toHaveValue("2400");
    await expect(page.getByLabel("Top (mm)")).toHaveValue("2700");
    await page.getByLabel("Bottom (mm)").fill("2000");
    await saveMutation(page, () =>
      page.getByRole("button", { name: "Confirm structure" }).click(),
    );
    await page.getByRole("button", { name: "Run layout validation" }).click();
    await expect(
      page.getByText(/beam crosses this opening/).first(),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Generate 3D model" }),
    ).toHaveCount(0);
    await page.getByLabel("Bottom (mm)").fill("2400");
    await saveMutation(page, () =>
      page.getByRole("button", { name: "Apply dimensions" }).click(),
    );
    for (const { id, type } of (await floorplan(page, path)).cadV3!.draft.level
      .rooms) {
      if (type !== null) continue;
      await picker.selectOption(JSON.stringify(["room", id]));
      await saveMutation(page, () =>
        page.getByLabel("Room type").selectOption("living"),
      );
    }
    await page.reload();
    await openCadEditor(page);
    const ready = (await floorplan(page, path)).cadV3!;
    expect(ready.traceRef).toEqual(ref);
    expect(ready.draft.level.openings.map(({ id }) => id)).toEqual(
      level.openings.map(({ id }) => id),
    );
    const scene = buildCadSceneModel(ready.draft);
    for (const opening of ready.draft.level.openings) {
      expect(
        scene.meshes.some(
          ({ metadata }) =>
            metadata.id === opening.id && metadata.kind === "opening",
        ),
      ).toBe(true);
      const wall = level.walls.find(({ id }) => id === opening.wallId)!;
      const a = level.nodes.find(({ id }) => id === wall.startNodeId)!;
      const b = level.nodes.find(({ id }) => id === wall.endNodeId)!;
      const station = opening.offsetMm + 0.41 * opening.widthMm;
      expect(
        paintedWallAt(
          scene,
          wall.id,
          a,
          b,
          station,
          opening.kind === "window" ? 1450 : 950,
        ),
      ).toBe(false);
      expect(paintedWallAt(scene, wall.id, a, b, station, 2260)).toBe(true);
    }
    for (const structure of level.structural) {
      const points = scene.meshes.flatMap((mesh) =>
        mesh.metadata.id === structure.id && mesh.geometry === "surface"
          ? mesh.outer
          : [],
      );
      expect(Math.min(...points.map(({ y }) => y))).toBe(
        structure.kind === "beam" ? 2400 : 0,
      );
      expect(Math.max(...points.map(({ y }) => y))).toBe(2700);
    }
    await page.getByRole("button", { name: "Run layout validation" }).click();
    await page.getByRole("button", { name: "Generate 3D model" }).click();
    const canvas = page.getByLabel("3D model", { exact: true });
    await expect(canvas).toBeVisible();
    await expect
      .poll(() =>
        canvas.evaluate((element) => {
          const surface = element as HTMLCanvasElement;
          return !!(
            surface.getContext("webgl2") ?? surface.getContext("webgl")
          );
        }),
      )
      .toBe(true);
    await canvas.screenshot({ path: info.outputPath("house-babylon.png") });
    await page.getByRole("button", { name: "Run final validation" }).click();
    await page
      .getByRole("button", { name: "Continue to Design Studio" })
      .click();
    await expect(
      page.getByRole("heading", { name: "Design Studio" }),
    ).toBeVisible();
    await page.reload();
    await expect(canvas).toBeVisible();
    expect(await (await page.request.get(tracePath)).json()).toEqual(trace);
  });

  test("@cad-v3 house reaches Design Studio by confirming suggestions", async ({
    page,
  }, info) => {
    test.setTimeout(150_000);
    const path = await createProject(page, "V3 house minimal path");
    const input = await upload(page, path, "house");
    await openCadEditor(page);
    await expect(
      page.getByRole("heading", { name: "Review the 2D layout" }),
    ).toBeVisible();
    const initial = await floorplan(page, path);
    const ref = initial.cadV3!.traceRef;
    expect(ref.sourceSha256).toBe(input.sha256);
    // Decisions the owner's flow asks for: one height, accept suggestions,
    // confirm the structural alerts. Each is one click and one saved version.
    const decisions: string[] = [];
    const decide = async (name: string, action: () => Promise<unknown>) => {
      decisions.push(name);
      return saveMutation(page, action);
    };
    await decide("Confirm ceiling height", () =>
      page.getByRole("button", { name: "Confirm height" }).click(),
    );
    const accepted = await decide("Accept all suggested dimensions", () =>
      page
        .getByRole("button", { name: "Accept all suggested dimensions" })
        .click(),
    );
    const features = [
      ...accepted.cadV3!.draft.level.openings,
      ...accepted.cadV3!.draft.level.structural,
    ];
    expect(features).toHaveLength(15);
    expect(
      features.every(
        ({ vertical }) =>
          vertical.status === "assumed" &&
          vertical.policyId === "residential_defaults_v1",
      ),
    ).toBe(true);
    expect(
      new Set(
        features.map(({ vertical }) =>
          vertical.status === "assumed" ? vertical.confirmationId : "",
        ),
      ).size,
    ).toBe(1);
    const confirmed = await decide("Confirm all structural alerts", () =>
      page
        .getByRole("region", { name: "Structural alerts" })
        .getByRole("button", { name: "Confirm all structural alerts" })
        .click(),
    );
    expect(
      confirmed.cadV3!.draft.level.structural.map(({ status }) => status),
    ).toEqual(["confirmed", "confirmed", "confirmed"]);
    const picker = page.getByLabel("Plan element");
    let roomTyping = 0;
    for (const { id, type } of confirmed.cadV3!.draft.level.rooms) {
      // Only untyped rooms need a decision; a suggested type already counts.
      if (type) continue;
      await picker.selectOption(JSON.stringify(["room", id]));
      await saveMutation(page, () =>
        page.getByLabel("Room type").selectOption("living"),
      );
      roomTyping += 2;
    }
    const flow = [
      "Run layout validation",
      "Generate 3D model",
      "Run final validation",
      "Continue to Design Studio",
    ];
    for (const name of flow) await page.getByRole("button", { name }).click();
    await expect(
      page.getByRole("heading", { name: "Design Studio" }),
    ).toBeVisible();
    await expect(page.getByLabel("3D model", { exact: true })).toBeVisible();
    await expect
      .poll(async () => (await project(page, path)).status)
      .toBe("ready_for_design");
    const final = (await floorplan(page, path)).cadV3!;
    expect(final.traceRef).toEqual(ref);
    await writeFile(
      info.outputPath("house-actions.json"),
      JSON.stringify({
        decisions,
        decisionCount: decisions.length,
        previousDecisionBaseline: 5,
        rooms: confirmed.cadV3!.draft.level.rooms.length,
        roomsAlreadyTyped: confirmed.cadV3!.draft.level.rooms.filter(
          ({ type }) => type !== null,
        ).length,
        roomTypingInputs: roomTyping,
        flowClicks: flow.length,
        totalAfterUpload: decisions.length + roomTyping + flow.length,
        versions: final ? (await floorplan(page, path)).version : undefined,
      }),
    );
  });

  test("@cad-v3 ceiling change asks once to reconfirm ceiling-dependent defaults", async ({
    page,
  }, info) => {
    test.setTimeout(120_000);
    const path = await createProject(page, "V3 house ceiling change");
    await upload(page, path, "house");
    await openCadEditor(page);
    await expect(
      page.getByRole("heading", { name: "Review the 2D layout" }),
    ).toBeVisible();
    const setCeiling = (value: string) =>
      saveMutation(page, async () => {
        await page.getByLabel("Height (mm)", { exact: true }).fill(value);
        await page
          .getByRole("button", { name: /^(Confirm|Apply) height$/ })
          .click();
      });
    await setCeiling("2700");
    const accepted = (
      await saveMutation(page, () =>
        page
          .getByRole("button", { name: "Accept all suggested dimensions" })
          .click(),
      )
    ).cadV3!.draft.level;
    const first = new Map(
      [...accepted.openings, ...accepted.structural].map(({ id, vertical }) => [
        id,
        vertical,
      ]),
    );
    // Raising the ceiling keeps every stored value and blocks 3D until the
    // ceiling-dependent defaults are reconfirmed.
    const raised = (await setCeiling("2800")).cadV3!.draft;
    for (const feature of [
      ...raised.level.openings,
      ...raised.level.structural,
    ])
      expect(feature.vertical).toEqual(first.get(feature.id));
    const blocked = cadSceneDependencies(raised);
    expect(blocked.openingElevationIds).toEqual([]);
    expect(blocked.structuralElevationIds.sort()).toEqual(
      raised.level.structural.map(({ id }) => id).sort(),
    );
    const suggestions = page.getByRole("region", {
      name: "Suggested dimensions",
    });
    await expect(suggestions).toContainText("The ceiling height changed.");
    const reconfirmed = (
      await saveMutation(page, () =>
        suggestions
          .getByRole("button", { name: "Reconfirm suggested dimensions" })
          .click(),
      )
    ).cadV3!.draft;
    expect(Object.values(cadSceneDependencies(reconfirmed)).flat()).toEqual([]);
    const batches = new Set<string>();
    for (const structure of reconfirmed.level.structural) {
      expect(structure.vertical).toMatchObject({
        status: "assumed",
        bottomMm: structure.kind === "beam" ? 2500 : 0,
        topMm: 2800,
      });
      if (structure.vertical.status === "assumed")
        batches.add(structure.vertical.confirmationId);
    }
    expect(batches.size).toBe(1);
    const firstBatch = accepted.structural[0]!.vertical;
    expect(firstBatch.status).toBe("assumed");
    if (firstBatch.status === "assumed")
      expect(batches.has(firstBatch.confirmationId)).toBe(false);
    // Door and window defaults still fit, so they are untouched.
    for (const opening of reconfirmed.level.openings)
      expect(opening.vertical).toEqual(first.get(opening.id));
    // The editor refuses a ceiling below an opening top, so door and window
    // defaults cannot be invalidated from the UI.
    await page.getByLabel("Height (mm)", { exact: true }).fill("2000");
    await page
      .getByRole("button", { name: /^(Confirm|Apply) height$/ })
      .click();
    await expect(
      page.getByText("The ceiling would be below the top of an opening."),
    ).toBeVisible();
    expect((await floorplan(page, path)).cadV3!.draft).toEqual(reconfirmed);
    // Lowering to 2400 mm re-proposes only the ceiling-dependent defaults.
    const lowered = (await setCeiling("2400")).cadV3!.draft;
    const pending = cadSceneDependencies(lowered);
    expect(pending.openingElevationIds).toEqual([]);
    expect(pending.structuralElevationIds.sort()).toEqual(
      lowered.level.structural.map(({ id }) => id).sort(),
    );
    for (const opening of lowered.level.openings)
      expect(opening.vertical).toEqual(first.get(opening.id));
    await writeFile(
      info.outputPath("ceiling-change.json"),
      JSON.stringify({
        raisedDependencies: blocked,
        reconfirmActions: 1,
        loweredDependencies: pending,
      }),
    );
  });

  test("@cad-v3 rectangle reaches Babylon and Design Studio after explicit confirmation", async ({
    page,
  }, info) => {
    const path = await createProject(page, "V3 rectangle");
    await upload(page, path, "rectangle");
    await openCadEditor(page);
    await expect(
      page.getByRole("heading", { name: "Review the 2D layout" }),
    ).toBeVisible();
    await expect(drawing(page)).toBeVisible();
    const initial = await floorplan(page, path);
    const level = initial.cadV3!.draft.level;
    expect(level.ceilingHeightMm).toBeNull();
    await expect(
      page.getByRole("button", { name: "Generate 3D model" }),
    ).toHaveCount(0);
    // Confirm the existing suggested ceiling in the synthetic control test.
    await page.getByRole("button", { name: "Confirm height" }).click();
    await page
      .getByLabel("Plan element")
      .selectOption(JSON.stringify(["room", level.rooms[0]!.id]));
    await page.getByLabel("Room type").selectOption("living");
    await expect
      .poll(async () => {
        const draft = (await floorplan(page, path)).cadV3!.draft.level;
        return [draft.ceilingHeightMm, draft.rooms[0]?.type];
      })
      .toEqual([2700, "living"]);
    await page.reload();
    await openCadEditor(page);
    await page.getByRole("button", { name: "Run layout validation" }).click();
    await page.getByRole("button", { name: "Generate 3D model" }).click();
    const canvas = page.getByLabel("3D model", { exact: true });
    await expect(canvas).toBeVisible();
    await page.getByRole("button", { name: "Top-down" }).click();
    await expect
      .poll(() =>
        canvas.evaluate((element) => {
          const surface = element as HTMLCanvasElement;
          return !!(
            surface.getContext("webgl2") ?? surface.getContext("webgl")
          );
        }),
      )
      .toBe(true);
    await canvas.screenshot({ path: info.outputPath("rectangle-babylon.png") });
    await page.getByRole("button", { name: "Run final validation" }).click();
    await page
      .getByRole("button", { name: "Continue to Design Studio" })
      .click();
    await expect(
      page.getByRole("heading", { name: "Design Studio" }),
    ).toBeVisible();
    await expect(canvas).toBeVisible();
    await expect
      .poll(async () => (await project(page, path)).status)
      .toBe("ready_for_design");
  });

  test("@cad-v3 trace an unrecognised source and repair a bounded gap", async ({
    page,
  }) => {
    const path = await createProject(page, "Manual CAD trace");
    const contents = await readFile(
      new URL("../../datasets/cad/" + files.rectangle[0], import.meta.url),
      "utf8",
    );
    const unitless = contents.replace(
      /(\$INSUNITS\r?\n\s*70\r?\n)4\b/u,
      (_, key: string) => key + "0",
    );
    await uploadBytes(page, path, "trace.dxf", Buffer.from(unitless));
    await page.getByText("Trace manually from the CAD drawing").click();
    const { currentSourceId, currentJobId } = await project(page, path);
    const tracePath = path + "/sources/" + currentSourceId + "/trace";
    const start = (jobId: string, unit: string) =>
      page.request.post(tracePath, { data: { jobId, unit } });
    expect((await start(currentJobId!, "metres")).status()).toBe(400);
    expect((await start("stale-job", "mm")).status()).toBe(409);
    await page
      .getByRole("combobox", { name: "Drawing unit" })
      .selectOption("mm");
    await page.getByRole("button", { name: "Start tracing" }).click();
    const trace = page.getByRole("button", { name: "Trace over CAD" });
    await trace.click();
    expect((await start(currentJobId!, "mm")).status()).toBe(409);
    const overlay = page.getByLabel("CAD repair overlay");
    const size = await overlay.boundingBox();
    const y = 180;
    const click = (x: number) => overlay.click({ position: { x, y } });
    await click(60);
    await click(145);
    await click(180);
    await click(285);
    await expect
      .poll(
        async () =>
          (await floorplan(page, path)).document.levels[0]!.walls.length,
      )
      .toBe(2);
    await page.getByRole("button", { name: "Repair area" }).click();
    const bounds = await overlay.boundingBox();
    expect(bounds!.width).toBe(size!.width);
    await page.mouse.move(bounds!.x + 120, bounds!.y + 140);
    await page.mouse.down();
    await page.mouse.move(bounds!.x + 210, bounds!.y + 220);
    await page.mouse.up();
    await page.getByRole("button", { name: /Close gap 1/ }).click();
    await expect
      .poll(
        async () =>
          (await floorplan(page, path)).document.levels[0]!.walls.length,
      )
      .toBe(3);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect
      .poll(
        async () =>
          (await floorplan(page, path)).document.levels[0]!.walls.length,
      )
      .toBe(2);
    await page.reload();
    await expect(trace).toBeVisible();
    const version = await floorplan(page, path);
    expect(
      version.document.levels[0]!.walls.every((w) => w.source.kind === "trace"),
    ).toBe(true);
  });

  test("@cad-v3 unknown scale prompts once and explicit V2 fallback reports its origin", async ({
    page,
  }) => {
    const path = await createProject(page, "V3 scale review");
    const contents = await readFile(
      new URL("../../datasets/cad/" + files.rectangle[0], import.meta.url),
      "utf8",
    );
    const unitless = contents.replace(
      /(\$INSUNITS\r?\n\s*70\r?\n)4\b/u,
      (_, key: string) => key + "0",
    );
    expect(unitless).not.toBe(contents);
    await uploadBytes(
      page,
      path,
      "unitless-rectangle.dxf",
      Buffer.from(unitless),
    );
    await expect(
      page.getByRole("heading", {
        name: "Which unit was this drawing made in?",
      }),
    ).toBeVisible();
    await expect(page.getByText(/AMBIGUOUS_UNITS/)).toHaveCount(0);
    expect((await page.request.get(path + "/floorplan")).status()).toBe(404);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "Choose the unit the drawing was made in.",
    );
    await page.getByLabel(/what unit this drawing uses/).selectOption("mm");
    await page.getByText("More options").click();
    await page
      .getByRole("button", { name: "Try the previous importer" })
      .click();
    await expect(
      page.getByRole("heading", { name: "Review the 2D layout" }),
    ).toBeVisible();
    await expect(
      page.getByText("CAD V2 layout", { exact: true }),
    ).toBeVisible();
    const version = await floorplan(page, path);
    expect(version.cadV3).toBeUndefined();
    expect(version.cad?.registration.measurement.unit).toBe("mm");
  });

  test("@cad-v3 open wall graph with zero rooms offers repair and blocks preview", async ({
    page,
  }) => {
    const path = await createProject(page, "V3 open rectangle");
    const drawing = (await openRectangle())
      .toString("ascii")
      .replaceAll("\nWALLS\n", "\nWALLS-CENTERLINE\n");
    await uploadBytes(page, path, "open-rectangle.dxf", Buffer.from(drawing));
    await expect(page.getByText("CAD import needs review")).toBeVisible();
    await expect(page.getByText(/No closed room was found/)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Preview in 3D" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Trace from scratch" }),
    ).toBeVisible();
    await expect(page.getByLabel("3D model", { exact: true })).toHaveCount(0);
    await openCadEditor(page);
    await expect(
      page.getByRole("heading", { name: "Review the 2D layout" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "CAD V3 extraction review" }),
    ).toHaveCount(0);
    const draft = (await floorplan(page, path)).cadV3!.draft;
    expect(draft.level.walls).toHaveLength(3);
    expect(draft.level.rooms).toHaveLength(0);
  });

  test("@cad-v3 overlay supports an undoable blank trace without losing source registration", async ({
    page,
  }) => {
    const path = await createProject(page, "CAD overlay");
    await upload(page, path, "rectangle");
    const canvas = page.locator("[data-plan-viewport][data-overlay=true]");
    await expect(canvas).toBeVisible();
    const original = await floorplan(page, path);
    expect(original.cadV3!.importChecks).toContain("faces");
    const toggle = page.getByRole("button", { name: "Overlay CAD" });
    await toggle.click();
    await expect(
      page.locator(".sd2d-editor [data-plan-viewport]"),
    ).toBeVisible();
    await toggle.click();
    await expect(canvas).toBeVisible();
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Trace from scratch" }).click();
    await expect(
      page.getByRole("button", { name: "Cancel blank trace" }),
    ).toBeVisible();
    await canvas.click({ position: { x: 110, y: 170 } });
    expect((await floorplan(page, path)).version).toBe(original.version);
    const traced = await saveMutation(page, () =>
      canvas.click({ position: { x: 320, y: 170 } }),
    );
    expect(traced.cadV3!.draft.level.walls).toHaveLength(1);
    expect(traced.cadV3!.draft.level.walls[0]!.source.kind).toBe("trace");
    expect(traced.cadV3!.traceRef).toEqual(original.cadV3!.traceRef);
    const restored = await saveMutation(page, () =>
      page.getByRole("button", { name: "Undo", exact: true }).click(),
    );
    expect(restored.cadV3!.draft.level.walls).toEqual(
      original.cadV3!.draft.level.walls,
    );
    await page.reload();
    await expect(canvas).toBeVisible();
  });

  test("@cad-v3 replacing a source fences a running worker attempt", async ({
    page,
  }, info) => {
    const path = await createProject(page, "V3 replace running source");
    await upload(page, path, "office");
    const { currentJobId } = await project(page, path);
    expect(currentJobId).toBeDefined();
    const oldJob = async () =>
      jobSchema.parse(
        await (await page.request.get(`${path}/jobs/${currentJobId}`)).json(),
      );
    await expect
      .poll(async () => (await oldJob()).status, { intervals: [25, 50, 100] })
      .toBe("running");
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Upload again" }).click();
    await expect(
      page.getByRole("heading", { name: "Upload a floor plan" }),
    ).toBeVisible();
    await expect.poll(async () => (await oldJob()).status).toBe("failed");
    const stale = await oldJob();
    expect(stale).toMatchObject({
      status: "failed",
      error: { code: "STALE_JOB" },
      retryable: false,
    });
    expect((await page.request.get(path + "/floorplan")).status()).toBe(404);
    const input = await upload(page, path, "rectangle");
    await openCadEditor(page);
    await expect(
      page.getByRole("heading", { name: "Review the 2D layout" }),
    ).toBeVisible();
    const fresh = (await floorplan(page, path)).cadV3!.traceRef;
    expect(fresh.sourceId).not.toBe(stale.sourceId);
    expect(fresh.sourceSha256).toBe(input.sha256);
    await writeFile(
      info.outputPath("stale-attempt.json"),
      JSON.stringify({ stale, fresh }),
    );
  });
});

type MatrixTrial = {
  fixture: string;
  file: string;
  sha256: string;
  expected: "extracted" | "review_required";
  overrides?: CadExtractionOverrides;
  /** Pick the suggested floor plan in the region step, then continue. */
  via?: "region";
  /** Expected plain-language heading of a terminal review. */
  heading?: string;
  strategy?: "step1" | "geometry" | "confirmed";
  /** Decline an assisted draft and verify access to its immutable trace. */
  rejectDraft?: boolean;
  /** Try the normal validation and handoff controls after exercising saves. */
  attemptHandoff?: boolean;
};

const matrixFile = process.env.SD_CAD_V3_MATRIX;
const matrix: MatrixTrial[] = matrixFile
  ? JSON.parse(readFileSync(matrixFile, "utf8"))
  : [];
for (const trial of matrix) {
  test(`@cad-v3-matrix ${trial.fixture}`, async ({ page }, info) => {
    const overrides =
      trial.overrides && cadExtractionOverridesSchema.parse(trial.overrides);
    const path = await createProject(page, `CAD V3 matrix ${trial.fixture}`);
    const bytes = await readFile(trial.file);
    expect(digest(bytes)).toBe(trial.sha256);
    const input = await uploadBytes(page, path, basename(trial.file), bytes);
    async function terminal(jobId?: string) {
      const status = async () => {
        const state = await project(page, path);
        if (!jobId) return state.currentJob;
        return jobSchema.parse(
          await (await page.request.get(`${path}/jobs/${jobId}`)).json(),
        );
      };
      await expect
        .poll(async () => (await status())?.status, { timeout: 45_000 })
        .toMatch(/^(done|failed)$/);
      const job = await status();
      if (job?.status !== "done" || job.result.kind !== "cad-process")
        throw new Error(
          `Expected a CAD completion, got ${JSON.stringify(job)}`,
        );
      return { job, outcome: job.result.outcome };
    }
    let { job, outcome } = await terminal();
    let actionsToEditor = 0;
    if (trial.via === "region") {
      expect(outcome.status).toBe("review_required");
      await expect(
        page.getByRole("heading", { name: "Choose the floor plan" }),
      ).toBeVisible();
      await expect(page.getByText(/AMBIGUOUS_REGION/)).toHaveCount(0);
      const first = page.getByRole("button", {
        name: "Floor plan 1 (suggested)",
      });
      const extract = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname.endsWith("/cad-extract"),
      );
      await first.click();
      await page.getByRole("button", { name: "Continue" }).click();
      actionsToEditor = 2;
      const accepted = await extract;
      expect(accepted.status()).toBe(202);
      ({ job, outcome } = await terminal((await accepted.json()).jobId));
    }
    if (overrides) {
      expect(outcome.status).toBe("review_required");
      const response = await page.request.post(
        `${path}/sources/${job.sourceId}/cad-extract`,
        {
          data: { engine: "v3", ...overrides },
        },
      );
      expect(response.status()).toBe(202);
      ({ job, outcome } = await terminal((await response.json()).jobId));
    }
    expect(outcome.status).toBe(trial.expected);
    const detail = {
      fixture: trial.fixture,
      overrides,
      projectId: job.projectId,
      jobId: job.id,
      sourceId: job.sourceId,
      queueMs: Date.parse(job.startedAt!) - Date.parse(job.createdAt),
      workerMs: Date.parse(job.finishedAt) - Date.parse(job.startedAt!),
      outcome: outcome.status,
      actionsToEditor:
        outcome.status === "extracted" ? actionsToEditor + 1 : actionsToEditor,
    };
    let record: object;
    if (outcome.status === "extracted") {
      await openCadEditor(page);
      const editor = page.getByRole("heading", {
        name: "Review the 2D layout",
      });
      await expect(editor).toBeVisible();
      const uploadToLayoutMs = Math.round(performance.now() - input.started);
      await expect(
        page.getByRole("button", { name: "Add wall" }),
      ).toBeEnabled();
      await expect(
        page.getByRole("button", { name: "Generate 3D model" }),
      ).toHaveCount(0);
      const { cadV3 } = await floorplan(page, path);
      expect(cadV3?.traceRef.sourceSha256).toBe(trial.sha256);
      expect(cadV3?.traceRef.jobId).toBe(job.id);
      const { level } = cadV3!.draft;
      const ref = cadV3!.traceRef;
      const trace = cadStoredEvidenceSchema.parse(
        await (
          await page.request.get(
            `${path}/sources/${ref.sourceId}/cad-draft/versions/${ref.floorplanVersionId}/trace`,
          )
        ).json(),
      );
      if (trial.strategy) {
        expect(outcome.strategy).toBe(trial.strategy);
        expect(trace.trace.strategy).toBe(trial.strategy);
      }
      if (trial.strategy === "geometry" || trial.strategy === "confirmed") {
        await expect(page.getByText(/Assisted CAD draft/)).toBeVisible();
        const wallEvidence = trace.trace.elements.filter(
          ({ kind }) => kind === "wall",
        );
        expect(wallEvidence.length).toBeGreaterThan(0);
        expect(wallEvidence.every(({ origin }) => origin === "geometry")).toBe(
          true,
        );
      }
      if (
        trace.trace.elements.some(({ sourceRefs }) =>
          sourceRefs.some((source) => "provenance" in source),
        )
      )
        await expect(
          page.getByText(
            "This drawing has no entity handles, so links to the source drawing are approximate.",
          ),
        ).toHaveCount(1);
      record = {
        ...detail,
        uploadToLayoutMs,
        strategy: outcome.strategy,
        ref,
        walls: level.walls.length,
        doors: level.openings.filter(({ kind }) => kind === "door").length,
        windows: level.openings.filter(({ kind }) => kind === "window").length,
        rooms: level.rooms.length,
        findings: trace.trace.unresolved.length,
        roomTopologyWarnings: trace.trace.unresolved
          .filter(({ code }) => /TOPOLOGY|TERMINATES/.test(code))
          .map(({ code }) => code),
      };
      const picker = page.getByLabel("Plan element");
      const select = (group: string, id: string) =>
        picker.selectOption(JSON.stringify([group, id]));
      const unchanged = await saveMutation(page, () =>
        page.getByRole("button", { name: "Save CAD draft" }).click(),
      );
      expect(unchanged.cadV3?.draft).toEqual(cadV3!.draft);
      await page.getByLabel("Height (mm)", { exact: true }).fill("2800");
      const withCeiling = await saveMutation(page, () =>
        page.getByRole("button", { name: "Confirm height" }).click(),
      );
      expect(withCeiling.cadV3?.draft.level.ceilingHeightMm).toBe(2800);
      const opening = level.openings[0];
      if (opening) {
        await select("opening", opening.id);
        const height = opening.kind === "window" ? 1100 : 2000;
        await page.getByLabel("Opening height (mm)").fill(String(height));
        const withOpening = await saveMutation(page, () =>
          page.getByRole("button", { name: "Apply dimensions" }).click(),
        );
        expect(
          withOpening.cadV3?.draft.level.openings[0]?.vertical,
        ).toMatchObject({
          status: "user_confirmed",
          topMm: height + (opening.kind === "window" ? 900 : 0),
        });
      }
      const structural = level.structural[0];
      if (structural) {
        await select("structural", structural.id);
        const withStructure = await saveMutation(page, () =>
          page.getByRole("button", { name: "Confirm structure" }).click(),
        );
        expect(withStructure.cadV3?.draft.level.structural[0]).toMatchObject({
          status: "confirmed",
          vertical: { topMm: 2800 },
        });
      }
      const room = level.rooms[0];
      if (room) {
        await select("room", room.id);
        const type = room.type === "other" ? "living" : "other";
        const withRoom = await saveMutation(page, () =>
          page.getByLabel("Room type").selectOption(type),
        );
        expect(withRoom.cadV3?.draft.level.rooms[0]?.type).toBe(type);
      }
      const wall = level.walls[0]!;
      const thickness = wall.thicknessMm + 5;
      await select("wall", wall.id);
      await page.getByLabel("Thickness (mm)").fill(String(thickness));
      const withWall = await saveMutation(page, () =>
        page
          .getByRole("group", { name: "Wall", exact: true })
          .getByRole("button", { name: "Apply", exact: true })
          .click(),
      );
      expect(withWall.cadV3?.draft.level.walls[0]?.thicknessMm).toBe(thickness);
      const undo = await saveMutation(page, () =>
        page.getByRole("button", { name: "Undo", exact: true }).click(),
      );
      expect(undo.cadV3?.draft.level.walls[0]?.thicknessMm).toBe(
        wall.thicknessMm,
      );
      const redo = await saveMutation(page, () =>
        page.getByRole("button", { name: "Redo", exact: true }).click(),
      );
      expect(redo.cadV3?.draft.level.walls[0]?.thicknessMm).toBe(thickness);
      await page.reload();
      await openCadEditor(page);
      await expect(editor).toBeVisible();
      const saved = (await floorplan(page, path)).cadV3!;
      expect(saved).toEqual(redo.cadV3);
      expect(saved.traceRef).toEqual(ref);
      for (const group of ["nodes", "walls", "openings", "structural"] as const)
        expect(saved.draft.level[group].map(({ id }) => id)).toEqual(
          level[group].map(({ id }) => id),
        );
      const immutableTrace = await page.request.get(
        path +
          "/sources/" +
          ref.sourceId +
          "/cad-draft/versions/" +
          ref.floorplanVersionId +
          "/trace",
      );
      expect(await immutableTrace.json()).toEqual(trace);
      record = {
        ...record,
        saveReload: {
          start: unchanged.version - 1,
          final: redo.version,
          wall: wall.id,
          opening: opening?.id,
          structural: structural?.id,
          room: room?.id,
        },
      };
      if (trial.attemptHandoff) {
        const defaults = page.getByRole("button", {
          name: "Accept all suggested dimensions",
        });
        if (await defaults.isVisible())
          await saveMutation(page, () => defaults.click());
        const validate = page.getByRole("button", {
          name: "Run layout validation",
        });
        let model = false;
        let studio = false;
        const draftToValidate = (await floorplan(page, path)).cadV3!.draft;
        if (
          Object.values(cadSceneDependencies(draftToValidate)).every(
            (ids) => !ids.length,
          )
        ) {
          await expect(validate).toBeEnabled();
          await validate.click();
          await expect(
            page.getByRole("heading", { name: "Layout validation" }),
          ).toBeVisible();
          const generate = page.getByRole("button", {
            name: "Generate 3D model",
          });
          if (await generate.isVisible()) {
            await generate.click();
            await expect(
              page.getByLabel("3D model", { exact: true }),
            ).toBeVisible();
            model = true;
            await page
              .getByRole("button", { name: "Run final validation" })
              .click();
            await expect(
              page.getByRole("heading", { name: "Final validation" }),
            ).toBeVisible();
            const proceed = page.getByRole("button", {
              name: "Continue to Design Studio",
            });
            if (await proceed.isVisible()) {
              await proceed.click();
              await expect(
                page.getByRole("heading", { name: "Design Studio" }),
              ).toBeVisible();
              studio = true;
            }
          }
        }
        const version = await floorplan(page, path);
        record = {
          ...record,
          model,
          studio,
          reviewErrorCodes: version.validation?.review?.report.issues
            .filter(({ severity }) => severity === "error")
            .map(({ code }) => code),
          finalErrorCodes: version.validation?.final?.report.issues
            .filter(({ severity }) => severity === "error")
            .map(({ code }) => code),
        };
      }
      if (trial.rejectDraft) {
        page.once("dialog", (dialog) => void dialog.accept());
        await page
          .getByRole("button", { name: "Choose the layers myself" })
          .click();
        await expect(
          page.getByRole("heading", { name: "Choose the drawing layers" }),
        ).toBeVisible();
        expect((await page.request.get(path + "/floorplan")).status()).toBe(
          404,
        );
        const traceAfterRejection = await page.request.get(
          `${path}/sources/${ref.sourceId}/cad-draft/versions/${ref.floorplanVersionId}/trace`,
        );
        expect(await traceAfterRejection.json()).toEqual(trace);
      }
    } else {
      const questions = page.getByRole("form", { name: "Drawing questions" });
      await expect(questions).toBeVisible();
      if (trial.heading)
        await expect(
          questions.getByRole("heading", { name: trial.heading }),
        ).toBeVisible();
      await expect(
        questions.getByText(/AMBIGUOUS_|INCOMPLETE_TOPOLOGY|MISSING_DIMENSION/),
      ).toHaveCount(0);
      expect((await page.request.get(path + "/floorplan")).status()).toBe(404);
      expect(outcome.v3).toBeDefined();
      record = {
        ...detail,
        reasons: outcome.reasons,
        heading: await questions.getByRole("heading").first().textContent(),
        uploadAnother: await questions
          .getByRole("button", { name: "Upload another file" })
          .count(),
      };
    }
    await writeFile(info.outputPath("result.json"), JSON.stringify(record));
    if (!(trial.attemptHandoff && "model" in record && record.model))
      await expect(drawing(page)).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: info.outputPath("workspace.png") });
  });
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

test("@cad Office 704 opens a provisional layout automatically", async ({
  page,
}, info) => {
  test.setTimeout(130_000);
  const path = await createProject(page, "CAD acceptance Office");
  const input = await upload(page, path, "office");
  await expect(
    page.getByRole("heading", { name: "Review the 2D layout" }),
  ).toBeVisible({ timeout: 65_000 });
  const layoutReady = performance.now();
  await expect(drawing(page)).toBeVisible();
  const viewerReady = performance.now();
  const { access } = await artifact(page, path, input);
  expect(access.artifact.dxfRevision).toBe("AC1014");
  const draft = await floorplan(page, path);
  expect(draft.cad?.importedForRepair).toBe(true);
  expect(draft.cad?.registration.dxfSha256).toBe(input.sha256);
  expect(draft.cad?.registration.measurement).toEqual({
    unit: "in",
    mmPerDrawingUnit: 25.4,
  });
  const level = draft.document.levels[0]!;
  const office = level.rooms.find((room) => room.label === "OFFICE");
  expect(office?.areaSqMm).toBeGreaterThan(240_000_000);
  expect(office?.areaSqMm).toBeLessThan(250_000_000);
  expect(level.rooms.some((room) => room.label === "TOILET")).toBe(true);
  expect(level.openings.map((opening) => opening.kind).sort()).toEqual([
    "door",
    "door",
    "window",
  ]);
  expect(
    level.structural.every((element) => element.status === "suggested"),
  ).toBe(true);
  expect(level.structural.some((element) => element.kind === "column")).toBe(
    true,
  );
  await expect(page.getByRole("button", { name: "Add wall" })).toBeEnabled();
  await expect(page.getByText(/This CAD draft may have missing/)).toBeVisible();
  await expect(page.getByText("Wall junctions to inspect")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Generate 3D model" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Fit to view" }).click();
  await page
    .locator(".editor-panel")
    .getByRole("button", { name: "Zoom out", exact: true })
    .click();
  await page.screenshot({
    path: info.outputPath("office-after.png"),
    fullPage: true,
  });
  await info.attach("office-draft-geometry", {
    contentType: "application/json",
    body: JSON.stringify({ registration: draft.cad?.registration, level }),
  });
  await info.attach("office-timings", {
    contentType: "application/json",
    body: JSON.stringify({
      uploadToAcceptanceMs: input.accepted - input.started,
      uploadToLayoutMs: layoutReady - input.started,
      uploadToViewerMs: viewerReady - input.started,
      ...(await browserMetrics(page)),
    }),
  });

  await page.reload();
  await expect(page.getByText(/This CAD draft may have missing/)).toBeVisible();
  await page.getByRole("button", { name: "Confirm height" }).click();
  await page
    .getByRole("button", { name: "Confirm reviewed CAD dimensions" })
    .click();
  await page.getByRole("button", { name: "Run layout validation" }).click();
  await expect(
    page.getByRole("region", { name: "Layout validation" }),
  ).toContainText("Corrections required");
  const reviewed = await floorplan(page, path);
  expect(
    reviewed.validation?.review?.report.issues.map((issue) => issue.code),
  ).toContain("OPEN_ROOM_LOOP");
  await expect(
    page.getByRole("button", { name: "Generate 3D model" }),
  ).toHaveCount(0);
  expect(
    (
      await page.request.post(path + "/transitions", {
        data: { to: "model_review" },
      })
    ).status(),
  ).toBe(409);
});

test("@cad repairs an open DXF in Konva before generating 3D", async ({
  page,
}) => {
  const path = await createProject(page, "CAD manual repair");
  const input = await uploadBytes(
    page,
    path,
    "open-rectangle.dxf",
    await openRectangle(),
  );

  await page.getByRole("button", { name: "Edit extracted layout" }).click();
  await expect(
    page.getByRole("heading", { name: "Review the 2D layout" }),
  ).toBeVisible();
  const draft = await floorplan(page, path);
  expect(draft.cad?.importedForRepair).toBe(true);
  expect(draft.cad?.registration.dxfSha256).toBe(input.sha256);
  expect(draft.document.levels[0]?.walls).toHaveLength(3);
  expect(draft.document.levels[0]?.rooms).toHaveLength(0);

  await page.getByRole("button", { name: "Confirm height" }).click();
  await page.getByRole("button", { name: "Run layout validation" }).click();
  const report = page.getByRole("region", { name: "Layout validation" });
  await expect(report).toContainText("Corrections required");
  expect(
    (await floorplan(page, path)).validation?.review?.report.issues.map(
      (issue) => issue.code,
    ),
  ).toContain("OPEN_ROOM_LOOP");
  await expect(
    page.getByRole("button", { name: "Generate 3D model" }),
  ).toHaveCount(0);

  const link = page.getByRole("checkbox", {
    name: "Link Model and plan views",
  });
  await expect(link).toBeChecked();
  await link.uncheck();
  await page.getByRole("button", { name: "Fit to view" }).click();
  await page.getByRole("button", { name: "Add wall" }).click();
  const viewport = page.locator("[data-plan-viewport] .konvajs-content");
  await viewport.scrollIntoViewIfNeeded();
  const box = (await viewport.boundingBox())!;
  const camera = fitPlan(box, {
    min: { x: -75, y: -75 },
    max: { x: 6075, y: 4075 },
  });
  for (const x of [0, 6000])
    await viewport.click({ position: planToScreen({ x, y: 4000 }, camera) });
  await expect
    .poll(
      async () =>
        (await floorplan(page, path)).document.levels[0]?.rooms.length,
    )
    .toBe(1);
  const repaired = await floorplan(page, path);
  expect(repaired.document.levels[0]?.walls).toHaveLength(4);
  const room = repaired.document.levels[0]!.rooms[0]!;
  await page
    .getByLabel("Plan element")
    .selectOption(JSON.stringify(["room", room.id]));
  await page.getByLabel("Room type").selectOption("other");
  await expect
    .poll(
      async () =>
        (await floorplan(page, path)).document.levels[0]?.rooms[0]?.type,
    )
    .toBe("other");

  await page.getByRole("button", { name: "Run layout validation" }).click();
  await expect(report).toContainText("Passed");
  await page.getByRole("button", { name: "Generate 3D model" }).click();
  await expect(page.getByLabel("3D model", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Top-down" })).toBeEnabled();
  await page.getByRole("button", { name: "Run final validation" }).click();
  await page.getByRole("button", { name: "Continue to Design Studio" }).click();
  await expect(
    page.getByRole("heading", { name: "Design Studio" }),
  ).toBeVisible();
});
