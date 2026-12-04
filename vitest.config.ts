import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Two projects:
 *  - worker: the API, engine and agents, run inside workerd (Miniflare) with D1, Workflows and the mock LLM.
 *  - web: React component and helper tests in jsdom. Browser behaviour (focus, keyboard, axe) is covered
 *    end to end by Playwright (`npm run test:e2e`).
 * This file takes precedence over vite.config.ts, so the Vite Cloudflare plugin is not loaded here.
 */
export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    test: {
      projects: [
        {
          plugins: [
            cloudflareTest({
              wrangler: { configPath: "./wrangler.jsonc" },
              // Tests use the mock LLM provider; never connect to Cloudflare for the AI binding.
              remoteBindings: false,
              miniflare: {
                bindings: {
                  TEST_MIGRATIONS: migrations,
                  ADMIN_API_KEY: "test-admin-key",
                  BETTER_AUTH_SECRET: "test-secret-0123456789-abcdefghijklmnopqrstuvwxyz",
                  LLM_DEFAULT: "mock:mock",
                  AI_GATEWAY_ID: "",
                  // Requests use https://example.com; print emails to the console as local development does.
                  MAIL_CONSOLE: "on",
                },
              },
            }),
          ],
          test: { name: "worker", include: ["test/**/*.test.ts"], setupFiles: ["./test/setup.ts"] },
        },
        {
          resolve: { alias: { "@": fileURLToPath(new URL("./web", import.meta.url)) } },
          plugins: [react()],
          test: {
            name: "web",
            include: ["web/**/*.test.{ts,tsx}"],
            environment: "jsdom",
            setupFiles: ["./web/test/setup.ts"],
          },
        },
      ],
    },
  };
});
