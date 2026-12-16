import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests against the real server running a scripted fake model (no API key).
 *   pnpm --filter @sf/web e2e
 * Locally set PW_CHANNEL=chrome to use an installed Chrome instead of Playwright's Chromium.
 */
const API_PORT = 18799;
const WEB_PORT = 5199;
const channel = process.env.PW_CHANNEL || undefined;

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: `http://127.0.0.1:${WEB_PORT}`, trace: "retain-on-failure", channel },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], channel, viewport: { width: 1360, height: 860 } } },
    { name: "mobile", use: { ...devices["Pixel 7"], channel } },
  ],
  webServer: [
    {
      command: "pnpm --filter @sf/server dev:fake",
      // APP_URL: where people land after connecting an app (the OAuth callback goes through the web app's /api).
      env: { PORT: String(API_PORT), LOG_LEVEL: "warn", FAKE_DELAY_MS: "300", APP_URL: `http://127.0.0.1:${WEB_PORT}` },
      url: `http://127.0.0.1:${API_PORT}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm exec vite --port ${WEB_PORT} --strictPort --host 127.0.0.1`,
      env: { SF_API: `http://127.0.0.1:${API_PORT}` },
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
