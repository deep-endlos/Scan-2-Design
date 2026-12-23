import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { access, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCadFaults } from "./cad-live-faults.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const transientOnly = process.argv.includes("--cad-transient");
const faultsOnly = transientOnly || process.argv.includes("--cad-faults");
const qualificationOnly = process.argv.includes("--cad-dwg-controls");
const browserOnly = qualificationOnly || process.argv.includes("--cad-browser");
const cad = faultsOnly || browserOnly || process.argv.includes("--cad");
const frontend = join(root, "frontend");
const playwright = join(
  frontend,
  "node_modules",
  "@playwright",
  "test",
  "cli.js",
);
await access(playwright).catch(() => {
  throw new Error(
    "Install the shared and frontend packages before running the Compose smoke.",
  );
});

const token = () => randomBytes(16).toString("hex");
const project = "sd-smoke-" + token().slice(0, 12);
const output = join(frontend, "test-results", "compose", project);
await mkdir(output, { recursive: true });
const emptyEnv = join(output, "empty.env");
await writeFile(
  emptyEnv,
  "# Smoke settings come from its isolated environment.\n",
);
const listener = createServer().listen(0, "127.0.0.1");
await once(listener, "listening");
const port = listener.address().port;
await new Promise((resolve, reject) =>
  listener.close((error) => (error ? reject(error) : resolve())),
);
const origin = `http://127.0.0.1:${port}`;

const browserEnvironment = {
  ...process.env,
  SD_PRODUCT_URL: origin,
  SD_COMPOSE_CHECKPOINT: join(output, "checkpoint.json"),
  ...(cad ? { SD_CAD_ACCEPTANCE: "1" } : {}),
};
const composeEnvironment = {
  ...process.env,
  MONGO_USER: "sd_smoke",
  MONGO_PASSWORD: token(),
  REDIS_PASSWORD: token(),
  WEB_PORT: String(port),
  SD_DATABASE: project,
  REDIS_QUEUE_PREFIX: project,
  S3_ACCESS_KEY_ID: token(),
  S3_SECRET_ACCESS_KEY: token(),
  S3_BUCKET: project,
  S3_OBJECT_PREFIX: project,
  CORS_ORIGIN: origin + `,http://localhost:${port}`,
  MAX_UPLOAD_BYTES: "52428800",
  MAX_DXF_ENTITIES: "500000",
  MAX_PDF_PAGES: "20",
  PRESIGN_TTL_SECONDS: "25",
  UPLOAD_RATE_LIMIT_PER_MINUTE: "100",
  CAD_V2_ENABLED: String(cad),
  // The smoke flows run without sign-in.
  SD_LOCAL_ACCOUNTS: "false",
};

async function run(file, args, { cwd, env, capture = false } = {}) {
  const child = spawn(file, args, {
    cwd,
    env,
    stdio: ["ignore", capture ? "pipe" : "inherit", "inherit"],
  });
  let stdout = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk) => {
    stdout += chunk;
  });
  const [code, signal] = await once(child, "close");
  if (code !== 0)
    throw new Error(`${file} ${args[0]} exited with ${signal ?? code}`);
  return stdout.trim();
}

const compose = (args, capture) =>
  run(
    "docker",
    [
      "compose",
      "-f",
      "compose.yaml",
      "--env-file",
      emptyEnv,
      "-p",
      project,
      ...args,
    ],
    { cwd: root, env: composeEnvironment, capture },
  );
const browser = (tag, phase) =>
  run(
    process.execPath,
    [
      playwright,
      "test",
      "--config",
      "e2e/playwright.config.ts",
      "--grep",
      tag,
      "--reporter=list,json",
    ],
    {
      cwd: frontend,
      env: {
        ...browserEnvironment,
        SD_PRODUCT_OUTPUT_DIR: join(output, phase),
        PLAYWRIGHT_JSON_OUTPUT_FILE: join(output, phase + ".json"),
      },
    },
  );
const redis = (...args) =>
  compose(
    [
      "exec",
      "-T",
      "redis",
      "sh",
      "-ec",
      'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --raw "$@"',
      "sh",
      ...args,
    ],
    true,
  );

