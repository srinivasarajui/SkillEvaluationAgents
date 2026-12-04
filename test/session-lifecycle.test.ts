import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { calibrate } from "../src/agents/calibrator";
import type { CalibratorState } from "../src/engine/calibrate";
import { closeExpiredSessions } from "../src/services/session";
import { answerFor, call, makeUser, req, setDeadline, setup, taker, uniq, waitForStatus } from "./helpers";

/** WP A: ending early, walking away, retakes, the Calibrator log, exposure control, cohorts and teams. */

const email = (base = "p") => `${uniq(base).replace(/\s/g, "")}@example.com`;
const row = (id: string) => env.DB.prepare("SELECT * FROM sessions WHERE id = ?").bind(id).first<any>();
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** A bank-only test over one topic with `n` mcq questions at difficulty 3 (and optional extra fields). */
async function bankTest(n: number, test: Record<string, unknown> = {}, difficulty = 3) {
  const t = await call("/api/admin/topics", { body: { name: uniq("Bank topic") } });
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const q = await call("/api/admin/questions", {
      body: { topic_id: t.json.topic.id, type: "mcq_single", difficulty, prompt: `Bank question ${i} ${uniq("q")}?`, options: ["Right answer", "Wrong"], correct: 0 },
    });
    ids.push(q.json.question.id);
  }
  const created = await call("/api/admin/tests", {
    body: { title: uniq("Bank test"), source_mode: "bank_only", question_types: ["mcq_single"], max_questions: 30, followups_enabled: false, topics: [{ topic_id: t.json.topic.id }], ...test },
  });
  expect(created.status).toBe(201);
  const pub = await call(`/api/admin/tests/${created.json.test.id}/publish`, { body: {} });
  expect(pub.status).toBe(200);
  return { testId: created.json.test.id as string, topicId: t.json.topic.id as string, questionIds: ids };
}

async function invite(testId: string, body: Record<string, unknown> = {}) {
  const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Pat", email: email(), notify: false, ...body } });
  expect(inv.status).toBe(201);
  return inv.json as { token: string; session_id: string; cohort_id: string | null; team_id: string | null; person: { id: string } };
}

async function runAll(token: string, good = true) {
  let res = await taker.post(token, "/start");
  const items: any[] = [];
  while (res.json.item) {
    items.push(res.json.item);
    res = await taker.post(token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, good) });
  }
  return { items, last: res };
}

describe("ending a test early (End test)", () => {
  it("records the session as ended early with no score, keeps the answers and where it stopped", async () => {
    const { token, sessionId } = await setup({ test: { question_types: ["mcq_single"], followups_enabled: false } });
    let res = await taker.post(token, "/start");
    for (let i = 0; i < 2; i++) res = await taker.post(token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, true) });
    const openItem = res.json.item.id;
    const fin = await taker.post(token, "/finish");
    expect(fin.json).toMatchObject({ status: "ended", end_kind: "ended_early", results_shared: false });
    await waitForStatus(sessionId, "evaluated");

    const s = await row(sessionId);
    expect(s).toMatchObject({ end_kind: "ended_early", end_reason: "finished_early", score_visibility: "none", overall_score: null, ended_item_id: openItem });
    expect(Date.parse(s.ended_at)).toBeGreaterThanOrEqual(Date.parse(s.started_at)); // time used is kept
    const d = (await call(`/api/admin/sessions/${sessionId}`)).json;
    expect(d.overall_score).toBeNull();
    expect(d.overall_level).toBeNull();
    expect(d.topic_scores).toEqual([]);
    expect(d.report).toBeNull();
    expect(d.items.filter((i: any) => i.response !== null)).toHaveLength(2);
    expect(d.items.find((i: any) => i.id === openItem).status).toBe("skipped");

    // The taker sees no score or report.
    expect((await taker.get(token, "/report")).status).toBe(403);
    expect((await taker.get(token)).json).toMatchObject({ end_kind: "ended_early", results_shared: false });
  });

  it("a human score override never creates a score for an ended-early session", async () => {
    const { token, sessionId } = await setup({ test: { question_types: ["mcq_single"], followups_enabled: false } });
    const s = await taker.post(token, "/start");
    await taker.post(token, "/answer", { item_id: s.json.item.id, ...answerFor(s.json.item, true) });
    await taker.post(token, "/finish");
    await waitForStatus(sessionId, "evaluated");
    const d = (await call(`/api/admin/sessions/${sessionId}`)).json;
    const answered = d.items.find((i: any) => i.status === "graded");
    const o = await call(`/api/admin/items/${answered.id}`, { method: "PATCH", body: { score: 1 } });
    expect(o.status).toBe(200);
    expect(o.json.overall_score).toBeNull();
    expect((await row(sessionId)).overall_score).toBeNull();
  });
});

