import { getAgentByName } from "agents";
import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { allowedOrigins } from "../auth/auth";
import { principal, requirePermission } from "../auth/principal";
import { STAFF_USER_HEADER } from "../agents/staff/agent";
import { agentName, isStaffMode, MODE_LABELS, MODE_PERMISSION, STAFF_MODES } from "../agents/staff/modes";
import { fail } from "../lib/util";

/**
 * Staff assistants API (WP E), mounted at /api/agents. Each staff user has one StaffAgent Durable Object
 * per mode, named "<userId>:<mode>". Requests reach it only through here, after the Better Auth session
 * check and the `agents.use` permission; the Worker sets the user id header the agent checks. The SDK's
 * default /agents/... routes are never exposed (no routeAgentRequest).
 */
async function forward(c: Context<AppEnv>) {
  const p = principal(c);
  if (!p.user) fail(403, "Sign in to use the assistants");
  const mode = c.req.param("mode") ?? "";
  if (!isStaffMode(mode)) fail(404, "Unknown assistant");
  // Browsers send Origin on WebSocket upgrades: refuse cross-site sockets (cookies ride along on them).
  const origin = c.req.header("Origin");
  if (origin && !allowedOrigins(c.env, c.req.url).includes(origin)) fail(403, "Cross-site request blocked");
  const headers = new Headers(c.req.raw.headers);
  headers.set(STAFF_USER_HEADER, p.user.id);
  const agent = await getAgentByName(c.env.STAFF_AGENT, agentName(p.user.id, mode));
  return agent.fetch(new Request(c.req.raw, { headers }));
}

export const agents = new Hono<AppEnv>()
  /** Placeholder so the mount and permission are testable. */
  .get("/status", requirePermission("agents.use"), (c) => c.json({ feature: "agents", ready: false }))

  /** The modes this user can use, and their threads. */
  .get("/modes", requirePermission("agents.use"), async (c) => {
    const p = principal(c);
    const { results } = p.user
      ? await c.env.DB.prepare(
          "SELECT id, persona, test_id, last_active_at FROM agent_threads WHERE user_id = ? ORDER BY last_active_at DESC",
        ).bind(p.user.id).all<{ id: string; persona: string; test_id: string | null; last_active_at: string }>()
      : { results: [] };
    return c.json({
      modes: STAFF_MODES.map((m) => {
        const thread = results.find((t) => t.persona === m);
        return {
          id: m,
          label: MODE_LABELS[m],
          permission: MODE_PERMISSION[m],
          allowed: p.permissions.has(MODE_PERMISSION[m]),
          last_active_at: thread?.last_active_at ?? null,
          test_id: thread?.test_id ?? null,
        };
      }),
    });
  })

  /** Progress of a build the Question Author started (bank_builds is the only source of progress). */
  .get("/builds/:id", requirePermission("agents.use"), async (c) => {
    const p = principal(c);
    const b = await c.env.DB.prepare(
      "SELECT id, requested_by, status, total, made, rejected, batches, batches_done, error, created_at, finished_at FROM bank_builds WHERE id = ?",
    ).bind(c.req.param("id")).first<{ requested_by: string } & Record<string, unknown>>();
    if (!b || (b.requested_by !== p.actorId && !p.permissions.has("questions.manage") && !p.permissions.has("questions.review"))) {
      fail(404, "Build not found");
    }
    const { requested_by: _by, ...build } = b;
    return c.json({ build });
  })

  /** The chat itself: WebSocket (useAgentChat) and the agent's HTTP endpoints (e.g. get-messages). */
  .all("/staff/:mode", requirePermission("agents.use"), forward)
  .all("/staff/:mode/*", requirePermission("agents.use"), forward);
