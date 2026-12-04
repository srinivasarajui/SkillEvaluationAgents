import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { call, cookieFrom, makeRole, makeUser, ORIGIN, PASSWORD, req, setup, taker, uniq } from "./helpers";

/** Regression tests for the access-control and API findings of the security / correctness review. */

const mail = () => `${uniq("r").replace(/\s/g, "")}@example.com`;
const tokenOf = (url: string) => url.split("#")[1]!;
const as = (cookie: string, path: string, init: { method?: string; body?: unknown } = {}) =>
  req(path, { ...init, cookie, headers: { Origin: ORIGIN } });

async function staffInvite(email: string, roleIds = ["role_admin"]) {
  const r = await call("/api/admin/invitations", { body: { email, kind: "staff", role_ids: roleIds, notify: false } });
  expect(r.status).toBe(201);
  return r.json as { invitation: { id: string }; accept_url: string };
}

async function acceptAs(acceptUrl: string) {
  return req(`/api/invitations/${tokenOf(acceptUrl)}/accept`, { body: { username: uniq("x").replace(/\s/g, "_"), password: PASSWORD } });
}

describe("pending staff invitations can't be hijacked through the test-taker flow", () => {
  it("inviting the email to a test with delivery 'account' is refused and the staff link keeps working", async () => {
    const { testId } = await setup();
    const email = mail();
    const staff = await staffInvite(email);
    const recruiter = await makeUser({ permissions: ["invitations.manage"] });
    const before = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions WHERE test_id = ?").bind(testId).first<{ n: number }>();

    const r = await as(recruiter.cookie, `/api/admin/tests/${testId}/invitations`, {
      body: { name: "Boss", email, kind: "employee", delivery: "account", notify: false },
    });
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.json)).not.toMatch(/accept-invite/);
    // Nothing was left behind, and the real invitee's link still works.
    const after = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions WHERE test_id = ?").bind(testId).first<{ n: number }>();
    expect(after!.n).toBe(before!.n);
    const look = await req(`/api/invitations/${tokenOf(staff.accept_url)}`);
    expect(look.status).toBe(200);
    expect(look.json.kind).toBe("staff");

    // A private link is still fine.
    const link = await as(recruiter.cookie, `/api/admin/tests/${testId}/invitations`, { body: { name: "Boss", email, delivery: "link", notify: false } });
    expect(link.status).toBe(201);
    expect(link.json.account).toBeNull();
  });

  it("converting the person to an account is refused too", async () => {
    const { testId } = await setup();
    const email = mail();
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Lead", email, delivery: "link", notify: false } });
    const staff = await staffInvite(email);
    const recruiter = await makeUser({ permissions: ["invitations.manage"] });
    const r = await as(recruiter.cookie, `/api/admin/people/${inv.json.person.id}/account`, { body: { notify: false } });
    expect(r.status).toBe(409);
    expect(r.json.accept_url).toBeUndefined();
    expect((await req(`/api/invitations/${tokenOf(staff.accept_url)}`)).status).toBe(200);
  });

  it("an invitations.manage-only user can't replace a pending staff invitation with a participant one", async () => {
    const email = mail();
    const staff = await staffInvite(email);
    const recruiter = await makeUser({ permissions: ["invitations.manage"] });
    const r = await as(recruiter.cookie, "/api/admin/invitations", { body: { email, kind: "participant", notify: false } });
    expect(r.status).toBe(409);
    expect((await req(`/api/invitations/${tokenOf(staff.accept_url)}`)).status).toBe(200);
    // An Admin (who could issue both) may still replace it.
    expect((await call("/api/admin/invitations", { body: { email, kind: "participant", notify: false } })).status).toBe(201);
    expect((await req(`/api/invitations/${tokenOf(staff.accept_url)}`)).status).toBe(410);
  });
});

