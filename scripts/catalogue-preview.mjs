// Renders a square catalogue thumbnail beside each GLB and prints its size in
// millimetres for the manifest in backend/src/seed-catalogue.ts.
// Usage: node scripts/catalogue-preview.mjs model.glb [...]
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const frontend = fileURLToPath(new URL("../frontend/", import.meta.url));
const { chromium } = createRequire(join(frontend, "package.json"))(
  "@playwright/test",
);
const three = join(frontend, "node_modules", "three") + sep;
const origin = "http://preview.invalid";
const html = `<!doctype html><script type="importmap">{"imports":{"three":"/three/build/three.module.js"}}</script>
<script type="module">
import * as THREE from "three";
import { GLTFLoader } from "/three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "/three/examples/jsm/environments/RoomEnvironment.js";
window.preview = async () => {
  const { scene: model } = await new GLTFLoader().loadAsync("/model.glb");
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(512, 512);
  renderer.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#f1f2f4");
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment()).texture;
  scene.add(model);
  const key = new THREE.DirectionalLight("white", 2);
  key.position.set(2, 4, 3);
  scene.add(key);
  const box = new THREE.Box3().setFromObject(model, true);
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  const radius = size.length() / 2;
  const camera = new THREE.PerspectiveCamera(28, 1, radius / 100, radius * 100);
  camera.position.copy(centre).add(new THREE.Vector3(0.75, 0.6, 1).setLength((radius / Math.sin(Math.PI * 14 / 180)) * 0.95));
  camera.lookAt(centre);
  renderer.render(scene, camera);
  return { size: size.toArray().map((v) => Math.round(v * 1000)), image: renderer.domElement.toDataURL("image/jpeg", 0.9) };
};
</script>`;

const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  for (const file of process.argv.slice(2)) {
    const page = await browser.newPage();
    await page.route("**/*", async (route) => {
      const { origin: from, pathname } = new URL(route.request().url());
      if (from !== origin) return route.abort();
      if (pathname === "/")
        return route.fulfill({ contentType: "text/html", body: html });
      if (pathname === "/model.glb")
        return route.fulfill({ body: await readFile(file) });
      const path = normalize(join(three, pathname.replace("/three/", "")));
      if (!pathname.startsWith("/three/") || !path.startsWith(three))
        return route.abort();
      return route.fulfill({
        contentType: "text/javascript",
        body: await readFile(path),
      });
    });
    await page.goto(origin);
    await page.waitForFunction(() => "preview" in window);
    const { size, image } = await page.evaluate(() => window.preview());
    const output = file.replace(/\.glb$/i, "") + ".jpg";
    await writeFile(output, Buffer.from(image.split(",")[1], "base64"));
    console.log(output, "width x height x depth mm:", size.join(" x "));
    await page.close();
  }
} finally {
  await browser.close();
}
