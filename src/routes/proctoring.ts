import { Hono } from "hono";
import type { AppEnv } from "../env";
import { requirePermission } from "../auth/principal";

/**
 * Proctoring API (WP B), mounted at /api/proctoring.
 *
 * Planned layout:
 *  - Test taker, by session link token (no sign-in):  /api/proctoring/session/:token/...
 *    (consent, events, heartbeat/lease, snapshot upload URL). Never blocks, never changes a score.
 *  - Staff, `proctoring.view`:                       /api/proctoring/sessions/:id/...
 *    (integrity summary, timeline, signed snapshot URLs, mark reviewed).
 */
export const proctoring = new Hono<AppEnv>()
  /** Placeholder so the mount and permission are testable; replace freely. */
  .get("/status", requirePermission("proctoring.view"), (c) => c.json({ feature: "proctoring", ready: false }));
