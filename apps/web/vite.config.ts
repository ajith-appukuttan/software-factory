import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const api = process.env.SF_API ?? "http://localhost:8787";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      // The browser only talks to /api; Vite forwards it (and the WebSocket stream) to the API server.
      "/api": { target: api, ws: true, rewrite: (p) => p.replace(/^\/api/, "") },
    },
  },
  preview: {
    port: 4173,
    proxy: {
      "/api": { target: api, ws: true, rewrite: (p) => p.replace(/^\/api/, "") },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
