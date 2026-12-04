import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv, Env } from "../../env";
import type { Permission } from "../../auth/permissions";
import { loadAccess, type Principal } from "../../auth/principal";
import { admin } from "../../routes/admin";
import { scope } from "../../routes/scope";

/**
 * Who the staff assistant acts for. Re-read from D1 on every turn and every tool call (never from agent
 * state or the client): the user id comes from the Durable Object's name, which only the Worker chooses,
 * after its Better Auth check.
 */
export async function staffPrincipal(env: Env, userId: string): Promise<Principal | null> {
  const u = await env.DB.prepare("SELECT id, name, email, username, image, kind, banned FROM auth_user WHERE id = ?")
    .bind(userId)
    .first<{ id: string; name: string; email: string; username: string | null; image: string | null; kind: string; banned: number }>();
  if (!u || u.kind !== "staff" || u.banned) return null;
  const access = await loadAccess(env.DB, u.id);
  return {
    via: "session",
    user: { id: u.id, name: u.name, email: u.email, username: u.username, image: u.image, kind: "staff" },
    kind: "staff",
    roles: access.roles,
    permissions: access.permissions,
    actorId: u.id,
  };
}

export class ToolRefusal extends Error {}

/** The caller must still be staff with agents.use and every permission listed. */
export async function requireStaffPermissions(env: Env, userId: string, ...perms: Permission[]): Promise<Principal> {
  const p = await staffPrincipal(env, userId);
  if (!p) throw new ToolRefusal("Your account can no longer use the assistants.");
  for (const perm of ["agents.use" as const, ...perms]) {
    if (!p.permissions.has(perm)) throw new ToolRefusal(`You need the "${perm}" permission for this.`);
  }
  return p;
}

/**
 * Call the admin API in-process as this principal, so the assistant goes through exactly the same
 * validation, permission checks and writes as the console.
 */
export function adminRequest(env: Env, p: Principal, method: string, path: string, body?: unknown) {
  return routerRequest(env, p, admin, method, path, body);
}

/** The same for the scope API (/api/admin/scope). */
export function scopeRequest(env: Env, p: Principal, method: string, path: string, body?: unknown) {
  return routerRequest(env, p, scope, method, path, body);
}

async function routerRequest(env: Env, p: Principal, router: Hono<AppEnv>, method: string, path: string, body?: unknown) {
  const app = new Hono<AppEnv>()
    .use("*", async (c, next) => {
      c.set("principal", p);
      await next();
    })
    .route("/", router);
  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message || "Request failed" }, err.status);
    return c.json({ error: err instanceof Error ? err.message : "Request failed" }, 500);
  });
  const res = await app.request(
    path,
    { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) },
    env,
  );
  const json = (await res.json().catch(() => null)) as Record<string, any> | null;
  return { status: res.status, json };
}
