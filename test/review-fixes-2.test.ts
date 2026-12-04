import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { MAX_SERVER_EVENTS_PER_TYPE, purgeProctoringData } from "../src/services/proctoring";
import { answerFor, call, makeUser, ORIGIN, req, setup, taker, uniq } from "./helpers";

/** Regression tests for the second review round: approval gate, proctoring data access, ingest caps, selection. */

const as = (cookie: string, path: string, init: { method?: string; body?: unknown } = {}) =>
  req(path, { ...init, cookie, headers: { Origin: ORIGIN } });
const email = () => `${uniq("p").replace(/\s/g, "")}@example.com`;

async function bankQuestion(topicId: string, difficulty = 3) {
  const q = await call("/api/admin/questions", {
    body: { topic_id: topicId, type: "mcq_single", difficulty, prompt: `Bank question ${uniq("q")}?`, options: ["Right answer", "Wrong"], correct: 0 },
  });
  expect(q.status).toBe(201);
  return q.json.question.id as string;
}

async function topic() {
  return (await call("/api/admin/topics", { body: { name: uniq("Topic") } })).json.topic.id as string;
}

async function questionRow(id: string) {
  return env.DB.prepare("SELECT status, reviewed_by, scope_check FROM questions WHERE id = ?").bind(id).first<{ status: string; reviewed_by: string | null; scope_check: string }>();
}

describe("activating a question through the console PATCH route", () => {
  it("needs questions.review for a generated draft, and records the approval", async () => {
    const t = await topic();
    const id = await bankQuestion(t);
    await env.DB.prepare("UPDATE questions SET source = 'ai', status = 'draft', scope_check = 'fail', flags_json = '[\"blind_solve_failed\"]' WHERE id = ?").bind(id).run();
    const manager = await makeUser({ permissions: ["questions.manage"] });
    const r1 = await as(manager.cookie, `/api/admin/questions/${id}`, { method: "PATCH", body: { status: "active" } });
    expect(r1.status).toBe(403);
    const r2 = await as(manager.cookie, `/api/admin/questions/${id}`, { method: "PATCH", body: { status: "active", prompt: "Edited prompt here?" } });
    expect(r2.status).toBe(403);
    expect((await questionRow(id))!.status).toBe("draft");

    const live = await bankQuestion(t);
    await env.DB.prepare("UPDATE questions SET source = 'ai_live', status = 'draft' WHERE id = ?").bind(live).run();
    expect((await as(manager.cookie, `/api/admin/questions/${live}`, { method: "PATCH", body: { status: "active" } })).status).toBe(403);

    const reviewer = await makeUser({ permissions: ["questions.manage", "questions.review"] });
    const ok = await as(reviewer.cookie, `/api/admin/questions/${id}`, { method: "PATCH", body: { status: "active" } });
    expect(ok.status).toBe(200);
    expect(await questionRow(id)).toMatchObject({ status: "active", reviewed_by: reviewer.id, scope_check: "overridden" });
  });

  it("still lets a manager reactivate a hand-written question, and other status changes are unchanged", async () => {
    const id = await bankQuestion(await topic());
    const manager = await makeUser({ permissions: ["questions.manage"] });
    expect((await as(manager.cookie, `/api/admin/questions/${id}`, { method: "PATCH", body: { status: "retired" } })).status).toBe(200);
    expect((await as(manager.cookie, `/api/admin/questions/${id}`, { method: "PATCH", body: { status: "active" } })).status).toBe(200);
    expect((await questionRow(id))!.status).toBe("active");
  });
});

describe("bank bulk actions are split by permission", () => {
  it("a review-only user can't retire or move questions back to draft; a manager can", async () => {
    const id = await bankQuestion(await topic());
    const reviewer = await makeUser({ permissions: ["questions.review"] });
    for (const action of ["retire", "to_draft", "accept_level"]) {
      const r = await as(reviewer.cookie, "/api/admin/bank/questions/bulk", { body: { action, ids: [id] } });
      expect(r.status).toBe(403);
    }
    expect((await as(reviewer.cookie, "/api/admin/bank/questions/bulk", { body: { action: "set_level", ids: [id], difficulty: 2 } })).status).toBe(403);
    expect((await questionRow(id))!.status).toBe("active");
    const manager = await makeUser({ permissions: ["questions.manage"] });
    const r = await as(manager.cookie, "/api/admin/bank/questions/bulk", { body: { action: "retire", ids: [id] } });
    expect(r.status).toBe(200);
    expect((await questionRow(id))!.status).toBe("retired");
    expect((await as(manager.cookie, "/api/admin/bank/questions/bulk", { body: { action: "approve", ids: [id] } })).status).toBe(403);
  });
});

