import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv, Env } from "./env";
import { LlmError } from "./llm/types";
import { admin } from "./routes/admin";
import { session } from "./routes/session";
import { closeExpiredSessions } from "./services/session";

export { EvaluationWorkflow } from "./workflows/evaluation";

const app = new Hono<AppEnv>();

app.use("/api/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
});

app.get("/api/health", (c) => c.json({ ok: true }));
app.route("/api/admin", admin);
app.route("/api/session", session);
app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  if (err instanceof LlmError) return c.json({ error: err.message }, 502);
  console.error(err);
  return c.json({ error: "Internal server error" }, 500);
});

export default {
  fetch: app.fetch,
  /** Cron: close sessions whose time ran out and expire stale invitations (NFR-5). */
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(closeExpiredSessions(env).then((n) => n && console.log(`closed ${n} expired session(s)`)));
  },
} satisfies ExportedHandler<Env>;