describe("time up", () => {
  it("walking away: scored for staff, marked left without finishing, hidden from the taker", async () => {
    const { token, sessionId } = await setup({ test: { purpose: "internal", question_types: ["mcq_single"], followups_enabled: false } });
    const s = await taker.post(token, "/start");
    await taker.post(token, "/answer", { item_id: s.json.item.id, ...answerFor(s.json.item, true) });
    // Last sign of life 20 minutes ago; the deadline passed (with grace) a minute ago.
    await env.DB.prepare("UPDATE sessions SET last_activity_at = ?, deadline_at = ? WHERE id = ?").bind(ago(20 * 60_000), ago(60_000), sessionId).run();
    const view = await taker.get(token);
    expect(view.json).toMatchObject({ status: "ended", end_kind: "time_up", results_shared: false });
    await waitForStatus(sessionId, "evaluated");
    const r = await row(sessionId);
    expect(r).toMatchObject({ end_kind: "left_without_finishing", score_visibility: "staff", end_reason: "time_up" });
    expect(r.overall_score).not.toBeNull();
    const d = (await call(`/api/admin/sessions/${sessionId}`)).json;
    expect(d.overall_score).not.toBeNull();
    expect(d.report).not.toBeNull();
    // Internal tests normally share the report; not this time.
    const rep = await taker.get(token, "/report");
    expect(rep.status).toBe(403);
    expect(JSON.stringify(rep.json)).not.toMatch(/overall_score/);
  });

  it("active at time up (heartbeat in the last 2 minutes): scored and shown as usual", async () => {
    const { token, sessionId } = await setup({ test: { purpose: "internal", question_types: ["mcq_single"], followups_enabled: false } });
    await taker.post(token, "/start");
    await setDeadline(sessionId, 60_000);
    const hb = await taker.post(token, "/heartbeat");
    expect(hb.status).toBe(200);
    expect(hb.json.remaining_seconds).toBeGreaterThan(0);
    await setDeadline(sessionId, -45_000);
    await taker.get(token);
    await waitForStatus(sessionId, "evaluated");
    expect(await row(sessionId)).toMatchObject({ end_kind: "time_up", score_visibility: "default" });
    expect((await taker.get(token, "/report")).status).toBe(200);
  });

  it("the cron sweep applies the same rule", async () => {
    const away = await setup({ test: { question_types: ["mcq_single"] } });
    await taker.post(away.token, "/start");
    await env.DB.prepare("UPDATE sessions SET last_activity_at = ?, deadline_at = ? WHERE id = ?").bind(ago(30 * 60_000), ago(5 * 60_000), away.sessionId).run();
    const here = await setup({ test: { question_types: ["mcq_single"] } });
    await taker.post(here.token, "/start");
    await env.DB.prepare("UPDATE sessions SET last_activity_at = ?, deadline_at = ? WHERE id = ?").bind(ago(6 * 60_000), ago(5 * 60_000), here.sessionId).run();
    expect(await closeExpiredSessions(env as any)).toBeGreaterThanOrEqual(2);
    expect(await row(away.sessionId)).toMatchObject({ end_kind: "left_without_finishing", score_visibility: "staff" });
    expect(await row(here.sessionId)).toMatchObject({ end_kind: "time_up", score_visibility: "default" });
  });

  it("answers and integrity events count as activity; the heartbeat stops once the test ends", async () => {
    const { token, sessionId } = await setup({ test: { question_types: ["mcq_single"] } });
    const s = await taker.post(token, "/start");
    await env.DB.prepare("UPDATE sessions SET last_activity_at = ? WHERE id = ?").bind(ago(60 * 60_000), sessionId).run();
    await taker.post(token, "/answer", { item_id: s.json.item.id, ...answerFor(s.json.item, true) });
    expect(Date.parse((await row(sessionId)).last_activity_at)).toBeGreaterThan(Date.now() - 60_000);
    await env.DB.prepare("UPDATE sessions SET last_activity_at = ? WHERE id = ?").bind(ago(60 * 60_000), sessionId).run();
    await taker.post(token, "/events", { events: [{ type: "blur" }] });
    expect(Date.parse((await row(sessionId)).last_activity_at)).toBeGreaterThan(Date.now() - 60_000);
    await taker.post(token, "/finish");
    expect((await taker.post(token, "/heartbeat")).status).toBe(409);
  });

  it("a completed test (question cap) is recorded as completed and shared normally", async () => {
    const { token, sessionId } = await setup({ test: { purpose: "internal", max_questions: 2, question_types: ["mcq_single"], followups_enabled: false } });
    await runAll(token);
    await waitForStatus(sessionId, "evaluated");
    expect(await row(sessionId)).toMatchObject({ end_kind: "completed", score_visibility: "default" });
    expect((await taker.get(token, "/report")).json).toMatchObject({ ready: true, end_kind: "completed", results_shared: true });
  });
});