describe("renewing and revoking invitations needs what creating them needs", () => {
  it("a users.manage-only user can't renew (or revoke) an invitation that grants the Admin role", async () => {
    const email = mail();
    const staff = await staffInvite(email);
    const um = await makeUser({ permissions: ["users.manage"] });
    const list = await as(um.cookie, "/api/admin/invitations?state=pending");
    expect(list.json.invitations.some((i: any) => i.id === staff.invitation.id)).toBe(true);

    const renew = await as(um.cookie, `/api/admin/invitations/${staff.invitation.id}/renew`, { body: { notify: false } });
    expect(renew.status).toBe(403);
    expect(renew.json.accept_url).toBeUndefined();
    expect((await as(um.cookie, `/api/admin/invitations/${staff.invitation.id}/revoke`, { method: "POST" })).status).toBe(403);
    expect((await req(`/api/invitations/${tokenOf(staff.accept_url)}`)).status).toBe(200);

    // A role they hold themselves is fine.
    const mine = await makeRole(["users.manage"]);
    const own = await staffInvite(mail(), [mine]);
    expect((await as(um.cookie, `/api/admin/invitations/${own.invitation.id}/renew`, { body: { notify: false } })).status).toBe(200);
  });

  it("renewing withdraws the email's other pending invitations, so the accepted link is the one applied", async () => {
    const email = mail();
    const reviewer = await makeRole(["sessions.view"]);
    const staff = await staffInvite(email, [reviewer]);
    // Let the staff invitation expire, then issue a participant invitation for the same email.
    await env.DB.prepare("UPDATE account_invitations SET expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), staff.invitation.id).run();
    const part = await call("/api/admin/invitations", { body: { email, kind: "participant", notify: false } });
    expect(part.status).toBe(201);
    // Issuing it revoked the expired staff invitation; un-revoke it to model two open invitations for one email.
    await env.DB.prepare("UPDATE account_invitations SET revoked_at = NULL WHERE id = ?").bind(staff.invitation.id).run();

    const renewed = await call(`/api/admin/invitations/${staff.invitation.id}/renew`, { body: { notify: false } });
    expect(renewed.status).toBe(200);
    const states = await env.DB.prepare("SELECT id, revoked_at FROM account_invitations WHERE email = ?").bind(email).all<any>();
    expect(states.results.find((r) => r.id === part.json.invitation.id).revoked_at).not.toBeNull();

    const acc = await acceptAs(renewed.json.accept_url);
    expect(acc.status).toBe(201);
    expect(acc.json.user.kind).toBe("staff");
    const me = await req("/api/me", { cookie: cookieFrom(acc.headers) });
    expect(me.json.roles.map((r: any) => r.id)).toEqual([reviewer]);
    const s = await env.DB.prepare("SELECT accepted_at FROM account_invitations WHERE id = ?").bind(staff.invitation.id).first<any>();
    expect(s.accepted_at).not.toBeNull();
  });

  it("an accept link that is not the email's current invitation is refused", async () => {
    const email = mail();
    const a = await staffInvite(email, []);
    // Simulate a second pending invitation for the same email (older data): the older link must not apply the newer one.
    await env.DB.prepare(
      `INSERT INTO account_invitations (id, token_hash, email, name, kind, role_ids_json, expires_at, created_by, created_at)
       VALUES (?, 'x-hash', ?, '', 'participant', '[]', ?, 'test', ?)`,
    ).bind(uniq("ai").replace(/\s/g, ""), email, new Date(Date.now() + 86_400_000).toISOString(), new Date(Date.now() + 1000).toISOString()).run();
    expect((await acceptAs(a.accept_url)).status).toBe(409);
  });
});

describe("managing users and roles with more access than you", () => {
  it("a user manager can't change the roles of someone with more permissions", async () => {
    const big = await makeRole(["tests.manage", "users.manage", "sessions.view"]);
    const small = await makeRole(["sessions.view"]);
    const t = await makeUser({ roleIds: [big, small] });
    const m = await makeUser({ permissions: ["users.manage", "sessions.view"] });
    expect((await as(m.cookie, `/api/admin/users/${t.id}/ban`, { body: {} })).status).toBe(403);
    expect((await as(m.cookie, `/api/admin/users/${t.id}/roles`, { method: "PUT", body: { role_ids: [big] } })).status).toBe(403);
    const roles = await env.DB.prepare("SELECT role_id FROM user_roles WHERE user_id = ?").bind(t.id).all<any>();
    expect(roles.results.map((r) => r.role_id).sort()).toEqual([big, small].sort());
  });

  it("a role manager can't change or delete a role held by someone with more permissions", async () => {
    const shared = await makeRole(["sessions.view"]);
    await makeUser({ roleIds: [shared, "role_admin"] });
    const rm = await makeUser({ permissions: ["roles.manage", "sessions.view"] });
    expect((await as(rm.cookie, `/api/admin/roles/${shared}`, { method: "PATCH", body: { permissions: [] } })).status).toBe(403);
    expect((await as(rm.cookie, `/api/admin/roles/${shared}`, { method: "DELETE" })).status).toBe(403);
    // Renaming changes nobody's access.
    expect((await as(rm.cookie, `/api/admin/roles/${shared}`, { method: "PATCH", body: { name: uniq("Renamed") } })).status).toBe(200);
  });
});

describe("results need sessions.view", () => {
  it("invitation managers see a test's sessions without scores, recommendations or errors", async () => {
    const { testId, sessionId } = await setup();
    await env.DB.prepare("UPDATE sessions SET overall_score = 0.8, error = 'boom' WHERE id = ?").bind(sessionId).run();
    const recruiter = await makeUser({ permissions: ["invitations.manage"] });
    const r = await as(recruiter.cookie, `/api/admin/tests/${testId}/sessions`);
    expect(r.status).toBe(200);
    const row = r.json.sessions.find((s: any) => s.id === sessionId);
    expect(row).toMatchObject({ overall_score: null, recommendation: null, error: null });
    expect(row.person_email).toBeTruthy();
    const viewer = await makeUser({ permissions: ["sessions.view"] });
    const v = await as(viewer.cookie, `/api/admin/tests/${testId}/sessions`);
    expect(v.json.sessions.find((s: any) => s.id === sessionId).overall_score).toBe(0.8);
  });

  it("the test detail carries sub-topic names (no topics permission needed to show them)", async () => {
    const { testId, subIds } = await setup({ subtopics: ["Closures", "Promises"], publish: false });
    const viewer = await makeUser({ permissions: ["sessions.view"] });
    const r = await as(viewer.cookie, `/api/admin/tests/${testId}`);
    expect(r.status).toBe(200);
    expect(r.json.test.topics[0].subtopics).toEqual([{ id: subIds[0]![0], name: "Closures" }, { id: subIds[0]![1], name: "Promises" }]);
  });
});

describe("JSON bodies", () => {
  it("a body without a JSON content type gets 415 instead of being read as {}", async () => {
    const topic = await call("/api/admin/topics", { body: { name: uniq("JS") } });
    const id = topic.json.topic.id;
    const form = await req(`/api/admin/topics/${id}`, {
      method: "PATCH", bearer: "test-admin-key", raw: JSON.stringify({ name: "Renamed" }),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    expect(form.status).toBe(415);
    const post = await req("/api/admin/topics", { bearer: "test-admin-key", raw: JSON.stringify({ name: "x" }), headers: { "Content-Type": "text/plain" } });
    expect(post.status).toBe(415);
    // JSON (with a charset) works, and a bodyless POST still validates as {}.
    const ok = await req(`/api/admin/topics/${id}`, {
      method: "PATCH", bearer: "test-admin-key", raw: JSON.stringify({ name: "Renamed" }), headers: { "Content-Type": "application/json; charset=utf-8" },
    });
    expect(ok.status).toBe(200);
    expect(ok.json.topic.name).toBe("Renamed");
  });
});

describe("failed evaluations are visible to the test taker", () => {
  it("the report says the evaluation failed instead of 'being prepared' forever", async () => {
    const { token, sessionId } = await setup({ test: { report_visibility: "candidate_full" } });
    await env.DB.prepare("UPDATE sessions SET status = 'failed', ended_at = ? WHERE id = ?").bind(new Date().toISOString(), sessionId).run();
    const r = await taker.get(token, "/report");
    expect(r.status).toBe(202);
    expect(r.json).toMatchObject({ ready: false, status: "ended", evaluation: "failed" });
    expect((await taker.get(token)).json.evaluation).toBe("failed");
  });
});
