import { defineConfig } from "vite";

const proxy = {
  "/api/v1/scan-design": {
    target: process.env.SD_API_ORIGIN ?? "http://127.0.0.1:4100",
    changeOrigin: true,
  },
};

export default defineConfig({
  server: { host: "127.0.0.1", strictPort: true, proxy },
  preview: { host: "127.0.0.1", strictPort: true, proxy },
});