describe("hidden results in My tests", () => {
  it("a participant who walked away sees no score and no report link", async () => {
    const user = await makeUser({ kind: "participant" });
    const { testId } = await setup({ test: { purpose: "internal", question_types: ["mcq_single"] }, publish: true });
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Me", email: user.email, delivery: "link", notify: false } });
    const s = await taker.post(inv.json.token, "/start");
    await taker.post(inv.json.token, "/answer", { item_id: s.json.item.id, ...answerFor(s.json.item, true) });
    await env.DB.prepare("UPDATE sessions SET last_activity_at = ?, deadline_at = ? WHERE id = ?").bind(ago(20 * 60_000), ago(60_000), inv.json.session_id).run();
    await taker.get(inv.json.token);
    await waitForStatus(inv.json.session_id, "evaluated");
    const mine = await req("/api/me/sessions", { cookie: user.cookie });
    const it = mine.json.sessions.find((x: any) => x.id === inv.json.session_id);
    expect(it).toMatchObject({ status: "ended", end_kind: "time_up", results_shared: false, overall_score: null, action: null, report_available_to_you: false });
    expect((await req(`/api/me/sessions/${inv.json.session_id}/report`, { cookie: user.cookie })).status).toBe(403);
  });
});

describe("retakes and the no-repeat rule (FR-56)", () => {
  it("a fresh invitation never repeats a question the person has seen, and the bank simply runs out", async () => {
    const { testId, questionIds } = await bankTest(5);
    const who = email("retake");
    const first = await invite(testId, { email: who });
    const a = await runAll(first.token);
    await taker.post(first.token, "/finish");
    const second = await invite(testId, { email: who });
    expect(second.person.id).toBe(first.person.id);
    const b = await runAll(second.token);
    const seenA = a.items.map((i) => i.prompt);
    const seenB = b.items.map((i) => i.prompt);
    expect(seenA.length + seenB.length).toBeLessThanOrEqual(questionIds.length);
    expect(seenA.filter((p) => seenB.includes(p))).toEqual([]);
    const { results } = await env.DB.prepare("SELECT question_id FROM exposures WHERE person_id = ?").bind(first.person.id).all<any>();
    expect(new Set(results.map((r) => r.question_id)).size).toBe(results.length);
  });

  it("the database refuses a second exposure of the same question to the same person", async () => {
    const { testId, questionIds } = await bankTest(1);
    const inv = await invite(testId);
    await taker.post(inv.token, "/start");
    await expect(
      env.DB.prepare("INSERT INTO exposures (question_id, person_id, session_id) VALUES (?, ?, ?)").bind(questionIds[0], inv.person.id, inv.session_id).run(),
    ).rejects.toThrow(/UNIQUE/);
  });

  it("two sessions of the same person starting at once never get the same question and never error", async () => {
    const { testId } = await bankTest(2);
    const who = email("twin");
    const [a, b] = [await invite(testId, { email: who }), await invite(testId, { email: who })];
    const [ra, rb] = await Promise.all([taker.post(a.token, "/start"), taker.post(b.token, "/start")]);
    expect(ra.status).toBe(200);
    expect(rb.status).toBe(200);
    expect(ra.json.item?.prompt).not.toBe(rb.json.item?.prompt);
  });

  it("someone else can still be served the questions", async () => {
    const { testId } = await bankTest(2);
    for (let i = 0; i < 2; i++) {
      const { items } = await runAll((await invite(testId)).token);
      expect(items).toHaveLength(2);
    }
  });
});