describe("proctoring data stays behind proctoring.view", () => {
  it("session detail leaves out the network address, browser and consent without proctoring.view", async () => {
    const { token, sessionId } = await setup();
    expect((await req(`/api/proctoring/session/${token}/consent`, { body: { agreed: true, camera: "not_needed" } })).status).toBe(200);
    expect((await req(`/api/session/${token}/start`, { body: {}, headers: { "cf-connecting-ip": "203.0.113.9", "user-agent": "Mozilla/5.0 Test" } })).status).toBe(200);
    const viewer = await makeUser({ permissions: ["sessions.view"] });
    const r = await as(viewer.cookie, `/api/admin/sessions/${sessionId}`);
    expect(r.status).toBe(200);
    for (const k of ["client_ip", "client_user_agent", "client_lease_id", "client_lease_expires_at", "proctoring_consent_json", "proctoring_override_reason"]) {
      expect(r.json.session).not.toHaveProperty(k);
    }
    expect(r.json.session.id).toBe(sessionId);
    const proctor = await makeUser({ permissions: ["sessions.view", "proctoring.view"] });
    const p = await as(proctor.cookie, `/api/admin/sessions/${sessionId}`);
    expect(p.json.session).toMatchObject({ client_ip: "203.0.113.9", client_user_agent: "Mozilla/5.0 Test" });
  });

  it("the dashboard lists proctoring concerns only for proctoring.view", async () => {
    const { token, sessionId } = await setup();
    await taker.post(token, "/start");
    await env.DB.prepare("INSERT OR REPLACE INTO integrity_reviews (session_id, level, summary_json, computed_at) VALUES (?, 'high', '{}', ?)")
      .bind(sessionId, new Date(Date.now() + 60_000).toISOString()).run();
    const flagged = (j: any) => j.flags.some((f: any) => f.session_id === sessionId && /proctoring concern/.test(f.detail));
    const viewer = await makeUser({ permissions: ["dashboard.view"] });
    const r = await as(viewer.cookie, "/api/admin/dashboard");
    expect(r.status).toBe(200);
    expect(flagged(r.json)).toBe(false);
    const proctor = await makeUser({ permissions: ["dashboard.view", "proctoring.view"] });
    expect(flagged((await as(proctor.cookie, "/api/admin/dashboard")).json)).toBe(true);
  });

  it("the retention purge clears the network address and browser of old sessions", async () => {
    const { token, sessionId } = await setup();
    await req(`/api/session/${token}/start`, { body: {}, headers: { "cf-connecting-ip": "203.0.113.9", "user-agent": "Mozilla/5.0 Test" } });
    const old = new Date(Date.now() - 91 * 86_400_000).toISOString();
    await env.DB.prepare("UPDATE sessions SET status = 'evaluated', ended_at = ? WHERE id = ?").bind(old, sessionId).run();
    const r = await purgeProctoringData(env);
    expect(r.clients).toBeGreaterThanOrEqual(1);
    const s = await env.DB.prepare("SELECT client_ip, client_user_agent FROM sessions WHERE id = ?").bind(sessionId).first();
    expect(s).toEqual({ client_ip: null, client_user_agent: null });
  });
});

describe("server-recorded proctoring events are capped", () => {
  it("repeated lease calls and address changes store only a few events, and real browser signals still get in", async () => {
    const { token, sessionId } = await setup({ test: { proctoring_level: "browser" } });
    await req(`/api/proctoring/session/${token}/consent`, { body: { agreed: true, camera: "not_needed" } });
    await req(`/api/session/${token}/start`, { body: {}, headers: { "cf-connecting-ip": "203.0.113.7" } });
    const P = `/api/proctoring/session/${token}/lease`;
    expect((await req(P, { body: { lease_id: "holder-lease-000" }, headers: { "cf-connecting-ip": "203.0.113.7" } })).json.conflict).toBe(false);
    for (let i = 0; i < 20; i++) {
      const r = await req(P, { body: { lease_id: `other-lease-${String(i).padStart(3, "0")}` }, headers: { "cf-connecting-ip": `198.51.100.${i + 1}` } });
      expect(r.status).toBe(200);
      expect(r.json.conflict).toBe(true);
    }
    const count = async (type: string) =>
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM proctor_events WHERE session_id = ? AND type = ?").bind(sessionId, type).first<{ n: number }>())!.n;
    expect(await count("second_device")).toBe(MAX_SERVER_EVENTS_PER_TYPE);
    expect(await count("ip_change")).toBe(MAX_SERVER_EVENTS_PER_TYPE);
    const e = await req(`/api/proctoring/session/${token}/events`, { body: { events: [{ type: "paste" }] }, headers: { "cf-connecting-ip": "203.0.113.7" } });
    expect(e.json.recorded).toBe(1);
  });
});

