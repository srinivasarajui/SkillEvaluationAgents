import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import {
  type AccountInvitationRow, createAccountInvitation, findPendingInvitation, invitationState, presentInvitation, renewAccountInvitation,
} from "../auth/invitations";
import { ADMIN_ROLE_ID, ALL_PERMISSIONS, isPermission, PERMISSION_CATALOG, type Permission } from "../auth/permissions";
import { loadAccess, principal, requirePermission, type Principal } from "../auth/principal";
import { acceptInviteUrl, appOrigin, myTestsUrl } from "../lib/links";
import { linkMail, sendMail, type MailResult } from "../lib/mailer";
import type { TestRow } from "../lib/types";
import { fail, newId, nowIso, parseJson } from "../lib/util";
import {
  accountInviteRequest, banRequest, convertToAccountRequest, invitationListQuery, json, query, renewInviteRequest, roleCreate, roleUpdate,
  userListQuery, userRolesUpdate,
} from "../lib/validation";

// ---- Helpers ----------------------------------------------------------------------------------------
interface RoleRow {
  id: string;
  name: string;
  description: string;
  is_system: number;
  created_at: string;
  updated_at: string;
}

interface UserRow {
  id: string;
  name: string;
  email: string;
  username: string | null;
  kind: "staff" | "participant";
  banned: number;
  banReason: string | null;
  createdAt: string;
  roles_json: string;
  providers: string | null;
}

export interface PersonRow {
  id: string;
  name: string;
  email: string;
  kind: "candidate" | "employee";
  user_id: string | null;
}

const USER_SELECT = `
  SELECT u.id, u.name, u.email, u.username, u.kind, u.banned, u.banReason, u.createdAt,
    (SELECT json_group_array(json_object('id', r.id, 'name', r.name)) FROM user_roles ur JOIN roles r ON r.id = ur.role_id
      WHERE ur.user_id = u.id) AS roles_json,
    (SELECT group_concat(a.providerId) FROM auth_account a WHERE a.userId = u.id) AS providers
  FROM auth_user u`;

function presentUser(u: UserRow) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    username: u.username,
    kind: u.kind,
    banned: !!u.banned,
    ban_reason: u.banReason,
    created_at: u.createdAt,
    roles: parseJson<{ id: string; name: string }[]>(u.roles_json, []),
    /** "credential" = username + password; otherwise the SSO provider ids. */
    sign_in_methods: u.providers ? u.providers.split(",") : [],
  };
}

async function getUser(db: D1Database, id: string): Promise<UserRow> {
  const u = await db.prepare(`${USER_SELECT} WHERE u.id = ?`).bind(id).first<UserRow>();
  if (!u) fail(404, "User not found");
  return u;
}

/** Permissions granted by each of the given roles (Admin = all). Unknown ids are reported. */
async function rolePermissions(db: D1Database, roleIds: string[]) {
  const ids = [...new Set(roleIds)];
  const out = new Map<string, { name: string; permissions: Set<Permission> }>();
  if (!ids.length) return out;
  const { results } = await db.prepare(
    `SELECT r.id, r.name, rp.permission FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id
     WHERE r.id IN (${ids.map(() => "?").join(",")})`,
  ).bind(...ids).all<{ id: string; name: string; permission: string | null }>();
  for (const r of results) {
    const entry = out.get(r.id) ?? { name: r.name, permissions: new Set<Permission>() };
    if (r.id === ADMIN_ROLE_ID) ALL_PERMISSIONS.forEach((p) => entry.permissions.add(p));
    else if (r.permission && isPermission(r.permission)) entry.permissions.add(r.permission);
    out.set(r.id, entry);
  }
  const unknown = ids.filter((id) => !out.has(id));
  if (unknown.length) fail(422, `Unknown role: ${unknown.join(", ")}`);
  return out;
}

/** No escalation: you can only grant, remove or edit permissions you hold yourself. */
function assertHolds(p: Principal, perms: Iterable<Permission>, action: string) {
  const missing = [...perms].filter((perm) => !p.permissions.has(perm));
  if (missing.length) fail(403, `You can't ${action}: it involves permissions you don't have (${missing.join(", ")})`);
}