describe("adaptive path and the calibration log (FR-59..63)", () => {
  it("stores a seed and logs one decision per question: random first, then the engine, with what was served", async () => {
    const { token, sessionId } = await setup({ test: { max_questions: 6, question_types: ["mcq_single", "matching"], followups_enabled: false } });
    const { items } = await runAll(token);
    expect(items).toHaveLength(6);
    const s = await row(sessionId);
    expect(s.seed).toMatch(/^[0-9a-f]{32}$/);
    const { results } = await env.DB.prepare("SELECT * FROM calibration_decisions WHERE session_id = ? ORDER BY seq").bind(sessionId).all<any>();
    expect(results).toHaveLength(6);
    expect(results[0]).toMatchObject({ source: "random" });
    expect(results.slice(1).every((r) => r.source === "engine")).toBe(true);
    for (const r of results) {
      const t = JSON.parse(r.target_json);
      expect(r.served_question_id).toBeTruthy();
      expect(["T1", "T2", "T3", "T4", "live"]).toContain(r.served_tier);
      expect(Math.abs(r.served_difficulty - t.difficulty)).toBeLessThanOrEqual(1);
    }
    expect(Math.abs(JSON.parse(results[0].target_json).difficulty - 3)).toBeLessThanOrEqual(1);
    const d = (await call(`/api/admin/sessions/${sessionId}`)).json;
    expect(d.calibration).toHaveLength(6);
    expect(d.calibration[1]).toMatchObject({ source: "engine", recommended: { difficulty: expect.any(Number) }, served: { tier: expect.any(String) } });
    expect(d.exposure.questions).toHaveLength(6);
    expect(d.exposure).toMatchObject({ window_days: 90, soft_cap: 3 });
  });

  it("with the agent runtime on, the (mock) Calibrator agent decides and every run is logged", async () => {
    const { token, sessionId } = await setup({ test: { max_questions: 4, question_types: ["mcq_single"], followups_enabled: false, agent_runtime: "on" } });
    await runAll(token);
    const { results } = await env.DB.prepare("SELECT source FROM calibration_decisions WHERE session_id = ? ORDER BY seq").bind(sessionId).all<any>();
    expect(results.map((r) => r.source)).toEqual(["random", "agent", "agent", "agent"]);
    const runs = await env.DB.prepare("SELECT outcome, prompt_version FROM agent_runs WHERE session_id = ?").bind(sessionId).all<any>();
    expect(runs.results).toHaveLength(3);
    expect(runs.results.every((r) => r.outcome === "ok")).toBe(true);
  });

  it("an agent error falls back to the engine's recommendation", async () => {
    const state: CalibratorState = {
      seed: "x", topics: [{ topicId: "t", weight: 1, subtopicIds: [] }], allowedTypes: ["mcq_single"], startDifficulty: 3,
      asked: [{ topicId: "t", subtopicId: null, type: "mcq_single", difficulty: 3, isFollowup: false, score: 1 }],
      remainingMs: 3_600_000, maxQuestions: 10, exhaustedTopics: new Set(), surpriseRate: 0, pastSurprises: [null],
    };
    const out = await calibrate({ ...env, LLM_CALIBRATOR: "mock:fail" } as any, state, { runtime: "on", sessionId: "none" });
    expect(out).toMatchObject({ source: "engine", fallbackReason: "llm_error" });
    expect(out!.target.difficulty).toBe(out!.analysis.rec.difficulty);
    const ok = await calibrate(env as any, state, { runtime: "on", sessionId: "none" });
    expect(ok).toMatchObject({ source: "agent", fallbackReason: null, violations: [] });
  });

  it("surprise rate is limited to 0–0.2 on the test", async () => {
    const t = await call("/api/admin/topics", { body: { name: uniq("Rate") } });
    const bad = await call("/api/admin/tests", { body: { title: "x", surprise_rate: 0.5, topics: [{ topic_id: t.json.topic.id }] } });
    expect(bad.status).toBe(422);
    const ok = await call("/api/admin/tests", { body: { title: "x", surprise_rate: 0.05, topics: [{ topic_id: t.json.topic.id }] } });
    expect(ok.json.test).toMatchObject({ surprise_rate: 0.05, exposure_window_days: 90, exposure_soft_cap: 3 });
    const upd = await call(`/api/admin/tests/${ok.json.test.id}`, { method: "PATCH", body: { surprise_rate: 0.2 } });
    expect(upd.json.test.surprise_rate).toBe(0.2);
  });
});

