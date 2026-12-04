import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getAuth } from "../src/auth/auth";
import { admitNewUser } from "../src/auth/invitations";
import { call, makeUser, ORIGIN, PASSWORD, req, signIn, uniq } from "./helpers";

const mail = () => `${uniq("m").replace(/\s/g, "")}@example.com`;

describe("sign-in", () => {
  it("an accepted invitation signs the user in, and username + password sign-in works afterwards", async () => {
    const u = await makeUser({ permissions: ["topics.manage"] });
    expect(u.cookie).toMatch(/ardhamaindha\.session_token=/);
    const me = await req("/api/me", { cookie: u.cookie });
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ via: "session", kind: "staff", permissions: ["topics.manage"] });
    expect(me.json.user).toMatchObject({ id: u.id, username: u.username, email: u.email });

    const s = await signIn(u.username, u.password);
    expect(s.status).toBe(200);
    expect((await req("/api/me", { cookie: s.cookie })).json.user.id).toBe(u.id);
  });

  it("sets HttpOnly, Secure, SameSite=Lax session cookies", async () => {
    const u = await makeUser();
    const s = await signIn(u.username, u.password);
    const cookie = s.headers.getSetCookie().find((c) => c.includes("session_token"))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it("rejects a wrong password and an unknown username with 401", async () => {
    const u = await makeUser();
    expect((await signIn(u.username, "wrong-password-123")).status).toBe(401);
    expect((await signIn("nobody_here", PASSWORD)).status).toBe(401);
  });

  it("signs in with email + password too", async () => {
    const u = await makeUser();
    const r = await req("/api/auth/sign-in/email", { body: { email: u.email, password: u.password }, headers: { "cf-connecting-ip": "10.9.9.9" } });
    expect(r.status).toBe(200);
  });

  it("rate-limits repeated sign-in attempts from one address", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await signIn("nobody_rl", "whatever-password", "10.200.0.1")).status);
    expect(statuses).toContain(429);
  });

  it("anonymous calls to /api/me get 401", async () => {
    expect((await req("/api/me")).status).toBe(401);
  });

  it("signing out ends the session", async () => {
    const u = await makeUser();
    expect((await req("/api/auth/sign-out", { body: {}, cookie: u.cookie, headers: { Origin: ORIGIN } })).status).toBe(200);
    expect((await req("/api/me", { cookie: u.cookie })).status).toBe(401);
  });
});

describe("invite-only", () => {
  it("self sign-up is disabled", async () => {
    const email = mail();
    const r = await req("/api/auth/sign-up/email", { body: { email, password: PASSWORD, name: "Eve", username: "eve_signup" } });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await env.DB.prepare("SELECT 1 FROM auth_user WHERE email = ?").bind(email).first()).toBeNull();
  });

  it("the account-creation hook refuses an email without a pending invitation (SSO and internal paths)", async () => {
    await expect(admitNewUser(env.DB, { email: mail(), emailVerified: true }, "/callback/:id")).rejects.toThrow(/no pending invitation/i);
    await expect(admitNewUser(env.DB, { email: mail(), emailVerified: true }, undefined)).rejects.toThrow(/no pending invitation/i);
    const ctx = await getAuth(env as any, new Request(ORIGIN)).$context;
    await expect(ctx.internalAdapter.createUser({ email: mail(), name: "X", emailVerified: true }, { method: "admin" })).rejects.toThrow();
  });

  it("SSO sign-up needs a pending invitation for that exact email, verified by the provider", async () => {
    const email = mail();
    await call("/api/admin/invitations", { body: { email, kind: "staff", notify: false } });
    await expect(admitNewUser(env.DB, { email, emailVerified: false }, "/callback/:id")).rejects.toThrow(/not been verified/i);
    await expect(admitNewUser(env.DB, { email, emailVerified: false }, undefined)).rejects.toThrow(/not been verified/i);
    await expect(admitNewUser(env.DB, { email: email.toUpperCase(), emailVerified: true }, "/callback/:id")).resolves.toMatchObject({ email, kind: "staff" });
    await expect(admitNewUser(env.DB, { email: `x${email}`, emailVerified: true }, "/callback/:id")).rejects.toThrow();
    // Any other Better Auth endpoint creating a user is refused even with an invitation.
    await expect(admitNewUser(env.DB, { email, emailVerified: true }, "/sign-up/email")).rejects.toThrow(/invitation only/i);
  });

  it("SSO sign-up through the hook applies the invitation (kind and roles)", async () => {
    const email = mail();
    const role = await call("/api/admin/roles", { body: { name: uniq("SSO role"), permissions: ["sessions.view"] } });
    await call("/api/admin/invitations", { body: { email, kind: "staff", role_ids: [role.json.role.id], notify: false } });
    const ctx = await getAuth(env as any, new Request(ORIGIN)).$context;
    const user = await ctx.internalAdapter.createUser({ email, name: "Sso User", emailVerified: true }, { method: "oauth", oauth: { providerId: "google" } });
    const row = await env.DB.prepare("SELECT kind FROM auth_user WHERE id = ?").bind(user.id).first<{ kind: string }>();
    expect(row!.kind).toBe("staff");
    const roles = await env.DB.prepare("SELECT role_id FROM user_roles WHERE user_id = ?").bind(user.id).all<{ role_id: string }>();
    expect(roles.results.map((r) => r.role_id)).toEqual([role.json.role.id]);
    const inv = await env.DB.prepare("SELECT accepted_user_id FROM account_invitations WHERE email = ?").bind(email).first<any>();
    expect(inv.accepted_user_id).toBe(user.id);
  });

  it("social sign-in for an unconfigured provider is refused", async () => {
    const r = await req("/api/auth/sign-in/social", { body: { provider: "google", callbackURL: "/" } });
    expect(r.status).toBeGreaterThanOrEqual(400);
  });

  it("stores dates and booleans the way the seed script writes them (ISO strings, 0/1)", async () => {
    const u = await makeUser();
    const row = await env.DB.prepare("SELECT createdAt, emailVerified, banned FROM auth_user WHERE id = ?").bind(u.id).first<any>();
    expect(row.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    expect(row.emailVerified).toBe(1);
    expect(row.banned).toBe(0);
  });
});

