import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { parseLoginVideo } from "./lib/loginVideo";
import type { AppEnv, Env } from "./env";
import { getAuth, ssoProviders } from "./auth/auth";
import { csrfForCookies } from "./auth/principal";
import { LlmError } from "./llm/types";
import { admin } from "./routes/admin";
import { agents } from "./routes/agents";
import { bank } from "./routes/bank";
import { invitations } from "./routes/invitations";
import { me } from "./routes/me";
import { proctoring } from "./routes/proctoring";
import { scope } from "./routes/scope";
import { session } from "./routes/session";
import { purgeProctoringData } from "./services/proctoring";
import { closeExpiredSessions } from "./services/session";
import { runSteward, STEWARD_CRON } from "./services/steward";

export { EvaluationWorkflow } from "./workflows/evaluation";
export { BankBuildWorkflow } from "./workflows/bankBuild";
export { StaffAgent } from "./agents/staff/agent";

const app = new Hono<AppEnv>();

app.use("/api/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
});

// CSRF: cookie-carrying writes must come from an allowed origin (hono/csrf). Bearer-key calls carry no cookie.
app.use("/api/*", csrfForCookies());

/** Chained so the frontend can call the API with typed hc<AppType> clients. */
const routes = app
  .on(["GET", "POST"], "/api/auth/*", (c) => getAuth(c.env, c.req.raw).handler(c.req.raw))
  .get("/api/health", (c) => c.json({ ok: true }))
  /** Public: how people can sign in (the sign-in page shows SSO buttons only for configured providers). */
  .get("/api/sign-in-options", (c) =>
    c.json({
      password: true,
      sso: ssoProviders(c.env),
      configured: !!c.env.BETTER_AUTH_SECRET,
      login_video: parseLoginVideo(c.env.LOGIN_VIDEO_URL),
      login_video_caption: c.env.LOGIN_VIDEO_CAPTION?.trim() || null,
    }))
  .route("/api/me", me)
  .route("/api/invitations", invitations)
  .route("/api/admin/scope", scope)
  .route("/api/admin/bank", bank)
  .route("/api/admin", admin)
  .route("/api/session", session)
  .route("/api/proctoring", proctoring)
  .route("/api/agents", agents);

/** Typed API surface for `hc<AppType>()` (hono/client). */
export type AppType = typeof routes;

app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message || (err.status === 403 ? "Forbidden" : "Request failed") }, err.status);
  if (err instanceof LlmError) return c.json({ error: err.message }, 502);
  console.error(err);
  return c.json({ error: "Internal server error" }, 500);
});

export default {
  fetch: app.fetch,
  /** Cron: close sessions whose time ran out and expire stale invitations (NFR-5). */
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(closeExpiredSessions(env).then((n) => n && console.log(`closed ${n} expired session(s)`)));
    // Weekly Bank Steward run: statistics and proposals for staff to review.
    if (controller.cron === STEWARD_CRON) ctx.waitUntil(runSteward(env, "cron").then((r) => console.log(`steward: ${r.created} proposal(s)`)));
    // Proctoring retention: snapshots and raw events older than 90 days.
    ctx.waitUntil(purgeProctoringData(env).then((r) => (r.snapshots || r.events || r.clients) && console.log(`purged ${r.snapshots} snapshot(s), ${r.events} proctoring event(s), ${r.clients} client record(s)`)));
  },
} satisfies ExportedHandler<Env>;
