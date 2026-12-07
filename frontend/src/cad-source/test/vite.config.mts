import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const frontend = fileURLToPath(new URL("../../../", import.meta.url));
export default defineConfig({
  root: frontend,
  build: {
    outDir: "node_modules/.cache/cad-source-prod",
    sourcemap: "hidden",
    rollupOptions: {
      input: [
        fileURLToPath(new URL("./harness.html", import.meta.url)),
        fileURLToPath(new URL("../frame.html", import.meta.url)),
      ],
    },
  },
  preview: { host: "127.0.0.1", port: 4199, strictPort: true },
});
