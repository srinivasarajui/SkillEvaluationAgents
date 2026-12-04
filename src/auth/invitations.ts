import { APIError } from "better-auth/api";
import type { Env } from "../env";
import { addMs, newId, newToken, nowIso, parseJson, sha256Hex } from "../lib/util";

export type AccountKind = "staff" | "participant";
export type InvitationState = "pending" | "accepted" | "revoked" | "expired";

export interface AccountInvitationRow {
  id: string;
  token_hash: string;
  email: string;
  name: string;
  kind: AccountKind;
  role_ids_json: string;
  person_id: string | null;
  expires_at: string;
  accepted_at: string | null;
  accepted_user_id: string | null;
  revoked_at: string | null;
  created_by: string | null;
  created_at: string;
}

export function invitationState(row: AccountInvitationRow, now = Date.now()): InvitationState {
  if (row.accepted_at) return "accepted";
  if (row.revoked_at) return "revoked";
  if (Date.parse(row.expires_at) <= now) return "expired";
  return "pending";
}

/** Admin-safe view: never includes the token hash. */
export function presentInvitation(row: AccountInvitationRow) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    kind: row.kind,
    role_ids: parseJson<string[]>(row.role_ids_json, []),
    person_id: row.person_id,
    state: invitationState(row),
    expires_at: row.expires_at,
    accepted_at: row.accepted_at,
    accepted_user_id: row.accepted_user_id,
    revoked_at: row.revoked_at,
    created_by: row.created_by,
    created_at: row.created_at,
  };
}

export const inviteTtlDays = (env: Env) => Number(env.INVITE_TTL_DAYS) || 7;

export async function findPendingInvitation(db: D1Database, email: string): Promise<AccountInvitationRow | null> {
  return db.prepare(
    `SELECT * FROM account_invitations
     WHERE email = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?
     ORDER BY created_at DESC LIMIT 1`,
  ).bind(email.trim().toLowerCase(), nowIso()).first<AccountInvitationRow>();
}

export async function findInvitationByToken(db: D1Database, token: string): Promise<AccountInvitationRow | null> {
  if (!token || token.length < 20 || token.length > 100) return null;
  return db.prepare("SELECT * FROM account_invitations WHERE token_hash = ?").bind(await sha256Hex(token)).first<AccountInvitationRow>();
}

/**
 * Create an account invitation. Any earlier pending invitation for the same email is revoked, so an
 * email has at most one pending invitation (SSO sign-up matches invitations by email).
 */
export async function createAccountInvitation(
  env: Env,
  input: { email: string; name: string; kind: AccountKind; roleIds?: string[]; personId?: string | null; createdBy: string; days?: number },
): Promise<{ row: AccountInvitationRow; token: string }> {
  const email = input.email.trim().toLowerCase();
  const token = newToken();
  const id = newId("ai");
  const now = nowIso();
  const expires = addMs(now, (input.days ?? inviteTtlDays(env)) * 86_400_000);
  await env.DB.batch([
    env.DB.prepare("UPDATE account_invitations SET revoked_at = ? WHERE email = ? AND accepted_at IS NULL AND revoked_at IS NULL")
      .bind(now, email),
    env.DB.prepare(
      `INSERT INTO account_invitations (id, token_hash, email, name, kind, role_ids_json, person_id, expires_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, await sha256Hex(token), email, input.name, input.kind, JSON.stringify([...new Set(input.roleIds ?? [])]),
      input.personId ?? null, expires, input.createdBy, now),
  ]);
  const row = await env.DB.prepare("SELECT * FROM account_invitations WHERE id = ?").bind(id).first<AccountInvitationRow>();
  return { row: row!, token };
}

/**
 * Issue a fresh token (and expiry) for a pending or expired invitation; the old link stops working.
 * Other open invitations for the same email are revoked, so the email keeps at most one pending
 * invitation and account creation applies exactly this one.
 */
export async function renewAccountInvitation(env: Env, row: AccountInvitationRow, days?: number) {
  const token = newToken();
  const now = nowIso();
  const expires = addMs(now, (days ?? inviteTtlDays(env)) * 86_400_000);
  await env.DB.batch([
    env.DB.prepare("UPDATE account_invitations SET revoked_at = ? WHERE email = ? AND id != ? AND accepted_at IS NULL AND revoked_at IS NULL")
      .bind(now, row.email, row.id),
    env.DB.prepare("UPDATE account_invitations SET token_hash = ?, expires_at = ? WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL")
      .bind(await sha256Hex(token), expires, row.id),
  ]);
  const updated = await env.DB.prepare("SELECT * FROM account_invitations WHERE id = ?").bind(row.id).first<AccountInvitationRow>();
  return { row: updated!, token };
}

const OAUTH_CALLBACK = /^\/(oauth2\/)?callback(\/|$)/;

/**
 * Invite-only gate for every account creation (Better Auth `databaseHooks.user.create.before`).
 * - Calls from our own code (no endpoint path) and OAuth callbacks are the only ways in; any other
 *   Better Auth endpoint that tries to create a user (e.g. sign-up) is refused.
 * - There must be a pending invitation for exactly this email.
 * - The email must be verified: by the identity provider (SSO), or because the invitation link was
 *   addressed to it (our accept endpoint sets emailVerified). Checked regardless of the endpoint path,
 *   so it holds even if the endpoint context is unavailable.
 */
export async function admitNewUser(
  db: D1Database,
  user: { email?: string | null; emailVerified?: boolean | null },
  path: string | undefined,
): Promise<AccountInvitationRow> {
  const external = typeof path === "string" && path.length > 0;
  if (external && !OAUTH_CALLBACK.test(path)) {
    throw new APIError("FORBIDDEN", { code: "INVITE_ONLY", message: "Accounts are created by invitation only" });
  }
  const email = (user.email ?? "").trim().toLowerCase();
  const inv = email ? await findPendingInvitation(db, email) : null;
  if (!inv) throw new APIError("FORBIDDEN", { code: "NOT_INVITED", message: "There is no pending invitation for this email address" });
  if (user.emailVerified !== true) {
    throw new APIError("FORBIDDEN", { code: "EMAIL_NOT_VERIFIED", message: "This email address has not been verified by your sign-in provider" });
  }
  return inv;
}

/**
 * Apply the pending invitation for a newly created user (Better Auth `databaseHooks.user.create.after`):
 * mark it accepted, grant staff roles, and link the test-taker record(s) for this email.
 */
export async function applyInvitation(db: D1Database, user: { id: string; email: string }): Promise<void> {
  const inv = await findPendingInvitation(db, user.email);
  if (!inv) return;
  const now = nowIso();
  await db.batch([
    db.prepare("UPDATE account_invitations SET accepted_at = ?, accepted_user_id = ? WHERE id = ? AND accepted_at IS NULL").bind(now, user.id, inv.id),
    db.prepare(
      `INSERT OR IGNORE INTO user_roles (user_id, role_id)
       SELECT ?1, r.id FROM roles r WHERE ?3 = 'staff' AND r.id IN (SELECT value FROM json_each(?2))`,
    ).bind(user.id, inv.role_ids_json, inv.kind),
    db.prepare("UPDATE people SET user_id = ? WHERE user_id IS NULL AND (id = ? OR email = ?)").bind(user.id, inv.person_id, user.email),
    db.prepare(
      `UPDATE sessions SET delivery = 'account'
       WHERE person_id IN (SELECT id FROM people WHERE user_id = ?) AND status IN ('invited', 'in_progress')`,
    ).bind(user.id),
  ]);
}