/** You can only manage users whose permissions are a subset of yours (so non-admins can't touch admins). */
async function assertCanManageUser(c: { env: Env }, p: Principal, target: UserRow, action: string) {
  if (p.user?.id === target.id && (action === "suspend" || action === "delete")) fail(409, `You can't ${action} your own account`);
  const { permissions } = await loadAccess(c.env.DB, target.id);
  assertHolds(p, permissions, `${action} this user`);
}

/** Active (not suspended) holders of the Admin role, other than `exceptUserId`. */
const OTHER_ACTIVE_ADMIN = `EXISTS (SELECT 1 FROM user_roles ur JOIN auth_user au ON au.id = ur.user_id
  WHERE ur.role_id = '${ADMIN_ROLE_ID}' AND au.banned = 0 AND ur.user_id != ?1)`;
const HOLDS_ADMIN = `EXISTS (SELECT 1 FROM user_roles WHERE user_id = ?1 AND role_id = '${ADMIN_ROLE_ID}')`;
const LAST_ADMIN = "This is the last active Admin; make someone else an Admin first";

async function presentRole(db: D1Database, r: RoleRow) {
  const [perms, users] = await Promise.all([
    db.prepare("SELECT permission FROM role_permissions WHERE role_id = ? ORDER BY permission").bind(r.id).all<{ permission: string }>(),
    db.prepare("SELECT COUNT(*) AS n FROM user_roles WHERE role_id = ?").bind(r.id).first<{ n: number }>(),
  ]);
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    is_system: !!r.is_system,
    permissions: r.id === ADMIN_ROLE_ID ? [...ALL_PERMISSIONS] : perms.results.map((x) => x.permission).filter(isPermission),
    user_count: users?.n ?? 0,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

async function getRole(db: D1Database, id: string): Promise<RoleRow> {
  const r = await db.prepare("SELECT * FROM roles WHERE id = ?").bind(id).first<RoleRow>();
  if (!r) fail(404, "Role not found");
  return r;
}

function checkPermissionIds(perms: string[]): Permission[] {
  const unknown = perms.filter((p) => !isPermission(p));
  if (unknown.length) fail(422, `Unknown permission: ${unknown.join(", ")}`);
  return [...new Set(perms)] as Permission[];
}

const invitePermission = (kind: "staff" | "participant"): Permission => (kind === "staff" ? "users.manage" : "invitations.manage");

/**
 * Everything needed to issue (create, renew or revoke) this invitation: the permission for its kind and,
 * for staff invitations, the permissions of every role it grants. Callers who could not have created an
 * invitation must never get its link or be able to withdraw it.
 */
async function assertCanIssue(db: D1Database, p: Principal, inv: Pick<AccountInvitationRow, "kind" | "role_ids_json">, action: string) {
  const perm = invitePermission(inv.kind);
  if (!p.permissions.has(perm)) fail(403, `You need the "${perm}" permission`);
  if (inv.kind !== "staff") return;
  const roleIds = parseJson<string[]>(inv.role_ids_json, []);
  if (!roleIds.length) return;
  const { results } = await db.prepare(
    `SELECT r.id, rp.permission FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id
     WHERE r.id IN (${roleIds.map(() => "?").join(",")})`,
  ).bind(...roleIds).all<{ id: string; permission: string | null }>();
  const perms = new Set<Permission>();
  for (const r of results) {
    if (r.id === ADMIN_ROLE_ID) ALL_PERMISSIONS.forEach((x) => perms.add(x));
    else if (r.permission && isPermission(r.permission)) perms.add(r.permission);
  }
  assertHolds(p, perms, action);
}

/**
 * An email has at most one pending invitation, so issuing a new one (or renewing an old one) withdraws
 * the others. Refuse when the caller could not have issued one of those (e.g. an invitations.manage-only
 * user replacing a pending staff invitation).
 */
async function assertMayReplacePending(db: D1Database, p: Principal, email: string, exceptId: string | null) {
  const { results } = await db.prepare(
    `SELECT * FROM account_invitations WHERE email = ? AND accepted_at IS NULL AND revoked_at IS NULL AND id != ?`,
  ).bind(email.trim().toLowerCase(), exceptId ?? "").all<AccountInvitationRow>();
  for (const other of results) {
    if (invitationState(other) !== "pending") continue;
    try {
      await assertCanIssue(db, p, other, "replace it");
    } catch {
      fail(409, `This email already has a pending ${other.kind} invitation that you can't replace`);
    }
  }
}

/** Union of the permissions of everyone holding `roleId` (so a role edit can't demote someone with more access than you). */
async function holdersPermissions(db: D1Database, roleId: string): Promise<Set<Permission>> {
  const { results } = await db.prepare(
    `SELECT DISTINCT ur2.role_id, rp.permission FROM user_roles ur
       JOIN user_roles ur2 ON ur2.user_id = ur.user_id
       LEFT JOIN role_permissions rp ON rp.role_id = ur2.role_id
     WHERE ur.role_id = ?`,
  ).bind(roleId).all<{ role_id: string; permission: string | null }>();
  const perms = new Set<Permission>();
  for (const r of results) {
    if (r.role_id === ADMIN_ROLE_ID) ALL_PERMISSIONS.forEach((x) => perms.add(x));
    else if (r.permission && isPermission(r.permission)) perms.add(r.permission);
  }
  return perms;
}

async function getInvitation(db: D1Database, id: string): Promise<AccountInvitationRow> {
  const r = await db.prepare("SELECT * FROM account_invitations WHERE id = ?").bind(id).first<AccountInvitationRow>();
  if (!r) fail(404, "Invitation not found");
  return r;
}

async function emailAccountInvite(env: Env, inv: AccountInvitationRow, url: string, test?: TestRow): Promise<MailResult> {
  const intro = inv.kind === "staff"
    ? "You have been invited to join the Ardhamaindha? admin console."
    : test
      ? `You have been invited to take "${test.title}". Create your account to find it under My tests.`
      : "An account has been created for you so you can take tests and keep your results in one place.";
  return sendMail(env, linkMail(inv.email, inv.kind === "staff" ? "Your invitation to Ardhamaindha?" : "Create your Ardhamaindha? account",
    intro, "Accept the invitation", url, `This link works until ${inv.expires_at.slice(0, 10)} and can be used once.`));
}

export const PENDING_STAFF =
  "This email has a pending staff invitation. Send a private link instead; once they accept, their tests also appear under My tests.";

/**
 * True when giving this person an account would run into a pending staff invitation (checked before any
 * test session is created, so a refused invitation leaves nothing behind).
 */
export async function hasPendingStaffInvitation(db: D1Database, person: PersonRow): Promise<boolean> {
  if (person.user_id) return false;
  if (await db.prepare("SELECT 1 FROM auth_user WHERE email = ?").bind(person.email).first()) return false;
  return (await findPendingInvitation(db, person.email))?.kind === "staff";
}

/**
 * Make sure a test taker can reach their tests from an account: link an existing account with the same
 * email, or (re)issue an account invitation. Optionally email them.
 */
export async function ensureParticipantAccount(
  env: Env,
  person: PersonRow,
  origin: string,
  actorId: string,
  opts: { notify: boolean; test?: TestRow; days?: number },
): Promise<{ status: "has_account" | "invited"; invitation_id: string | null; accept_url: string | null; email: MailResult | null }> {
  let userId = person.user_id;
  if (!userId) {
    const existing = await env.DB.prepare("SELECT id FROM auth_user WHERE email = ?").bind(person.email).first<{ id: string }>();
    if (existing) {
      await env.DB.prepare("UPDATE people SET user_id = ? WHERE id = ? AND user_id IS NULL").bind(existing.id, person.id).run();
      userId = existing.id;
    }
  }
  if (userId) {
    await env.DB.prepare("UPDATE sessions SET delivery = 'account' WHERE person_id = ? AND status IN ('invited', 'in_progress')").bind(person.id).run();
    const email = opts.notify && opts.test
      ? await sendMail(env, linkMail(person.email, `New test: ${opts.test.title}`,
        `"${opts.test.title}" is waiting for you under My tests. Sign in to start it.`, "Open My tests", myTestsUrl(origin)))
      : null;
    return { status: "has_account", invitation_id: null, accept_url: null, email };
  }
  const pending = await findPendingInvitation(env.DB, person.email);
  // Never renew (and hand out the link of) a staff invitation from the test-taker flow.
  if (pending?.kind === "staff") fail(409, PENDING_STAFF);
  const { row, token } = pending
    ? await renewAccountInvitation(env, pending, opts.days)
    : await createAccountInvitation(env, { email: person.email, name: person.name, kind: "participant", personId: person.id, createdBy: actorId, days: opts.days });
  const url = acceptInviteUrl(origin, token);
  const email = opts.notify ? await emailAccountInvite(env, row, url, opts.test) : null;
  return { status: "invited", invitation_id: row.id, accept_url: url, email };
}

// ---- Routes -------------------------------------------------------------------------------------------
export const access = new Hono<AppEnv>()
  // ---- Permission catalog & roles -----------------------------------------------------------------------
  .get("/permissions", requirePermission("roles.manage", "users.manage"), (c) =>
    c.json({ permissions: PERMISSION_CATALOG.map((p) => ({ ...p })) }))

  .get("/roles", requirePermission("roles.manage", "users.manage"), async (c) => {
    const { results } = await c.env.DB.prepare("SELECT * FROM roles ORDER BY is_system DESC, name").all<RoleRow>();
    return c.json({ roles: await Promise.all(results.map((r) => presentRole(c.env.DB, r))) });
  })

  .post("/roles", requirePermission("roles.manage"), json(roleCreate), async (c) => {
    const input = c.req.valid("json");
    const perms = checkPermissionIds(input.permissions);
    assertHolds(principal(c), perms, "create this role");
    const clash = await c.env.DB.prepare("SELECT id FROM roles WHERE name = ? COLLATE NOCASE").bind(input.name).first();
    if (clash) fail(409, `A role named "${input.name}" already exists`);
    const id = newId("role");
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO roles (id, name, description) VALUES (?, ?, ?)").bind(id, input.name, input.description),
      ...perms.map((p) => c.env.DB.prepare("INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)").bind(id, p)),
    ]);
    return c.json({ role: await presentRole(c.env.DB, await getRole(c.env.DB, id)) }, 201);
  })

  .get("/roles/:id", requirePermission("roles.manage", "users.manage"), async (c) =>
    c.json({ role: await presentRole(c.env.DB, await getRole(c.env.DB, c.req.param("id"))) }))

  .patch("/roles/:id", requirePermission("roles.manage"), json(roleUpdate), async (c) => {
    const role = await getRole(c.env.DB, c.req.param("id"));
    if (role.is_system) fail(409, "The Admin role can't be changed");
    const input = c.req.valid("json");
    const p = principal(c);
    const current = (await rolePermissions(c.env.DB, [role.id])).get(role.id)!.permissions;
    assertHolds(p, current, "edit this role");
    const perms = input.permissions ? checkPermissionIds(input.permissions) : null;
    if (perms) {
      assertHolds(p, perms, "give this role those permissions");
      assertHolds(p, await holdersPermissions(c.env.DB, role.id), "change the permissions of a role held by people with more access than you");
    }
    if (input.name && input.name.toLowerCase() !== role.name.toLowerCase()) {
      const clash = await c.env.DB.prepare("SELECT id FROM roles WHERE name = ? COLLATE NOCASE AND id != ?").bind(input.name, role.id).first();
      if (clash) fail(409, `A role named "${input.name}" already exists`);
    }
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE roles SET name = ?, description = ?, updated_at = ? WHERE id = ?")
        .bind(input.name ?? role.name, input.description ?? role.description, nowIso(), role.id),
      ...(perms
        ? [
            c.env.DB.prepare("DELETE FROM role_permissions WHERE role_id = ?").bind(role.id),
            ...perms.map((perm) => c.env.DB.prepare("INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)").bind(role.id, perm)),
          ]
        : []),
    ]);
    return c.json({ role: await presentRole(c.env.DB, await getRole(c.env.DB, role.id)) });
  })

  /** Deleting a role removes it from everyone who holds it. */
  .delete("/roles/:id", requirePermission("roles.manage"), async (c) => {
    const role = await getRole(c.env.DB, c.req.param("id"));
    if (role.is_system) fail(409, "The Admin role can't be deleted");
    const current = (await rolePermissions(c.env.DB, [role.id])).get(role.id)!.permissions;
    assertHolds(principal(c), current, "delete this role");
    assertHolds(principal(c), await holdersPermissions(c.env.DB, role.id), "delete a role held by people with more access than you");
    await c.env.DB.prepare("DELETE FROM roles WHERE id = ? AND is_system = 0").bind(role.id).run();
    return c.body(null, 204);
  })

  // ---- Users ------------------------------------------------------------------------------------------
  .get("/users", requirePermission("users.manage"), query(userListQuery), async (c) => {
    const q = c.req.valid("query");
    const like = q.q?.trim() ? `%${q.q.trim().replace(/[%_\\]/g, (m) => `\\${m}`)}%` : null;
    const { results } = await c.env.DB.prepare(
      `${USER_SELECT}
       WHERE (?1 IS NULL OR u.kind = ?1)
         AND (?2 IS NULL OR u.name LIKE ?2 ESCAPE '\\' OR u.email LIKE ?2 ESCAPE '\\' OR u.username LIKE ?2 ESCAPE '\\')
       ORDER BY u.createdAt DESC LIMIT 500`,
    ).bind(q.kind ?? null, like).all<UserRow>();
    return c.json({ users: results.map(presentUser) });
  })

  .get("/users/:id", requirePermission("users.manage"), async (c) => c.json({ user: presentUser(await getUser(c.env.DB, c.req.param("id"))) }))

  /** Replace a staff user's roles. Never removes the Admin role from the last active Admin. */
  .put("/users/:id/roles", requirePermission("users.manage"), json(userRolesUpdate), async (c) => {
    const db = c.env.DB;
    const p = principal(c);
    const target = await getUser(db, c.req.param("id"));
    if (target.kind !== "staff") fail(409, "Only staff users can hold roles");
    await assertCanManageUser(c, p, target, "change roles of");
    const wanted = [...new Set(c.req.valid("json").role_ids)];
    const current = parseJson<{ id: string }[]>(target.roles_json, []).map((r) => r.id);
    const toAdd = wanted.filter((r) => !current.includes(r));
    const toRemove = current.filter((r) => !wanted.includes(r));
    const perms = await rolePermissions(db, [...toAdd, ...toRemove]);
    for (const [, r] of perms) assertHolds(p, r.permissions, `change the "${r.name}" role`);
    if (toRemove.includes(ADMIN_ROLE_ID)) {
      // Atomic guard: only removes Admin when another active Admin remains.
      const res = await db.prepare(`DELETE FROM user_roles WHERE user_id = ?1 AND role_id = '${ADMIN_ROLE_ID}' AND ${OTHER_ACTIVE_ADMIN}`)
        .bind(target.id).run();
      if (!res.meta.changes) fail(409, LAST_ADMIN);
    }
    const stmts = [
      ...toRemove.filter((r) => r !== ADMIN_ROLE_ID).map((r) => db.prepare("DELETE FROM user_roles WHERE user_id = ? AND role_id = ?").bind(target.id, r)),
      ...toAdd.map((r) => db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)").bind(target.id, r)),
    ];
    if (stmts.length) await db.batch(stmts);
    return c.json({ user: presentUser(await getUser(db, target.id)) });
  })

  /** Suspend a user: signs them out everywhere and blocks sign-in. */
  .post("/users/:id/ban", requirePermission("users.manage"), json(banRequest), async (c) => {
    const db = c.env.DB;
    const target = await getUser(db, c.req.param("id"));
    await assertCanManageUser(c, principal(c), target, "suspend");
    const res = await db.prepare(
      `UPDATE auth_user SET banned = 1, banReason = ?2, updatedAt = ?3 WHERE id = ?1 AND (NOT ${HOLDS_ADMIN} OR ${OTHER_ACTIVE_ADMIN})`,
    ).bind(target.id, c.req.valid("json").reason ?? null, nowIso()).run();
    if (!res.meta.changes) fail(409, LAST_ADMIN);
    await db.prepare("DELETE FROM auth_session WHERE userId = ?").bind(target.id).run();
    return c.json({ user: presentUser(await getUser(db, target.id)) });
  })

  .post("/users/:id/unban", requirePermission("users.manage"), async (c) => {
    const db = c.env.DB;
    const target = await getUser(db, c.req.param("id"));
    await assertCanManageUser(c, principal(c), target, "reinstate");
    await db.prepare("UPDATE auth_user SET banned = 0, banReason = NULL, updatedAt = ? WHERE id = ?").bind(nowIso(), target.id).run();
    return c.json({ user: presentUser(await getUser(db, target.id)) });
  })

  /** Delete a user account. Their test results stay (the test-taker record is unlinked, not deleted). */
  .delete("/users/:id", requirePermission("users.manage"), async (c) => {
    const db = c.env.DB;
    const target = await getUser(db, c.req.param("id"));
    await assertCanManageUser(c, principal(c), target, "delete");
    const res = await db.prepare(`DELETE FROM auth_user WHERE id = ?1 AND (NOT ${HOLDS_ADMIN} OR ${OTHER_ACTIVE_ADMIN})`).bind(target.id).run();
    if (!res.meta.changes) fail(409, LAST_ADMIN);
    return c.body(null, 204);
  })

  // ---- Account invitations (staff and participants) ----------------------------------------------------
  .get("/invitations", requirePermission("users.manage", "invitations.manage"), query(invitationListQuery), async (c) => {
    const p = principal(c);
    const q = c.req.valid("query");
    const kinds = (["staff", "participant"] as const).filter((k) => p.permissions.has(invitePermission(k)) && (!q.kind || q.kind === k));
    if (!kinds.length) return c.json({ invitations: [] });
    const { results } = await c.env.DB.prepare(
      `SELECT * FROM account_invitations WHERE kind IN (${kinds.map(() => "?").join(",")}) ORDER BY created_at DESC LIMIT 500`,
    ).bind(...kinds).all<AccountInvitationRow>();
    const now = Date.now();
    return c.json({
      invitations: results.filter((r) => q.state === "all" || invitationState(r, now) === q.state).map(presentInvitation),
    });
  })

  /** Invite someone to create an account. The accept URL is always returned (and emailed when notify is on). */
  .post("/invitations", requirePermission("users.manage", "invitations.manage"), json(accountInviteRequest), async (c) => {
    const db = c.env.DB;
    const p = principal(c);
    const input = c.req.valid("json");
    const perm = invitePermission(input.kind);
    if (!p.permissions.has(perm)) fail(403, `You need the "${perm}" permission`);
    if (await db.prepare("SELECT id FROM auth_user WHERE email = ?").bind(input.email).first()) {
      fail(409, "An account with this email already exists");
    }
    await assertMayReplacePending(db, p, input.email, null);
    let personId: string | null = null;
    let roleIds: string[] = [];
    if (input.kind === "staff") {
      const perms = await rolePermissions(db, input.role_ids);
      for (const [, r] of perms) assertHolds(p, r.permissions, `grant the "${r.name}" role`);
      roleIds = [...perms.keys()];
    } else {
      if (input.role_ids.length) fail(422, "role_ids: only staff invitations carry roles");
      await db.prepare(
        "INSERT INTO people (id, name, email, kind) VALUES (?, ?, ?, 'employee') ON CONFLICT(email) DO NOTHING",
      ).bind(newId("pp"), input.name || input.email.split("@")[0]!, input.email).run();
      personId = (await db.prepare("SELECT id FROM people WHERE email = ?").bind(input.email).first<{ id: string }>())!.id;
    }
    const { row, token } = await createAccountInvitation(c.env, {
      email: input.email, name: input.name, kind: input.kind, roleIds, personId, createdBy: p.actorId, days: input.expires_in_days,
    });
    const url = acceptInviteUrl(appOrigin(c.env, c.req.url), token);
    const email = input.notify ? await emailAccountInvite(c.env, row, url) : null;
    return c.json({ invitation: presentInvitation(row), accept_url: url, email }, 201);
  })

  .post("/invitations/:id/revoke", requirePermission("users.manage", "invitations.manage"), async (c) => {
    const inv = await getInvitation(c.env.DB, c.req.param("id"));
    await assertCanIssue(c.env.DB, principal(c), inv, "revoke this invitation");
    const state = invitationState(inv);
    if (state !== "pending" && state !== "expired") fail(409, `This invitation is already ${state}`);
    await c.env.DB.prepare("UPDATE account_invitations SET revoked_at = ? WHERE id = ? AND accepted_at IS NULL").bind(nowIso(), inv.id).run();
    return c.json({ invitation: presentInvitation(await getInvitation(c.env.DB, inv.id)) });
  })

  /** New link (and expiry) for a pending or expired invitation; the previous link stops working. */
  .post("/invitations/:id/renew", requirePermission("users.manage", "invitations.manage"), json(renewInviteRequest), async (c) => {
    const p = principal(c);
    const inv = await getInvitation(c.env.DB, c.req.param("id"));
    await assertCanIssue(c.env.DB, p, inv, "renew this invitation");
    const state = invitationState(inv);
    if (state !== "pending" && state !== "expired") fail(409, `This invitation is already ${state}`);
    await assertMayReplacePending(c.env.DB, p, inv.email, inv.id);
    if (await c.env.DB.prepare("SELECT id FROM auth_user WHERE email = ?").bind(inv.email).first()) fail(409, "An account with this email already exists");
    const input = c.req.valid("json");
    const { row, token } = await renewAccountInvitation(c.env, inv, input.expires_in_days);
    const url = acceptInviteUrl(appOrigin(c.env, c.req.url), token);
    const email = input.notify ? await emailAccountInvite(c.env, row, url) : null;
    return c.json({ invitation: presentInvitation(row), accept_url: url, email });
  })

  // ---- Test takers (people) -------------------------------------------------------------------------------
  .get("/people", requirePermission("invitations.manage", "sessions.view"), query(userListQuery.pick({ q: true })), async (c) => {
    const q = c.req.valid("query").q?.trim();
    const like = q ? `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%` : null;
    const { results } = await c.env.DB.prepare(
      `SELECT p.id, p.name, p.email, p.kind, p.created_at, (p.user_id IS NOT NULL) AS has_account,
         (SELECT COUNT(*) FROM sessions s WHERE s.person_id = p.id) AS sessions
       FROM people p WHERE (?1 IS NULL OR p.name LIKE ?1 ESCAPE '\\' OR p.email LIKE ?1 ESCAPE '\\')
       ORDER BY p.created_at DESC LIMIT 500`,
    ).bind(like).all();
    return c.json({ people: results });
  })

  /** Convert a link-only test taker into an account holder: their tests then appear under My tests. */
  .post("/people/:id/account", requirePermission("invitations.manage"), json(convertToAccountRequest), async (c) => {
    const person = await c.env.DB.prepare("SELECT id, name, email, kind, user_id FROM people WHERE id = ?").bind(c.req.param("id")).first<PersonRow>();
    if (!person) fail(404, "Person not found");
    if (person.user_id) fail(409, "This person already has an account");
    if (await hasPendingStaffInvitation(c.env.DB, person)) fail(409, PENDING_STAFF);
    const input = c.req.valid("json");
    const r = await ensureParticipantAccount(c.env, person, appOrigin(c.env, c.req.url), principal(c).actorId, { notify: input.notify, days: input.expires_in_days });
    return c.json({ person_id: person.id, status: r.status, invitation_id: r.invitation_id, accept_url: r.accept_url, email: r.email }, r.status === "invited" ? 201 : 200);
  });
