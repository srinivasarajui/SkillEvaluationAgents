import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { answerFor, call, cookieFrom, makeUser, ORIGIN, PASSWORD, req, setup, taker, uniq, waitForStatus } from "./helpers";

const mail = () => `${uniq("p").replace(/\s/g, "")}@example.com`;
const tokenOf = (url: string) => url.split("#")[1]!;

async function accept(acceptUrl: string) {
  const username = uniq("taker").replace(/\s/g, "_");
  const r = await req(`/api/invitations/${tokenOf(acceptUrl)}/accept`, { body: { username, password: PASSWORD } });
  if (r.status !== 201) throw new Error(`accept: ${r.status} ${JSON.stringify(r.json)}`);
  return { cookie: cookieFrom(r.headers), id: r.json.user.id as string, json: r.json };
}

async function finishWell(token: string, sessionId: string) {
  let res = await taker.post(token, "/start");
  while (res.json.item) res = await taker.post(token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, true) });
  await waitForStatus(sessionId, "evaluated");
}

describe("test invitations: delivery", () => {
  it("employees get an account by default: an account invitation plus the copyable test link", async () => {
    const { testId } = await setup({ test: { purpose: "internal" } });
    const email = mail();
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Emp", email, kind: "employee", notify: false } });
    expect(inv.status).toBe(201);
    expect(inv.json.delivery).toBe("account");
    expect(inv.json.url).toMatch(/\/take\.html#/);
    expect(inv.json.account).toMatchObject({ status: "invited", accept_url: expect.stringMatching(/\/accept-invite#/) });
    const s = await env.DB.prepare("SELECT delivery FROM sessions WHERE id = ?").bind(inv.json.session_id).first<any>();
    expect(s.delivery).toBe("account");

    const u = await accept(inv.json.account.accept_url);
    expect(u.json.user.kind).toBe("participant");
    expect(u.json.redirect_to).toBe("/my-tests");
    const me = await req("/api/me", { cookie: u.cookie });
    expect(me.json).toMatchObject({ kind: "participant", permissions: [], roles: [] });
  });

  it("candidates get a private link by default, with no account invitation", async () => {
    const { testId } = await setup();
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Cand", email: mail(), notify: false } });
    expect(inv.json).toMatchObject({ delivery: "link", account: null });
    expect(await env.DB.prepare("SELECT 1 FROM account_invitations WHERE email = ?").bind(inv.json.person.email).first()).toBeNull();
  });

  it("the admin can override delivery per person", async () => {
    const { testId } = await setup();
    const a = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "C", email: mail(), kind: "candidate", delivery: "account", notify: false } });
    expect(a.json.account.status).toBe("invited");
    const b = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "E", email: mail(), kind: "employee", delivery: "link", notify: false } });
    expect(b.json).toMatchObject({ delivery: "link", account: null });
  });

  it("link invitations are emailed (console fallback); the link is still returned", async () => {
    const { testId } = await setup();
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Mailed", email: mail() } });
    expect(inv.json.email).toMatchObject({ channel: "console", sent: true });
    expect(inv.json.token).toBeTruthy();
  });

  it("an account holder invited again just gets the new test under My tests", async () => {
    const { testId } = await setup({ test: { purpose: "internal" } });
    const email = mail();
    const first = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Twice", email, kind: "employee", notify: false } });
    const u = await accept(first.json.account.accept_url);
    const second = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Twice", email, kind: "employee", notify: false } });
    expect(second.json.account).toMatchObject({ status: "has_account", accept_url: null });
    expect(second.json.person.has_account).toBe(true);
    const mine = await req("/api/me/sessions", { cookie: u.cookie });
    expect(mine.json.sessions.map((s: any) => s.id).sort()).toEqual([first.json.session_id, second.json.session_id].sort());
  });
});