describe("exposure control (FR-57)", () => {
  it("prefers the question least exposed to the session's cohort", async () => {
    const cohort = (await call("/api/admin/cohorts", { body: { name: uniq("Campus drive") } })).json.cohort;
    const { testId, questionIds } = await bankTest(2, { default_cohort_id: cohort.id });
    // Three other people in the cohort already saw the first question.
    for (let i = 0; i < 3; i++) {
      const other = await invite(testId);
      await env.DB.prepare("INSERT INTO exposures (question_id, person_id, session_id, cohort_id) VALUES (?, ?, ?, ?)")
        .bind(questionIds[0], other.person.id, other.session_id, cohort.id).run();
    }
    const inv = await invite(testId);
    expect(inv.cohort_id).toBe(cohort.id);
    const first = await taker.post(inv.token, "/start");
    const item = await env.DB.prepare("SELECT question_id FROM session_items WHERE id = ?").bind(first.json.item.id).first<any>();
    expect(item.question_id).toBe(questionIds[1]);
    const dec = await env.DB.prepare("SELECT served_tier FROM calibration_decisions WHERE session_id = ?").bind(inv.session_id).first<any>();
    expect(["T1", "T2"]).toContain(dec.served_tier); // under the cap (the random first level may be one off)
    // Over the cap is still served rather than stalling.
    const next = await taker.post(inv.token, "/answer", { item_id: first.json.item.id, ...answerFor(first.json.item, true) });
    expect(next.json.item).not.toBeNull();
    const dec2 = await env.DB.prepare("SELECT served_tier FROM calibration_decisions WHERE session_id = ? AND seq = 2").bind(inv.session_id).first<any>();
    expect(["T3", "T4"]).toContain(dec2.served_tier);
  });

  it("exposure counts outside the cohort and team do not hold a question back", async () => {
    const { testId, questionIds } = await bankTest(2);
    for (let i = 0; i < 3; i++) {
      const other = await invite(testId);
      await env.DB.prepare("INSERT INTO exposures (question_id, person_id, session_id) VALUES (?, ?, ?)").bind(questionIds[0], other.person.id, other.session_id).run();
    }
    const inv = await invite(testId);
    const first = await taker.post(inv.token, "/start");
    const dec = await env.DB.prepare("SELECT served_tier FROM calibration_decisions WHERE session_id = ?").bind(inv.session_id).first<any>();
    expect(["T1", "T2"]).toContain(dec.served_tier); // under the cap (the random first level may be one off)
    expect(first.json.item).not.toBeNull();
  });

  it("never stalls: a bank-only test serves another allowed type rather than ending", async () => {
    const { testId } = await bankTest(3, { question_types: ["mcq_single", "text", "ordering"] });
    const { items, last } = await runAll((await invite(testId)).token);
    expect(items).toHaveLength(3);
    expect(items.every((i) => i.type === "mcq_single")).toBe(true);
    expect(last.json.end_reason).toBe("exhausted");
  });

  it("bank-only: questions outside the guardrail envelope are never served (REQUIREMENTS §5.4)", async () => {
    const { testId } = await bankTest(2, { start_difficulty: 5 }, 1);
    const { items, last } = await runAll((await invite(testId)).token);
    expect(items).toHaveLength(0);
    expect(last.json.end_reason).toBe("exhausted");
  });
});