async function bankOnlyTest(topicId: string, test: Record<string, unknown>) {
  const created = await call("/api/admin/tests", {
    body: { title: uniq("Bank test"), source_mode: "bank_only", question_types: ["mcq_single"], max_questions: 30, followups_enabled: false, topics: [{ topic_id: topicId }], ...test },
  });
  expect(created.status).toBe(201);
  return created.json.test.id as string;
}

describe("bank-only publish check", () => {
  it("refuses to publish when the topic has no active questions of the test's question types", async () => {
    const t = await topic();
    await bankQuestion(t);
    const testId = await bankOnlyTest(t, { question_types: ["text"] });
    const pub = await call(`/api/admin/tests/${testId}/publish`, { body: {} });
    expect(pub.status).toBe(409);
    expect(JSON.stringify(pub.json)).toMatch(/question types/);
    const ok = await bankOnlyTest(t, { question_types: ["mcq_single"] });
    expect((await call(`/api/admin/tests/${ok}/publish`, { body: {} })).status).toBe(200);
  });
});

describe("question selection", () => {
  it("serves an unexposed question even when more than 300 candidates are over the cohort cap", async () => {
    const t = await topic();
    const cohort = (await call("/api/admin/cohorts", { body: { name: uniq("Cohort") } })).json.cohort;
    const prefix = `q_cap_${crypto.randomUUID().slice(0, 8)}`;
    const ids = Array.from({ length: 305 }, (_, i) => `${prefix}_${String(i).padStart(4, "0")}`);
    const content = JSON.stringify({ options: ["Right answer", "Wrong"] });
    const key = JSON.stringify({ correct: 0 });
    await env.DB.batch(ids.map((id) => env.DB.prepare(
      `INSERT INTO questions (id, topic_id, type, difficulty, focus, prompt, content_json, answer_key_json, status, source, scope_check, scope_report_json)
       VALUES (?, ?, 'mcq_single', 3, 'knowledge', ?, ?, ?, 'active', 'manual', 'pass', '{}')`,
    ).bind(id, t, `Capped question ${id}?`, content, key)));
    const testId = await bankOnlyTest(t, { default_cohort_id: cohort.id, exposure_soft_cap: 1, start_difficulty: 3 });
    expect((await call(`/api/admin/tests/${testId}/publish`, { body: {} })).status).toBe(200);
    const invite = async () => (await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Pat", email: email(), notify: false } })).json;
    const other = await invite();
    await env.DB.batch(ids.slice(0, 300).map((id) =>
      env.DB.prepare("INSERT INTO exposures (question_id, person_id, session_id, cohort_id) VALUES (?, ?, ?, ?)").bind(id, other.person.id, other.session_id, cohort.id)));
    const inv = await invite();
    const first = await taker.post(inv.token, "/start");
    expect(first.json.item).not.toBeNull();
    const dec = await env.DB.prepare("SELECT served_question_id, served_tier FROM calibration_decisions WHERE session_id = ?").bind(inv.session_id).first<any>();
    expect(ids.slice(300)).toContain(dec.served_question_id);
    expect(["T1", "T2"]).toContain(dec.served_tier); // under the cap (the random first level may be one off)
  });

  it("never serves a question outside the guardrail envelope (no jump from L1 to L5)", async () => {
    const t = await topic();
    await bankQuestion(t, 1);
    for (let i = 0; i < 3; i++) await bankQuestion(t, 5);
    const testId = await bankOnlyTest(t, { start_difficulty: 1 });
    expect((await call(`/api/admin/tests/${testId}/publish`, { body: {} })).status).toBe(200);
    const inv = (await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Pat", email: email(), notify: false } })).json;
    let res = await taker.post(inv.token, "/start");
    while (res.json.item) {
      res = await taker.post(inv.token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, false) });
    }
    const { results } = await env.DB.prepare("SELECT difficulty FROM session_items WHERE session_id = ? ORDER BY seq").bind(inv.session_id).all<{ difficulty: number }>();
    expect(results.map((r) => r.difficulty)).toEqual([1]);
    expect(res.json.end_reason).toBe("exhausted");
  });
});
