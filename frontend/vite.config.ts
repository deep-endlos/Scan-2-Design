import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const proxy = {
  "/api/v1/scan-design": {
    target: process.env.SD_API_ORIGIN ?? "http://127.0.0.1:4100",
    changeOrigin: true,
  },
};

export default defineConfig({
  server: { host: "127.0.0.1", strictPort: true, proxy },
  preview: { host: "127.0.0.1", strictPort: true, proxy },
  build: {
    rollupOptions: {
      input: {
        app: fileURLToPath(new URL("./index.html", import.meta.url)),
        cadFrame: fileURLToPath(
          new URL("./src/cad-source/frame.html", import.meta.url),
        ),
      },
    },
  },
});
