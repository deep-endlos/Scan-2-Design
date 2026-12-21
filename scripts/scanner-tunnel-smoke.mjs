// Acts as the iPhone scanner against a running stack (local or over ngrok), so the
// backend can be checked before the Swift app exists. Node 20+, no dependencies.
//
//   node scripts/scanner-tunnel-smoke.mjs --base https://you.ngrok-free.dev \
//     --email tester@example.invalid --web http://localhost:8080 \
//     --api-container scan-design-api-1
//
// --web creates a test project and pairing code as the browser would. Instead,
// --pair '<handoffUrl from the QR>' uses one you made in the web app. Either way
// the code signs the phone in.
// --direct skips the QR code: sign in with --email and --password, then take
// --project <id> or the first project without a layout. Add --web to create the
// account, set that password and create a project first.
// --api-container reads development codes from its logs (AUTH_CODE_DELIVERY=console);
// without it you are asked to type each code.
// --file <export.json> uploads a real RoomPlan export instead of the sample room.
// --no-publish cancels after processing instead of letting the server publish.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    base: { type: "string" },
    email: { type: "string" },
    web: { type: "string" },
    pair: { type: "string" },
    direct: { type: "boolean" },
    password: { type: "string" },
    project: { type: "string" },
    "api-container": { type: "string" },
    file: { type: "string" },
    "no-publish": { type: "boolean" },
  },
});
const usable = args.direct
  ? args.email && args.password
  : args.pair || (args.web && args.email);
if (!args.base || !usable) {
  console.error(
    "Required: --base, and --web with --email, or --pair, or --direct with --email and --password.",
  );
  process.exit(2);
}
const base = args.base.replace(/\/$/, "");
const email = args.email?.toLowerCase();
const API = "/api/v1/scan-design";

/** One request; fails loudly unless the status is expected. */
async function call(
  origin,
  method,
  path,
  { token, body, headers = {}, expect = [200] } = {},
) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      "User-Agent": "NestLIKEScannerSim/1.0",
      "ngrok-skip-browser-warning": "1",
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  console.log(`  ${method} ${path} -> ${response.status}`);
  if (!expect.includes(response.status))
    throw new Error(
      `Expected ${expect.join("/")}: ${text.slice(0, 600) || "(empty body)"}`,
    );
  return { status: response.status, json, headers: response.headers };
}

/** The one-time code for this request, from the API log or typed in. */
async function readCode(purpose, since) {
  if (args["api-container"]) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const lines = execFileSync(
        "docker",
        ["logs", "--since", since, args["api-container"]],
        { encoding: "utf8" },
      ).split("\n");
      for (const line of lines.reverse()) {
        if (!line.includes("auth.development_code")) continue;
        const entry = JSON.parse(line);
        if (entry.contact === email && entry.purpose === purpose)
          return entry.code;
      }
      await delay(500);
    }
    throw new Error("No development code appeared in the API log.");
  }
  const input = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const code = await input.question(`Enter the ${purpose} code: `);
  input.close();
  return code.trim();
}
// Container clocks can differ slightly from this machine's.
const sinceNow = () => new Date(Date.now() - 5000).toISOString();

/** The browser's part: an account, a new project and, for QR, a pairing code. */
async function browser() {
  const origin = args.web.replace(/\/$/, "");
  const jar = new Map();
  const web = async (method, path, body, expect = [200]) => {
    const result = await call(origin, method, path, {
      body,
      expect,
      headers: {
        Origin: origin,
        Cookie: [...jar].map(([k, v]) => k + "=" + v).join("; "),
      },
    });
    for (const line of result.headers.getSetCookie()) {
      const [name, value] = line.split(";")[0].split("=");
      jar.set(name, value);
    }
    return result.json;
  };
  console.log("Browser: sign in and create a project");
  let since = sinceNow();
  await web("POST", "/api/user/send-otp", { email }, [202]);
  const session = await web("POST", "/api/user/verify-otp", {
    email,
    otp: await readCode("login", since),
  });
  if (!session.user.s2dVerified) {
    since = sinceNow();
    await web("POST", "/api/auth/s2d/send-code", {}, [202]);
    await web("POST", "/api/auth/s2d/verify-code", {
      code: await readCode("s2d", since),
    });
  }
  // 409: the account already has a password.
  if (args.password)
    await web(
      "POST",
      "/api/user/set-password",
      { password: args.password },
      [200, 409],
    );
  const project = await web(
    "POST",
    API + "/projects",
    { name: "Scanner smoke test", propertyType: "apartment" },
    [201],
  );
  if (args.direct) return;
  const pairing = await web(
    "POST",
    `${API}/projects/${project.id}/scanner-pairing`,
    { channel: "qr" },
    [201],
  );
  return pairing.handoffUrl;
}

/** The same checks the app must apply to a scanned or opened link. */
function pairingCode(link) {
  const url = new URL(link);
  const code = /^#code=([A-Za-z0-9_-]{43})$/.exec(url.hash)?.[1];
  if (url.protocol !== "https:" || url.pathname !== "/pair" || !code)
    throw new Error("Not a NestLIKE scanner pairing link.");
  return code;
}

