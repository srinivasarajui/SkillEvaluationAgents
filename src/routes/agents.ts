import { Hono } from "hono";
import type { AppEnv } from "../env";
import { requirePermission } from "../auth/principal";

/**
 * Staff assistants API (WP E), mounted at /api/agents. Threads are StaffAgent Durable Objects named
 * "<userId>:<threadId>" (getAgentByName(env.STAFF_AGENT, name)); requests reach them only through here,
 * after the Better Auth session check and the `agents.use` permission. Never expose the SDK's default
 * /agents/... routes.
 */
export const agents = new Hono<AppEnv>()
  /** Placeholder so the mount and permission are testable; replace freely. */
  .get("/status", requirePermission("agents.use"), (c) => c.json({ feature: "agents", ready: false }));
