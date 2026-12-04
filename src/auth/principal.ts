import type { Context, MiddlewareHandler } from "hono";
import { csrf } from "hono/csrf";
import type { AppEnv, Env } from "../env";
import { fail, safeEqual } from "../lib/util";
import { allowedOrigins, getAuth } from "./auth";
import { ADMIN_ROLE_ID, ALL_PERMISSIONS, isPermission, type Permission } from "./permissions";

export interface PrincipalUser {
  id: string;
  name: string;
  email: string;
  username: string | null;
  image: string | null;
  kind: "staff" | "participant";
}

/** Who is calling: a signed-in user, or the ADMIN_API_KEY bearer (break-glass / automation). */
export interface Principal {
  via: "session" | "api_key";
  user: PrincipalUser | null;
  kind: "staff" | "participant";
  roles: { id: string; name: string }[];
  permissions: Set<Permission>;
  /** Id recorded in created_by columns. */
  actorId: string;
}

const API_KEY_PRINCIPAL = (): Principal => ({
  via: "api_key",
  user: null,
  kind: "staff",
  roles: [{ id: ADMIN_ROLE_ID, name: "Admin" }],
  permissions: new Set(ALL_PERMISSIONS),
  actorId: "api-key",
});

const SAFE_METHOD = /^(GET|HEAD|OPTIONS)$/;

/** Roles and effective permissions of a user. The system Admin role grants every permission. */
export async function loadAccess(db: D1Database, userId: string) {
  const { results } = await db.prepare(
    `SELECT r.id, r.name, r.is_system, rp.permission
     FROM user_roles ur JOIN roles r ON r.id = ur.role_id LEFT JOIN role_permissions rp ON rp.role_id = r.id
     WHERE ur.user_id = ? ORDER BY r.name`,
  ).bind(userId).all<{ id: string; name: string; is_system: number; permission: string | null }>();
  const roles = new Map<string, string>();
  const permissions = new Set<Permission>();
  for (const r of results) {
    roles.set(r.id, r.name);
    if (r.id === ADMIN_ROLE_ID) ALL_PERMISSIONS.forEach((p) => permissions.add(p));
    else if (r.permission && isPermission(r.permission)) permissions.add(r.permission);
  }
  return { roles: [...roles].map(([id, name]) => ({ id, name })), permissions };
}

/** Cookie-authenticated writes must come from an allowed origin (defence in depth next to SameSite=Lax). */
function assertSameOrigin(c: Context<AppEnv>) {
  if (SAFE_METHOD.test(c.req.method)) return;
  const origin = c.req.header("Origin");
  if (origin) {
    if (!allowedOrigins(c.env, c.req.url).includes(origin)) fail(403, "Cross-site request blocked");
    return;
  }
  // No Origin (non-browser clients): refuse only when the browser says the request is cross-site.
  const site = c.req.header("Sec-Fetch-Site");
  if (site === "cross-site" || site === "same-site") fail(403, "Cross-site request blocked");
}

async function resolvePrincipal(c: Context<AppEnv>): Promise<Principal | null> {
  const authz = c.req.header("Authorization");
  if (authz !== undefined) {
    const token = authz.startsWith("Bearer ") ? authz.slice(7).trim() : "";
    const expected = c.env.ADMIN_API_KEY;
    if (expected && token && safeEqual(token, expected)) return API_KEY_PRINCIPAL();
    fail(401, "Invalid or missing admin API key");
  }
  if (!c.req.header("Cookie") || !c.env.BETTER_AUTH_SECRET) return null;
  const session = await getAuth(c.env, c.req.raw).api.getSession({ headers: c.req.raw.headers });
  if (!session) return null;
  const u = session.user;
  if (u.banned) return null;
  assertSameOrigin(c);
  const kind = u.kind === "staff" ? "staff" : "participant";
  const access = kind === "staff" ? await loadAccess(c.env.DB, u.id) : { roles: [], permissions: new Set<Permission>() };
  return {
    via: "session",
    user: { id: u.id, name: u.name, email: u.email, username: u.username ?? null, image: u.image ?? null, kind },
    kind,
    roles: access.roles,
    permissions: access.permissions,
    actorId: u.id,
  };
}

/** Resolve the caller once per request (null when anonymous). */
export async function principalOf(c: Context<AppEnv>): Promise<Principal | null> {
  const known = c.get("principal");
  if (known !== undefined) return known;
  const p = await resolvePrincipal(c);
  c.set("principal", p);
  return p;
}

/** Any signed-in user (or the API key). */
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!(await principalOf(c))) fail(401, "Sign in required");
  await next();
};

/** Staff only: participants never reach staff/admin APIs. */
export const requireStaff: MiddlewareHandler<AppEnv> = async (c, next) => {
  const p = await principalOf(c);
  if (!p) fail(401, "Sign in required");
  if (p.kind !== "staff") fail(403, "This area is for staff only");
  await next();
};

/** Requires at least one of the given permissions. Use after requireStaff. */
export function requirePermission(...anyOf: Permission[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const p = await principalOf(c);
    if (!p) fail(401, "Sign in required");
    if (p.kind !== "staff") fail(403, "This area is for staff only");
    if (!anyOf.some((perm) => p.permissions.has(perm))) fail(403, `You need the "${anyOf.join('" or "')}" permission`);
    await next();
  };
}

/** The current principal inside a handler that sits behind requireUser / requireStaff. */
export function principal(c: Context<AppEnv>): Principal {
  const p = c.get("principal");
  if (!p) fail(401, "Sign in required");
  return p;
}

/** hono/csrf (Origin / Sec-Fetch-Site check for form-like bodies), applied to cookie-carrying requests. */
export function csrfForCookies(): MiddlewareHandler<AppEnv> {
  const check = csrf({ origin: (origin, c) => allowedOrigins(c.env as Env, c.req.url).includes(origin) });
  return async (c, next) => {
    if (!c.req.header("Cookie")) return next();
    try {
      return await check(c, next);
    } catch (e) {
      if (e instanceof Error && "status" in e && (e as { status: number }).status === 403 && !(e as Error).message) {
        fail(403, "Cross-site request blocked");
      }
      throw e;
    }
  };
}
