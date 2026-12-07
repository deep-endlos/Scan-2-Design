import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { preview } from "vite";

const localPath = (path) => fileURLToPath(new URL(path, import.meta.url));
const server = await preview({
  configFile: localPath("./vite.config.mts"),
  preview: { host: "127.0.0.1", port: 0 },
});
try {
  const { port } = server.httpServer.address();
  const args = [
    localPath("../../../node_modules/@playwright/test/cli.js"),
    "test",
    "--config",
    localPath("./playwright.config.ts"),
    ...process.argv.slice(2),
  ];
  const playwright = spawn(process.execPath, args, {
    stdio: "inherit",
    env: { ...process.env, CAD_TEST_ORIGIN: `http://127.0.0.1:${port}` },
  });
  const [exitCode] = await once(playwright, "exit");
  process.exitCode = exitCode ?? 1;
} finally {
  await server.close();
}