describe("account invitations", () => {
  async function invite(kind: "staff" | "participant" = "staff", extra: Record<string, unknown> = {}) {
    const email = mail();
    const r = await call("/api/admin/invitations", { body: { email, kind, notify: false, ...extra } });
    expect(r.status).toBe(201);
    return { email, id: r.json.invitation.id as string, token: (r.json.accept_url as string).split("#")[1]!, res: r };
  }

  it("returns a copyable accept URL and never the token hash", async () => {
    const { res } = await invite();
    expect(res.json.accept_url).toMatch(/^https:\/\/example\.com\/accept-invite#.{40,}$/);
    expect(JSON.stringify(res.json)).not.toMatch(/token_hash/);
    const list = await call("/api/admin/invitations");
    expect(JSON.stringify(list.json)).not.toMatch(/token_hash/);
  });

  it("emails the invitation (console fallback) when notify is on", async () => {
    const r = await call("/api/admin/invitations", { body: { email: mail(), kind: "staff" } });
    expect(r.json.email).toMatchObject({ channel: "console", sent: true });
  });

  it("shows invitation details to the invitee, then accepts once", async () => {
    const { token, email } = await invite();
    const info = await req(`/api/invitations/${token}`);
    expect(info.status).toBe(200);
    expect(info.json).toMatchObject({ email, kind: "staff", sso: { google: false, microsoft: false } });
    const username = uniq("acc").replace(/\s/g, "_");
    expect((await req(`/api/invitations/${token}/accept`, { body: { username, password: PASSWORD } })).status).toBe(201);
    // Reuse is refused.
    expect((await req(`/api/invitations/${token}`)).status).toBe(410);
    expect((await req(`/api/invitations/${token}/accept`, { body: { username: `${username}2`, password: PASSWORD } })).status).toBe(410);
  });

  it("refuses an expired invitation", async () => {
    const { token, id } = await invite();
    await env.DB.prepare("UPDATE account_invitations SET expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), id).run();
    expect((await req(`/api/invitations/${token}`)).status).toBe(410);
    expect((await req(`/api/invitations/${token}/accept`, { body: { username: uniq("ex").replace(/\s/g, "_"), password: PASSWORD } })).status).toBe(410);
  });

  it("refuses a revoked or superseded invitation, and unknown tokens", async () => {
    const a = await invite();
    expect((await call(`/api/admin/invitations/${a.id}/revoke`, { body: {} })).status).toBe(200);
    expect((await req(`/api/invitations/${a.token}`)).status).toBe(410);
    const b = await invite();
    const again = await call("/api/admin/invitations", { body: { email: b.email, kind: "staff", notify: false } });
    expect(again.status).toBe(201);
    expect((await req(`/api/invitations/${b.token}`)).status).toBe(410);
    expect((await req("/api/invitations/not-a-real-token-but-long-enough")).status).toBe(404);
  });

  it("renewing issues a new link and kills the old one", async () => {
    const a = await invite();
    const r = await call(`/api/admin/invitations/${a.id}/renew`, { body: { notify: false } });
    expect(r.status).toBe(200);
    expect((await req(`/api/invitations/${a.token}`)).status).toBe(404);
    expect((await req(`/api/invitations/${r.json.accept_url.split("#")[1]}`)).status).toBe(200);
  });

  it("validates username and password, and refuses a taken username", async () => {
    const u = await makeUser();
    const { token } = await invite();
    expect((await req(`/api/invitations/${token}/accept`, { body: { username: "a b", password: PASSWORD } })).status).toBe(422);
    expect((await req(`/api/invitations/${token}/accept`, { body: { username: uniq("ok").replace(/\s/g, "_"), password: "short" } })).status).toBe(422);
    expect((await req(`/api/invitations/${token}/accept`, { body: { username: u.username, password: PASSWORD } })).status).toBe(409);
  });

  it("refuses to invite an email that already has an account", async () => {
    const u = await makeUser();
    expect((await call("/api/admin/invitations", { body: { email: u.email, kind: "staff", notify: false } })).status).toBe(409);
  });

  it("refuses unknown roles on a staff invitation and roles on a participant invitation", async () => {
    expect((await call("/api/admin/invitations", { body: { email: mail(), kind: "staff", role_ids: ["role_nope"], notify: false } })).status).toBe(422);
    expect((await call("/api/admin/invitations", { body: { email: mail(), kind: "participant", role_ids: ["role_admin"], notify: false } })).status).toBe(422);
  });
});

describe("suspension", () => {
  it("a suspended user is signed out and cannot sign in again; reinstating restores access", async () => {
    const u = await makeUser({ permissions: ["topics.manage"] });
    expect((await call(`/api/admin/users/${u.id}/ban`, { body: { reason: "test" } })).status).toBe(200);
    expect((await req("/api/me", { cookie: u.cookie })).status).toBe(401);
    expect((await signIn(u.username, u.password)).status).toBe(403);
    expect((await call(`/api/admin/users/${u.id}/unban`, { body: {} })).status).toBe(200);
    expect((await signIn(u.username, u.password)).status).toBe(200);
  });
});

describe("CSRF and the admin key", () => {
  it("blocks a cross-site form POST that carries the session cookie", async () => {
    const u = await makeUser({ permissions: ["topics.manage"] });
    const r = await req("/api/admin/topics", {
      raw: "name=Evil",
      cookie: u.cookie,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://evil.example" },
    });
    expect(r.status).toBe(403);
  });

  it("blocks a cookie-authenticated JSON write from a foreign origin, allows the same origin", async () => {
    const u = await makeUser({ permissions: ["topics.manage"] });
    const evil = await req("/api/admin/topics", { body: { name: uniq("T") }, cookie: u.cookie, headers: { Origin: "https://evil.example" } });
    expect(evil.status).toBe(403);
    const ok = await req("/api/admin/topics", { body: { name: uniq("T") }, cookie: u.cookie, headers: { Origin: ORIGIN } });
    expect(ok.status).toBe(201);
  });

  it("blocks a cookie-carrying POST without a content type from a foreign origin", async () => {
    const u = await makeUser({ permissions: ["tests.publish"] });
    const r = await req("/api/admin/tests/x/archive", { method: "POST", cookie: u.cookie, headers: { "Content-Type": "", Origin: "https://evil.example" } });
    expect(r.status).toBe(403);
  });

  it("the ADMIN_API_KEY still works, with every permission, and needs no Origin", async () => {
    const r = await req("/api/admin/topics", { body: { name: uniq("Key") }, bearer: "test-admin-key", headers: { Origin: "https://automation.example" } });
    expect(r.status).toBe(201);
    const me = await req("/api/me", { bearer: "test-admin-key" });
    expect(me.json).toMatchObject({ via: "api_key", kind: "staff", user: null });
    expect(me.json.permissions).toContain("roles.manage");
    expect((await req("/api/me", { bearer: "wrong" })).status).toBe(401);
  });
});
