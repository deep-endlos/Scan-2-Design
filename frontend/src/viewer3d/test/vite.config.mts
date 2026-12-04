import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  cacheDir: ".vite-cache",
  oxc: { jsx: { runtime: "automatic" } },
  server: {
    fs: { allow: [fileURLToPath(new URL("../../../../", import.meta.url))] },
  },
});
