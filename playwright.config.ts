import { defineConfig, devices } from "@playwright/test";

/**
 * Browser smoke and accessibility tests against `vite dev` in offline E2E mode (scripts/e2e-server.mjs):
 * a fresh seeded database in .wrangler/e2e, mock agents, no Cloudflare login.
 *
 * Uses the installed Google Chrome by default. To use Playwright's own Chromium instead:
 *   npx playwright install chromium && PW_CHANNEL=chromium npm run test:e2e
 */
const PORT = Number(process.env.E2E_PORT) || 8791;
const channel = process.env.PW_CHANNEL ?? "chrome";

export default defineConfig({
  testDir: "./e2e",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chrome", use: { ...devices["Desktop Chrome"], channel: channel === "chromium" ? undefined : channel } }],
  webServer: {
    command: "node scripts/e2e-server.mjs",
    env: { PORT: String(PORT) },
    url: `http://localhost:${PORT}/api/health`,
    timeout: 180_000,
    reuseExistingServer: false,
    stdout: "pipe",
    stderr: "pipe",
  },
});
