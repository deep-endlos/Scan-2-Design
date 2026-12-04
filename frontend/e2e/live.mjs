import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { loadEnvFile } from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const frontend = fileURLToPath(new URL("../", import.meta.url));
const backend = fileURLToPath(new URL("../../backend/", import.meta.url));
const browserEnv = { ...process.env };
loadEnvFile(fileURLToPath(new URL("../../.env", import.meta.url)));
const namespace = "sd-product-" + randomUUID();
const mongo = new URL(process.env.MONGODB_URI);
if (mongo.username && !mongo.searchParams.has("authSource")) {
  mongo.searchParams.set("authSource", mongo.pathname.slice(1) || "admin");
}
mongo.pathname = "/" + namespace;
const upstream = new URL(process.env.S3_ENDPOINT);
if (
  upstream.protocol !== "http:" ||
  !["127.0.0.1", "localhost"].includes(upstream.hostname)
) {
  throw new Error(
    "The fault simulation needs the existing HTTP RustFS service on loopback.",
  );
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const apiPort = await freePort();
const appPort = Number(browserEnv.SD_E2E_APP_PORT ?? 5173);
const origin = `http://127.0.0.1:${appPort}`;
const apiOrigin = `http://127.0.0.1:${apiPort}`;
const env = {
  ...process.env,
  API_PORT: String(apiPort),
  CORS_ORIGIN: origin,
  MONGODB_URI: mongo.href,
  REDIS_QUEUE_PREFIX: namespace,
  S3_OBJECT_PREFIX: namespace,
  S3_BROWSER_ENDPOINT: process.env.S3_BROWSER_ENDPOINT ?? upstream.origin,
  PRESIGN_TTL_SECONDS: "25",
  UPLOAD_RATE_LIMIT_PER_MINUTE: "240",
};
const faultPath = "/" + randomUUID();
let refuseRawReads = false;
const proxy = createServer((incoming, outgoing) => {
  if (
    incoming.url === faultPath &&
    ["POST", "DELETE"].includes(incoming.method)
  ) {
    refuseRawReads = incoming.method === "POST";
    outgoing.writeHead(204).end();
    return;
  }
  if (
    refuseRawReads &&
    incoming.method === "GET" &&
    incoming.url.includes(`/${namespace}/raw/`)
  ) {
    outgoing
      .writeHead(503, { "Content-Type": "application/xml" })
      .end(
        "<Error><Code>ServiceUnavailable</Code><Message>Temporary read failure</Message></Error>",
      );
    return;
  }
  const rustfs = request(
    {
      hostname: upstream.hostname,
      port: upstream.port,
      path: incoming.url,
      method: incoming.method,
      headers: incoming.headers,
    },
    (response) => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    },
  );
  rustfs.on("error", () => outgoing.writeHead(502).end());
  incoming.pipe(rustfs);
});
const proxyPort = await listen(proxy);
const proxyOrigin = `http://127.0.0.1:${proxyPort}`;
const children = [];

function child(args, cwd, environment, stdio) {
  const processHandle = spawn(process.execPath, args, {
    cwd,
    env: environment,
    stdio,
    windowsHide: true,
  });
  children.push(processHandle);
  return processHandle;
}

async function waitReady(args, cwd, environment, marker) {
  const handle = child(args, cwd, environment, ["ignore", "pipe", "pipe"]);
  const ready = new Promise((resolve) => {
    let last = "";
    handle.stdout.on("data", (buffer) => {
      last += buffer.toString();
      if (last.includes(marker)) resolve();
      last = last.slice(-4000);
    });
    handle.stderr.pipe(process.stderr);
  });
  await Promise.race([
    ready,
    once(handle, "exit").then(([code]) => {
      throw new Error(`${args[0]} exited before startup (${code}).`);
    }),
    delay(20_000, undefined, { ref: false }).then(() => {
      throw new Error(`${args[0]} startup timed out.`);
    }),
  ]);
}