/** A made-up 4 x 3 m room in the shape Apple's CapturedRoom encodes to. */
function sampleRoom() {
  const floor = -1.4;
  const surface = (category, a, b, height, bottom = 0) => {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [dx, dz] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const centre = [
      (a[0] + b[0]) / 2,
      floor + bottom + height / 2,
      (a[1] + b[1]) / 2,
    ];
    return {
      identifier: randomUUID().toUpperCase(),
      category,
      confidence: { high: {} },
      dimensions: [length, height, 0],
      story: 0,
      transform: [dx, 0, dz, 0, 0, 1, 0, 0, -dz, 0, dx, 0, ...centre, 1],
    };
  };
  const corners = [
    [0, 0],
    [4, 0],
    [4, -3],
    [0, -3],
  ];
  const walls = corners.map((a, i) =>
    surface({ wall: {} }, a, corners[(i + 1) % 4], 2.8),
  );
  const door = surface({ door: { isOpen: false } }, [0.5, 0], [1.4, 0], 2.1);
  door.parentIdentifier = walls[0].identifier;
  const window = surface({ window: {} }, [4, -1], [4, -2.2], 1, 1);
  window.parentIdentifier = walls[1].identifier;
  return { walls, doors: [door], windows: [window], openings: [] };
}

console.log("Checking " + base);
await call(base, "GET", "/health/ready");
await call(base, "GET", "/pair");
const association = await call(
  base,
  "GET",
  "/.well-known/apple-app-site-association",
  { expect: [200, 404] },
);
console.log(
  association.status === 200
    ? "  Association file: " + JSON.stringify(association.json)
    : "  No association file (set SD_IOS_APP_ID). In-app QR reading still works.",
);

let session;
let projectId = args.project;
if (args.direct) {
  if (args.web) await browser();
  console.log("Phone: sign in with email and password");
  ({ json: session } = await call(base, "POST", "/api/user/login", {
    body: { email, password: args.password, client: "scanner" },
  }));
  if (!session.user.s2dVerified)
    throw new Error("Finish verifying this account on the web first.");
} else {
  const code = pairingCode(args.pair ?? (await browser()));
  console.log("Phone: the QR code signs the app in");
  ({ json: session } = await call(base, "POST", "/api/auth/pairing/redeem", {
    body: { code },
  }));
  projectId = session.projectId;
}
const token = session.accessToken;

console.log("Phone: list and open the project");
const { json: list } = await call(
  base,
  "GET",
  API + "/projects?layout=none&page=1&pageSize=20",
  { token },
);
projectId ??= list.items[0]?.id;
if (!projectId) throw new Error("No project without a layout.");
const root = `${API}/projects/${projectId}`;
const { json: project } = await call(base, "GET", root, { token });
console.log("  Project: " + project.name);

console.log("Phone: upload the capture");
const { json: ready } = await call(base, "GET", root + "/scan-readiness", {
  token,
});
if (ready.replacementRequired)
  throw new Error("This project already has a layout. Choose another.");
const scanId = randomUUID();
const scan = `${root}/scans/${scanId}`;
await call(base, "POST", scan + "/intent", {
  token,
  body: {
    expectedRevision: ready.expectedRevision,
    confirmReplacement: false,
  },
});
const bytes = args.file
  ? readFileSync(args.file)
  : Buffer.from(JSON.stringify(sampleRoom()));
const { json: upload } = await call(base, "POST", scan + "/assets/presign", {
  token,
  body: {
    kind: "captured_structure_json",
    mediaType: "application/json",
    byteLength: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  },
  expect: [201],
});
const stored = await fetch(upload.uploadUrl, {
  method: "PUT",
  headers: upload.headers,
  body: bytes,
});
console.log(`  PUT ${new URL(upload.uploadUrl).host} -> ${stored.status}`);
if (!stored.ok) throw new Error("Upload failed: " + (await stored.text()));
await call(base, "POST", `${scan}/assets/${upload.assetId}/complete`, {
  token,
  body: {},
});
await call(base, "POST", scan + "/ingest-native", {
  token,
  body: { assetId: upload.assetId, autoPublish: !args["no-publish"] },
  expect: [202],
});

// The app is finished here. The rest checks what the web will find.
console.log("Check: the server processes and publishes the scan");
const wanted = args["no-publish"] ? "candidate_ready" : "published";
let status;
for (let attempt = 0; attempt < 60; attempt++) {
  ({ json: status } = await call(base, "GET", scan, { token }));
  if (![wanted, "failed", "conflict"].includes(status.status))
    await delay(2000);
  else break;
}
if (status.status !== wanted)
  throw new Error("Processing ended as " + JSON.stringify(status));
if (args["no-publish"]) {
  console.log("  Candidate: " + JSON.stringify(status.candidate));
  await call(base, "POST", scan + "/cancel", { token, body: {} });
} else console.log("  Published: " + JSON.stringify(status.publication));

console.log("Phone: rotate the session and sign out");
const { json: renewed } = await call(base, "POST", "/api/auth/refresh", {
  body: { client: "scanner", refreshToken: session.refreshToken },
});
await call(base, "POST", "/api/auth/refresh/logout", {
  body: { client: "scanner", refreshToken: renewed.refreshToken },
});
await call(base, "GET", API + "/projects", {
  token: renewed.accessToken,
  expect: [401],
});
console.log("PASS");