describe("My tests", () => {
  it("lists the person's sessions with a working link, and the report as the test allows", async () => {
    const { testId } = await setup({ test: { purpose: "internal", max_questions: 2, question_types: ["mcq_single"] } });
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Mine", email: mail(), kind: "employee", notify: false } });
    const u = await accept(inv.json.account.accept_url);

    let mine = await req("/api/me/sessions", { cookie: u.cookie });
    expect(mine.status).toBe(200);
    const s = mine.json.sessions[0];
    expect(s).toMatchObject({ id: inv.json.session_id, status: "invited", action: "start", report_available_to_you: true, overall_score: null });
    expect(s.url).toMatch(/^https:\/\/example\.com\/take\.html#/);
    const accountToken = tokenOf(s.url);
    expect(accountToken).not.toBe(inv.json.token);
    // The account link is stable and only its hash is stored.
    expect(tokenOf((await req("/api/me/sessions", { cookie: u.cookie })).json.sessions[0].url)).toBe(accountToken);
    const row = await env.DB.prepare("SELECT account_token_hash FROM sessions WHERE id = ?").bind(s.id).first<any>();
    expect(row.account_token_hash).toMatch(/^[0-9a-f]{64}$/);

    // Both the account link and the original private link reach the same session.
    expect((await taker.get(accountToken)).json.person_name).toBe("Mine");
    expect((await taker.get(inv.json.token)).status).toBe(200);

    await finishWell(accountToken, s.id);
    mine = await req("/api/me/sessions", { cookie: u.cookie });
    expect(mine.json.sessions[0]).toMatchObject({ status: "ended", evaluated: true, action: "view_report" });
    expect(mine.json.sessions[0].overall_score).toBeGreaterThan(0);
    const rep = await req(`/api/me/sessions/${s.id}/report`, { cookie: u.cookie });
    expect(rep.status).toBe(200);
    expect(rep.json.ready).toBe(true);
    expect(rep.json.report.topics).toBeDefined(); // internal tests default to the full report
  });

  it("hides scores and reports when the test is evaluator-only", async () => {
    const { testId } = await setup({ test: { purpose: "hiring", max_questions: 1, question_types: ["mcq_single"] } });
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Hid", email: mail(), delivery: "account", notify: false } });
    const u = await accept(inv.json.account.accept_url);
    const s = (await req("/api/me/sessions", { cookie: u.cookie })).json.sessions[0];
    await finishWell(tokenOf(s.url), s.id);
    const after = (await req("/api/me/sessions", { cookie: u.cookie })).json.sessions[0];
    expect(after).toMatchObject({ status: "ended", overall_score: null, overall_level: null, action: null, url: null, report_available_to_you: false });
    expect((await req(`/api/me/sessions/${s.id}/report`, { cookie: u.cookie })).status).toBe(403);
  });

  it("only the summary for candidate_summary tests", async () => {
    const { testId } = await setup({ test: { report_visibility: "candidate_summary", max_questions: 1, question_types: ["mcq_single"] } });
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Sum", email: mail(), delivery: "account", notify: false } });
    const u = await accept(inv.json.account.accept_url);
    const s = (await req("/api/me/sessions", { cookie: u.cookie })).json.sessions[0];
    await finishWell(tokenOf(s.url), s.id);
    const rep = await req(`/api/me/sessions/${s.id}/report`, { cookie: u.cookie });
    expect(rep.status).toBe(200);
    expect(rep.json.report.summary).toBeTruthy();
    expect(rep.json.report.topics).toBeUndefined();
  });

  it("nobody can read another person's session", async () => {
    const { testId } = await setup({ test: { purpose: "internal" } });
    const a = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "A", email: mail(), kind: "employee", notify: false } });
    const b = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "B", email: mail(), kind: "employee", notify: false } });
    const ua = await accept(a.json.account.accept_url);
    await accept(b.json.account.accept_url);
    expect((await req(`/api/me/sessions/${b.json.session_id}/report`, { cookie: ua.cookie })).status).toBe(404);
    expect((await req("/api/me/sessions", { cookie: ua.cookie })).json.sessions.map((s: any) => s.id)).toEqual([a.json.session_id]);
  });

  it("participants never reach staff APIs, even with an Origin and a form post", async () => {
    const p = await makeUser({ kind: "participant" });
    expect((await req("/api/admin/topics", { cookie: p.cookie })).status).toBe(403);
    expect((await req("/api/admin/users", { cookie: p.cookie })).status).toBe(403);
    expect((await req("/api/admin/roles", { body: { name: "x", permissions: [] }, cookie: p.cookie, headers: { Origin: ORIGIN } })).status).toBe(403);
  });
});

describe("link → account", () => {
  it("an admin converts a link-only person; their earlier sessions show up under My tests and the old link keeps working", async () => {
    const { token, sessionId } = await setup({ test: { purpose: "internal" } });
    const person = await env.DB.prepare("SELECT p.id FROM people p JOIN sessions s ON s.person_id = p.id WHERE s.id = ?").bind(sessionId).first<any>();
    const conv = await call(`/api/admin/people/${person.id}/account`, { body: { notify: false } });
    expect(conv.status).toBe(201);
    expect(conv.json).toMatchObject({ status: "invited", accept_url: expect.stringMatching(/accept-invite#/) });
    const u = await accept(conv.json.accept_url);
    const mine = await req("/api/me/sessions", { cookie: u.cookie });
    expect(mine.json.sessions.map((s: any) => s.id)).toEqual([sessionId]);
    expect((await taker.get(token)).status).toBe(200);
    const s = await env.DB.prepare("SELECT delivery FROM sessions WHERE id = ?").bind(sessionId).first<any>();
    expect(s.delivery).toBe("account");
    // Converting again is refused.
    expect((await call(`/api/admin/people/${person.id}/account`, { body: { notify: false } })).status).toBe(409);
  });

  it("links an existing account with the same email instead of inviting again", async () => {
    const u = await makeUser({ kind: "participant" });
    const { testId } = await setup({ test: { purpose: "internal" } });
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Same", email: u.email, kind: "candidate", delivery: "account", notify: false } });
    expect(inv.json.account.status).toBe("has_account");
    expect((await req("/api/me/sessions", { cookie: u.cookie })).json.sessions.map((s: any) => s.id)).toContain(inv.json.session_id);
  });

  it("from the link: 'create an account to keep your results' emails a one-time link to the invited address", async () => {
    const { token, sessionId } = await setup({ test: { purpose: "internal" } });
    const r = await taker.post(token, "/account");
    expect(r.status).toBe(202);
    expect(r.json).toMatchObject({ sent: true, email_hint: expect.stringMatching(/^.\*\*\*@example\.com$/) });
    expect(JSON.stringify(r.json)).not.toMatch(/accept-invite|token/);
    // Asking again right away is throttled.
    expect((await taker.post(token, "/account")).status).toBe(429);
    const person = await env.DB.prepare("SELECT p.email FROM people p JOIN sessions s ON s.person_id = p.id WHERE s.id = ?").bind(sessionId).first<any>();
    const inv = await env.DB.prepare("SELECT kind, person_id FROM account_invitations WHERE email = ? AND revoked_at IS NULL").bind(person.email).first<any>();
    expect(inv.kind).toBe("participant");
  });

  it("from the link: refused when the person already has an account", async () => {
    const u = await makeUser({ kind: "participant" });
    const { testId } = await setup();
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Has", email: u.email, notify: false } });
    expect((await taker.post(inv.json.token, "/account")).status).toBe(409);
  });
});
