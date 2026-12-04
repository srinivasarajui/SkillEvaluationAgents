import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/**
 * One Worker serves both the Hono API (src/index.ts) and the React app (web/).
 *
 *   npm run dev           vite dev; the AI binding is remote, so it needs `wrangler login`
 *   npm run dev:offline   CF_OFFLINE=1: no remote bindings, mock LLM, no Cloudflare login
 *   npm run test:e2e      E2E=1: offline, plus a separate local database (.wrangler/e2e) and test-only settings
 */
export default defineConfig(({ command }) => {
  const e2e = process.env.E2E === "1";
  const offline = e2e || process.env.CF_OFFLINE === "1";
  const devVars: Record<string, string> = {};
  if (command === "serve" && offline) {
    devVars.LLM_DEFAULT = "mock:mock";
    // A local-only signing secret so sign-in works out of the box offline. BETTER_AUTH_SECRET in .dev.vars
    // takes precedence, and none of this applies to `vite build` (deployments use `wrangler secret put`).
    devVars.BETTER_AUTH_SECRET = "local-offline-dev-only-secret-0123456789abcdef";
  }
  if (command === "serve" && e2e) {
    // Test-only values for the throwaway e2e database; never used outside `npm run test:e2e`.
    devVars.BETTER_AUTH_SECRET = "e2e-only-secret-not-for-production-0123456789";
    devVars.AUTH_RATE_LIMIT = "off";
  }
  // Lets you try the sign-in video locally: LOGIN_VIDEO_URL=... npm run dev:offline (or set it in .dev.vars).
  if (command === "serve" && process.env.LOGIN_VIDEO_URL) devVars.LOGIN_VIDEO_URL = process.env.LOGIN_VIDEO_URL;
  return {
    plugins: [
      tanstackRouter({
        target: "react",
        autoCodeSplitting: true,
        routesDirectory: "./web/routes",
        generatedRouteTree: "./web/routeTree.gen.ts",
      }),
      react(),
      tailwindcss(),
      cloudflare({
        remoteBindings: !offline,
        persistState: e2e ? { path: ".wrangler/e2e" } : true,
        config: Object.keys(devVars).length ? (cfg) => ({ vars: { ...cfg.vars, ...devVars } }) : undefined,
      }),
    ],
    publicDir: "web/public",
    resolve: { alias: { "@": fileURLToPath(new URL("./web", import.meta.url)) } },
    server: { port: Number(process.env.PORT) || 8787, strictPort: true },
    preview: { port: Number(process.env.PORT) || 8787, strictPort: true },
  };
});
