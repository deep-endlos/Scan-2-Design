import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const proxy = {
  "/api/v1/scan-design": {
    target: process.env.SD_API_ORIGIN ?? "http://127.0.0.1:4100",
    changeOrigin: true,
  },
};

// Opt-in only: comma-separated hostnames (e.g. ".ngrok.app") for temporary tunnels.
// Unset keeps Vite's default host check.
const tunnelHosts = (process.env.SD_ALLOWED_HOSTS ?? "")
  .split(",")
  .map((host) => host.trim())
  .filter(Boolean);
const hostCheck = tunnelHosts.length > 0 ? { allowedHosts: tunnelHosts } : {};

export default defineConfig({
  server: { host: "127.0.0.1", strictPort: true, proxy, ...hostCheck },
  preview: { host: "127.0.0.1", strictPort: true, proxy, ...hostCheck },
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