async function stop(handle) {
  if (handle.exitCode !== null || handle.signalCode !== null) return;
  const exited = once(handle, "exit");
  handle.kill("SIGTERM");
  const force = setTimeout(() => handle.kill("SIGKILL"), 10_000);
  try {
    await exited;
  } finally {
    clearTimeout(force);
  }
}

async function accessibilityAudit() {
  const packageDir = browserEnv.SD_LIGHTHOUSE_PACKAGE;
  if (!packageDir)
    throw new Error(
      "Point SD_LIGHTHOUSE_PACKAGE to the installed Lighthouse package directory.",
    );
  const lighthouseEntry = pathToFileURL(resolve(packageDir, "core/index.js"));
  const requireFromLighthouse = createRequire(lighthouseEntry);
  const [{ snapshot }, { default: puppeteer }] = await Promise.all([
    import(lighthouseEntry.href),
    import(pathToFileURL(requireFromLighthouse.resolve("puppeteer-core")).href),
  ]);
  const seeded = await fetch(origin + "/api/v1/scan-design/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Accessibility audit apartment",
      propertyType: "apartment",
    }),
  });
  if (!seeded.ok)
    throw new Error("Could not create the local accessibility audit project.");
  const project = await seeded.json();
  const output = join(frontend, "test-results", "accessibility");
  await mkdir(output, { recursive: true });
  const chrome =
    browserEnv.CHROME_PATH ??
    (process.platform === "win32"
      ? join(
          browserEnv.ProgramFiles ?? "C:/Program Files",
          "Google",
          "Chrome",
          "Application",
          "chrome.exe",
        )
      : "google-chrome");
  const browser = await puppeteer.launch({
    executablePath: chrome,
    env: browserEnv,
    headless: true,
    pipe: true,
    userDataDir: join(output, "chrome-" + randomUUID()),
    defaultViewport: { width: 390, height: 850 },
  });
  try {
    const page = await browser.newPage();
    for (const [name, path, ready] of [
      ["dashboard", "/scan-design", ".project-card"],
      [
        "upload",
        `/scan-design/projects/${project.id}`,
        ".upload-panel input[type=file]",
      ],
    ]) {
      await page.goto(origin + path);
      await page.waitForSelector(ready, { timeout: 15000 });
      const result = await snapshot(page, {
        flags: {
          onlyCategories: ["accessibility"],
          logLevel: "error",
          output: "json",
        },
      });
      if (!result?.lhr || result.lhr.runtimeError)
        throw new Error("Lighthouse failed on " + name);
      await writeFile(
        join(output, name + ".json"),
        JSON.stringify(result.lhr, null, 2),
      );
      const score = Math.round(result.lhr.categories.accessibility.score * 100);
      console.log(`${name} Lighthouse accessibility: ${score}`);
      if (score < 90) process.exitCode = 1;
    }
  } finally {
    await browser.close();
  }
}

try {
  await Promise.all([
    waitReady(["dist/index.js"], backend, env, "api.listening"),
    waitReady(
      ["dist/worker/main.js"],
      backend,
      { ...env, S3_ENDPOINT: proxyOrigin },
      "worker.ready",
    ),
    waitReady(
      [
        "node_modules/vite/bin/vite.js",
        "preview",
        "--bypass-lock",
        "--port",
        String(appPort),
      ],
      frontend,
      { ...browserEnv, SD_API_ORIGIN: apiOrigin },
      origin,
    ),
  ]);
  console.log(
    `Compiled product running at ${origin} with isolated service namespaces.`,
  );
  if (process.argv.includes("--audit")) await accessibilityAudit();
  else {
    const test = child(
      [
        "node_modules/@playwright/test/cli.js",
        "test",
        "--config",
        "e2e/playwright.config.ts",
        ...process.argv.slice(2),
      ],
      frontend,
      {
        ...browserEnv,
        SD_PRODUCT_URL: origin,
        SD_E2E_STORAGE_FAULT_URL: proxyOrigin + faultPath,
      },
      "inherit",
    );
    const [code] = await once(test, "exit");
    process.exitCode = code ?? 1;
  }
} finally {
  await Promise.all(children.map(stop));
  proxy.close();
  proxy.closeAllConnections();
}