async function checkStack() {
  const result = await compose(["ps", "--all", "--format", "json"], true);
  const containers = result.startsWith("[")
    ? JSON.parse(result)
    : result.split("\n").map((line) => JSON.parse(line));
  for (const name of [
    "frontend",
    "api",
    "worker",
    "mongo",
    "redis",
    "rustfs",
  ]) {
    assert.equal(
      containers.find(({ Service }) => Service === name)?.Health,
      "healthy",
      name,
    );
  }
  const initializer = containers.find(
    ({ Service }) => Service === "storage-init",
  );
  assert.equal(initializer?.State, "exited", "Storage initializer state");
  assert.equal(initializer?.ExitCode, 0, "Storage initializer exit code");
  const published = containers.flatMap(({ Service, Publishers }) =>
    (Publishers ?? [])
      .filter(({ PublishedPort }) => PublishedPort > 0)
      .map((publisher) => ({ Service, ...publisher })),
  );
  assert.deepEqual(
    published.map(({ Service, URL, PublishedPort }) => [
      Service,
      URL,
      PublishedPort,
    ]),
    [["frontend", "127.0.0.1", port]],
  );
  const response = await fetch(`${origin}/health/ready`, {
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, 200, "Frontend-proxied API readiness");
  const unsigned = await fetch(`${origin}/${project}/unsigned`, {
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(
    unsigned.status,
    403,
    "Unsigned storage access through the frontend",
  );
  console.log(
    "Healthy services, successful bucket initialization, and loopback-only gateway verified.",
  );
  return containers;
}

console.log(`Testing isolated deployment ${project} at ${origin}/scan-design`);
try {
  await compose(["up", "-d", "--build", "--wait", "--wait-timeout", "150"]);
  const before = await checkStack();
  await writeFile(join(output, "before.json"), JSON.stringify(before, null, 2));
  if (!faultsOnly)
    await browser(
      qualificationOnly
        ? "@dwg-generated"
        : cad
          ? "@cad"
          : "@compose-(path|seed)",
      "before-restart",
    );
  if (cad) {
    if (!faultsOnly && !browserOnly) {
      const results = await run(
        process.execPath,
        [join(root, "scripts/cad-live-benchmark.mjs"), origin],
        { cwd: root, capture: true },
      );
      await writeFile(join(output, "api-benchmark.json"), results + "\n");
      const peak = await compose(
        ["exec", "-T", "worker", "cat", "/sys/fs/cgroup/memory.peak"],
        true,
      );
      await writeFile(join(output, "worker-memory-peak.txt"), peak + "\n");
    }
    if (!browserOnly) {
      const faultChecks = await runCadFaults(origin, compose, transientOnly);
      await writeFile(
        join(output, "fault-checks.json"),
        JSON.stringify(faultChecks, null, 2) + "\n",
      );
    }
  } else {
    assert.equal(await redis("SET", `${project}:restart`, project), "OK");

    await compose(["stop"]);
    const shutdown = await compose(
      ["logs", "--no-color", "api", "worker"],
      true,
    );
    assert.match(shutdown, /"event":"api\.stopped"/);
    assert.match(shutdown, /"event":"worker\.stopped"/);
    await compose(["up", "-d", "--wait", "--wait-timeout", "150"]);
    const after = await checkStack();
    await writeFile(join(output, "after.json"), JSON.stringify(after, null, 2));
    assert.equal(await redis("GET", `${project}:restart`), project);
    await browser("@compose-resume", "after-restart");
    console.log(
      "Restart preserved Redis data, the validated MongoDB version, and the RustFS source bytes.",
    );
  }
} finally {
  try {
    const logs = await compose(
      ["logs", "--no-color", "--tail", cad ? "500" : "200"],
      true,
    );
    await writeFile(join(output, "compose.log"), logs + "\n");
  } finally {
    await compose(["down"]);
    console.log(
      `Removed only the smoke project's containers and networks. Named volumes for ${project} were retained.`,
    );
    console.log(`Evidence directory ${output}`);
  }
}
