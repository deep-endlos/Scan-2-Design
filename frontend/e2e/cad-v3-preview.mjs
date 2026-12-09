import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "@playwright/test";

const [preview, screenshot] = process.argv.slice(2);
assert.ok(preview, "Pass the locally qualified house document.");
const origin = process.env.SD_EDITOR_STORIES_URL ?? "http://127.0.0.1:4183";
const plan = JSON.parse(await readFile(preview, "utf8"));
const [level] = plan.levels;
const nodes = new Map(level.nodes.map((node) => [node.id, node]));
const walls = new Map(level.walls.map((wall) => [wall.id, wall]));
const pickerFixture = 'const fixture = floorplanFixtures["with-columns"];';

const browser = await chromium.launch({
  executablePath: process.env.SD_EDITOR_BROWSER_EXECUTABLE,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1240, height: 900 },
  });
  // Feed the local output into the existing isolated editor story. No upload,
  // persistence or product navigation is exercised by this check.
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname !== "/stories.tsx") return route.continue();
    const response = await route.fetch();
    const body = await response.text();
    assert.ok(
      body.includes(pickerFixture),
      "The editor story fixture hook changed.",
    );
    await route.fulfill({
      response,
      body: body.replace(
        pickerFixture,
        () => `const fixture = ${JSON.stringify(plan)};`,
      ),
    });
  });
  await page.goto(origin + "/?story=v3-qualification");
  const picker = page.getByLabel("Plan element");
  await picker.waitFor();
  const entries = await picker
    .locator('optgroup[label="Openings"] option')
    .evaluateAll((options) =>
      options.map((option) => [option.label, JSON.parse(option.value)[1]]),
    );
  const doors = [];
  const windows = [];
  assert.equal(entries.length, 12);
  for (const [label, id] of entries) {
    await picker.selectOption({ label });
    assert.deepEqual(JSON.parse(await picker.inputValue()), ["opening", id]);
    if (label.startsWith("Window ")) windows.push(label);
    if (!label.startsWith("Door ")) continue;
    const opening = level.openings.find((candidate) => candidate.id === id);
    const wall = walls.get(opening.wallId);
    const a = nodes.get(wall.startNodeId);
    const b = nodes.get(wall.endNodeId);
    const fraction =
      (opening.offsetMm + opening.widthMm / 2) /
      Math.hypot(b.x - a.x, b.y - a.y);
    doors.push({
      label,
      midpoint: [a.x + (b.x - a.x) * fraction, a.y + (b.y - a.y) * fraction],
    });
  }
  assert.equal(doors.length, 5);
  assert.deepEqual(
    doors.map(({ label }) => label),
    Array.from({ length: 5 }, (_, i) => `Door ${i + 1}`),
  );
  assert.deepEqual(
    windows,
    Array.from({ length: 7 }, (_, i) => `Window ${i + 1}`),
  );
  const audited = doors.find(
    ({ midpoint }) => midpoint[0] === 1450 && midpoint[1] === 4000,
  );
  assert.ok(
    audited,
    "The aperture at the independently audited source anchor must be selectable.",
  );
  if (screenshot) {
    await picker.selectOption({ label: audited.label });
    await page.screenshot({ path: screenshot });
  }
  console.log(JSON.stringify({ openingOptions: entries.length, doors }));
} finally {
  await browser.close();
}