describe("cohorts and teams", () => {
  it("staff with cohorts.manage create and edit them; others can't", async () => {
    const manager = await makeUser({ permissions: ["cohorts.manage"] });
    const other = await makeUser({ permissions: ["tests.manage"] });
    const name = uniq("Batch");
    const c = await req("/api/admin/cohorts", { cookie: manager.cookie, body: { name, kind: "batch", starts_on: "2026-12-01" } });
    expect(c.status).toBe(201);
    expect(c.json.cohort).toMatchObject({ name, kind: "batch", archived: false });
    expect((await req("/api/admin/cohorts", { cookie: manager.cookie, body: { name } })).status).toBe(409);
    expect((await req("/api/admin/cohorts", { cookie: other.cookie, body: { name: uniq("x") } })).status).toBe(403);
    expect((await req("/api/admin/cohorts", { cookie: other.cookie })).status).toBe(403);
    const p = await req(`/api/admin/cohorts/${c.json.cohort.id}`, { cookie: manager.cookie, method: "PATCH", body: { archived: true } });
    expect(p.json.cohort.archived).toBe(true);
    const t = await req("/api/admin/teams", { cookie: manager.cookie, body: { name: uniq("Platform") } });
    expect(t.status).toBe(201);
    expect((await req("/api/admin/teams", { cookie: manager.cookie })).json.teams.some((x: any) => x.id === t.json.team.id)).toBe(true);
    expect((await req("/api/admin/teams", { cookie: other.cookie, body: { name: uniq("y") } })).status).toBe(403);
  });

  it("invitations take a cohort and a team; later invitations reuse the person's team", async () => {
    const cohort = (await call("/api/admin/cohorts", { body: { name: uniq("Drive") } })).json.cohort;
    const team = (await call("/api/admin/teams", { body: { name: uniq("Team") } })).json.team;
    const { testId } = await setup({ test: { question_types: ["mcq_single"] } });
    const who = email("emp");
    const a = await invite(testId, { email: who, kind: "employee", delivery: "link", cohort_id: cohort.id, team_id: team.id });
    expect(a).toMatchObject({ cohort_id: cohort.id, team_id: team.id });
    const b = await invite(testId, { email: who, delivery: "link" });
    expect(b.team_id).toBe(team.id);
    expect(b.cohort_id).toBeNull();
    const s = await taker.post(a.token, "/start");
    const exp = await env.DB.prepare("SELECT cohort_id, team_id FROM exposures WHERE session_id = ?").bind(a.session_id).first<any>();
    expect(s.json.item).not.toBeNull();
    expect(exp).toMatchObject({ cohort_id: cohort.id, team_id: team.id });
    const d = (await call(`/api/admin/sessions/${a.session_id}`)).json;
    expect(d.session).toMatchObject({ cohort_name: cohort.name, team_name: team.name });
    expect((await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "x", email: email(), cohort_id: "nope" } })).status).toBe(422);
    const moved = await call(`/api/admin/people/${a.person.id}/team`, { method: "PUT", body: { team_id: null } });
    expect(moved.status).toBe(200);
    expect((await invite(testId, { email: who, delivery: "link" })).team_id).toBeNull();
  });
});
