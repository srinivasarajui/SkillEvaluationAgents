#!/usr/bin/env node
/**
 * Web server for the Playwright tests (started by playwright.config.ts):
 * a fresh throwaway database in .wrangler/e2e, migrated and seeded, then `vite dev` in E2E mode
 * (offline, mock agents, test-only auth secret, no sign-in rate limit).
 */
import { execFileSync, spawn } from "node:child_process";
import { rmSync } from "node:fs";

const PERSIST = ".wrangler/e2e";
const port = process.env.PORT ?? "8791";
const run = (cmd, args, env = {}) => execFileSync(cmd, args, { stdio: "inherit", env: { ...process.env, ...env } });

rmSync(PERSIST, { recursive: true, force: true });
run("npx", ["wrangler", "d1", "migrations", "apply", "skill-eval-db", "--local", "--persist-to", PERSIST]);
run("node", ["scripts/seed.mjs", "--local"], { SEED_PERSIST_TO: PERSIST });

const vite = spawn("npx", ["vite", "dev", "--port", port, "--bypass-lock"], { stdio: "inherit", env: { ...process.env, E2E: "1", PORT: port } });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => vite.kill(sig));
vite.on("exit", (code) => process.exit(code ?? 0));
