/**
 * Bug-hunting suite: each test states the behaviour the requirements call for, aimed at edge cases,
 * races, timing, access control and data leaks. A failure here is a bug to triage, not a flaky test.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { closeExpiredSessions } from "../src/services/session";
import { answerFor, call, setDeadline, setup, taker, uniq, waitForStatus } from "./helpers";

const KEY_FIELDS = ["correct", "pairs", "order", "rubric", "reference_answer", "explanation", "answer_key", "answer_key_json", "score", "feedback"];

function deepKeys(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => deepKeys(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) (out.add(k), deepKeys(x, out));
  return out;
}

describe("security and data leaks", () => {
  it("never sends answer keys, grades or feedback to the test taker, for any question type", async () => {
    const { token } = await setup({ test: { max_questions: 12, followups_enabled: false } });
    let res = await taker.post(token, "/start");
    const types = new Set<string>();
    for (let i = 0; i < 12 && res.json.item; i++) {
      types.add(res.json.item.type);
      const keys = deepKeys(res.json);
      for (const k of KEY_FIELDS) expect(keys.has(k), `${res.json.item.type} response leaks "${k}"`).toBe(false);
      res = await taker.post(token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, true) });
    }
    expect(types.size).toBeGreaterThanOrEqual(4);
  });

  it("never shows an ordering question already in the correct order", async () => {
    const { token } = await setup({ test: { question_types: ["ordering"], max_questions: 10 } });
    let res = await taker.post(token, "/start");
    for (let i = 0; i < 10 && res.json.item; i++) {
      expect(res.json.item.items).not.toEqual(["Step one", "Step two", "Step three", "Step four"]);
      res = await taker.post(token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, true) });
    }
  });

  it("does not let one invitation answer another session's question", async () => {
    const a = await setup();
    const b = await setup();
    const ra = await taker.post(a.token, "/start");
    await taker.post(b.token, "/start");
    const cross = await taker.post(b.token, "/answer", { item_id: ra.json.item.id, selected: 0, text: "x" });
    expect(cross.status).toBe(404);
  });

  it("requires the admin key on every admin route", async () => {
    const routes: [string, string][] = [
      ["GET", "/api/admin/config/llm"], ["GET", "/api/admin/topics"], ["POST", "/api/admin/topics"], ["GET", "/api/admin/questions"],
      ["POST", "/api/admin/questions/generate"], ["GET", "/api/admin/tests"], ["POST", "/api/admin/tests"], ["GET", "/api/admin/sessions/x"],
      ["POST", "/api/admin/sessions/x/reevaluate"], ["PATCH", "/api/admin/items/x"], ["DELETE", "/api/admin/topics/x"],
    ];
    for (const [method, path] of routes) {
      const r = await call(path, { method, admin: false, ...(method === "GET" || method === "DELETE" ? {} : { body: {} }) });
      expect(r.status, `${method} ${path}`).toBe(401);
    }
  });

  it("never returns the invitation token hash from admin APIs", async () => {
    const { testId, sessionId } = await setup();
    expect(JSON.stringify((await call(`/api/admin/tests/${testId}/sessions`)).json)).not.toMatch(/token/);
    expect(JSON.stringify((await call(`/api/admin/sessions/${sessionId}`)).json)).not.toMatch(/token_hash/);
  });

  it("keeps the detailed report from the taker when the test only allows a summary", async () => {
    const { token, sessionId } = await setup({ test: { report_visibility: "candidate_summary", max_questions: 2, question_types: ["mcq_single"] } });
    let res = await taker.post(token, "/start");
    while (res.json.item) res = await taker.post(token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, true) });
    await waitForStatus(sessionId, "evaluated");
    const r = await taker.get(token, "/report");
    expect(r.status).toBe(200);
    expect(r.json.report.topics).toBeUndefined();
    expect(r.json.report.learning_plan).toBeUndefined();
    expect(JSON.stringify(r.json)).not.toMatch(/recommendation|strengths|concerns/i);
  });

  it("rejects malformed and oversized invitation tokens without a server error", async () => {
    for (const t of ["x", "a".repeat(101), "%00%00%00%00%00%00%00%00%00%00%00", "../../../../../../../etc/passwd"]) {
      const r = await taker.get(encodeURIComponent(t));
      expect([404]).toContain(r.status);
    }
  });
});

describe("session lifecycle and timing", () => {
  it("cannot start a revoked invitation", async () => {
    const { token, sessionId } = await setup();
    expect((await call(`/api/admin/sessions/${sessionId}/revoke`, { body: {} })).status).toBe(200);
    expect((await taker.post(token, "/start")).status).toBe(410);
  });

  it("cannot start an expired invitation", async () => {
    const { token, sessionId } = await setup();
    await env.DB.prepare("UPDATE sessions SET invite_expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), sessionId).run();
    expect((await taker.post(token, "/start")).status).toBe(410);
  });

  it("cannot start a test that was archived after the invitation was sent", async () => {
    const { token, testId } = await setup();
    await call(`/api/admin/tests/${testId}/archive`, { body: {} });
    expect((await taker.post(token, "/start")).status).toBe(409);
  });

  it("starting twice keeps the same deadline and the same open question", async () => {
    const { token } = await setup();
    const a = await taker.post(token, "/start");
    const b = await taker.post(token, "/start");
    expect(b.json.deadline_at).toBe(a.json.deadline_at);
    expect(b.json.item.id).toBe(a.json.item.id);
  });

  it("rejects answers after the deadline plus grace period and ends the session", async () => {
    const { token, sessionId } = await setup();
    const s = await taker.post(token, "/start");
    await setDeadline(sessionId, -60_000);
    const r = await taker.post(token, "/answer", { item_id: s.json.item.id, ...answerFor(s.json.item, true) });
    expect(r.status).toBe(409);
    const row = await env.DB.prepare("SELECT status, end_reason FROM sessions WHERE id = ?").bind(sessionId).first<any>();
    expect(["completed", "evaluating", "evaluated"]).toContain(row.status);
    expect(row.end_reason).toBe("time_up");
  });

  it("accepts an answer sent within the grace period, then ends the session", async () => {
    const { token, sessionId } = await setup();
    const s = await taker.post(token, "/start");
    await setDeadline(sessionId, -5_000);
    const r = await taker.post(token, "/answer", { item_id: s.json.item.id, ...answerFor(s.json.item, true) });
    expect(r.status).toBe(200);
    expect(r.json.item).toBeNull();
    const it = await env.DB.prepare("SELECT status FROM session_items WHERE id = ?").bind(s.json.item.id).first<any>();
    expect(it.status).toBe("graded");
  });

  it("the cron sweep closes timed-out sessions and expires old invitations", async () => {
    const running = await setup();
    await taker.post(running.token, "/start");
    await setDeadline(running.sessionId, -10 * 60_000);
    const idle = await setup();
    await env.DB.prepare("UPDATE sessions SET invite_expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), idle.sessionId).run();
    expect(await closeExpiredSessions(env as any)).toBeGreaterThanOrEqual(1);
    await waitForStatus(running.sessionId, "evaluated");
    const i = await env.DB.prepare("SELECT status FROM sessions WHERE id = ?").bind(idle.sessionId).first<any>();
    expect(i.status).toBe("expired");
  });

  it("finishing twice is harmless", async () => {
    const { token } = await setup();
    await taker.post(token, "/start");
    expect((await taker.post(token, "/finish")).status).toBe(200);
    const again = await taker.post(token, "/finish");
    expect(again.status).toBeLessThan(500);
  });

  it("does not record integrity events after the session has ended", async () => {
    const { token, sessionId } = await setup();
    await taker.post(token, "/start");
    await taker.post(token, "/finish");
    expect((await taker.post(token, "/events", { events: [{ type: "blur" }] })).status).toBe(409);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM session_events WHERE session_id = ?").bind(sessionId).first<any>();
    expect(n.n).toBe(0);
  });

  it("caps integrity events at 500 per session", async () => {
    const { token, sessionId } = await setup();
    await taker.post(token, "/start");
    for (let i = 0; i < 11; i++) await taker.post(token, "/events", { events: Array.from({ length: 50 }, () => ({ type: "blur" })) });
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM session_events WHERE session_id = ?").bind(sessionId).first<any>();
    expect(n.n).toBe(500);
  });

  it("never asks more primary questions than max_questions, and follow-ups do not count", async () => {
    const { token, sessionId } = await setup({ test: { max_questions: 3, question_types: ["text"], max_followups: 2 } });
    let res = await taker.post(token, "/start");
    let guard = 0;
    while (res.json.item && guard++ < 20) res = await taker.post(token, "/answer", { item_id: res.json.item.id, text: "partial" });
    const rows = await env.DB.prepare("SELECT parent_item_id FROM session_items WHERE session_id = ?").bind(sessionId).all<any>();
    expect(rows.results.filter((r) => !r.parent_item_id)).toHaveLength(3);
    expect(rows.results.some((r) => r.parent_item_id)).toBe(true);
  });

  it("respects max_followups: no chain longer than the limit", async () => {
    const { token, sessionId } = await setup({ test: { max_questions: 2, question_types: ["text"], max_followups: 2 } });
    let res = await taker.post(token, "/start");
    let guard = 0;
    while (res.json.item && guard++ < 20) res = await taker.post(token, "/answer", { item_id: res.json.item.id, text: "partial" });
    const rows = (await env.DB.prepare("SELECT id, parent_item_id FROM session_items WHERE session_id = ?").bind(sessionId).all<any>()).results;
    const depth = (r: any): number => (r.parent_item_id ? 1 + depth(rows.find((x) => x.id === r.parent_item_id)) : 0);
    expect(Math.max(...rows.map(depth))).toBeLessThanOrEqual(2);
  });

  it("asks no follow-ups when they are disabled", async () => {
    const { token, sessionId } = await setup({ test: { max_questions: 3, question_types: ["text"], followups_enabled: false } });
    let res = await taker.post(token, "/start");
    while (res.json.item) res = await taker.post(token, "/answer", { item_id: res.json.item.id, text: "partial" });
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM session_items WHERE session_id = ? AND parent_item_id IS NOT NULL").bind(sessionId).first<any>();
    expect(n.n).toBe(0);
  });

  it("only uses the allowed question types", async () => {
    const { token, sessionId } = await setup({ test: { max_questions: 6, question_types: ["matching", "mcq_multi"], followups_enabled: false } });
    let res = await taker.post(token, "/start");
    while (res.json.item) res = await taker.post(token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, true) });
    const types = (await env.DB.prepare("SELECT DISTINCT type FROM session_items WHERE session_id = ?").bind(sessionId).all<any>()).results.map((r) => r.type);
    expect(types.sort()).toEqual(["matching", "mcq_multi"]);
  });

  it("only uses the sub-topics the test selected", async () => {
    const { token, sessionId, subIds } = await setup({ subtopics: ["Alpha", "Beta", "Gamma"], test: {} });
    // re-create the test with only two of the three sub-topics
    const allowed = subIds[0]!.slice(0, 2);
    await env.DB.prepare("UPDATE test_topics SET subtopic_ids_json = ? WHERE test_id = (SELECT test_id FROM sessions WHERE id = ?)").bind(JSON.stringify(allowed), sessionId).run();
    let res = await taker.post(token, "/start");
    for (let i = 0; i < 6 && res.json.item; i++) res = await taker.post(token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, true) });
    const used = (await env.DB.prepare("SELECT DISTINCT subtopic_id FROM session_items WHERE session_id = ?").bind(sessionId).all<any>()).results.map((r) => r.subtopic_id);
    for (const u of used) expect(allowed).toContain(u);
  });
});

describe("concurrency", () => {
  it("parallel /current calls open exactly one question", async () => {
    const { token, sessionId } = await setup();
    await env.DB.prepare("UPDATE sessions SET status = 'in_progress', started_at = ?, deadline_at = ? WHERE id = ?")
      .bind(new Date().toISOString(), new Date(Date.now() + 3600_000).toISOString(), sessionId).run();
    const results = await Promise.all(Array.from({ length: 6 }, () => taker.get(token, "/current")));
    const ids = new Set(results.map((r) => r.json.item?.id));
    expect(ids.size).toBe(1);
    const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM session_items WHERE session_id = ? AND status = 'presented'").bind(sessionId).first<any>();
    expect(open.n).toBe(1);
  });

  it("parallel answers to the same question are accepted once", async () => {
    const { token, sessionId } = await setup({ test: { question_types: ["mcq_single"] } });
    const s = await taker.post(token, "/start");
    const body = { item_id: s.json.item.id, ...answerFor(s.json.item, true) };
    const results = await Promise.all(Array.from({ length: 5 }, () => taker.post(token, "/answer", body)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM session_items WHERE session_id = ? AND status = 'presented'").bind(sessionId).first<any>();
    expect(open.n).toBe(1);
  });

  it("finishing while an answer is in flight leaves a consistent session", async () => {
    const { token, sessionId } = await setup({ test: { question_types: ["mcq_single"] } });
    const s = await taker.post(token, "/start");
    await Promise.all([taker.post(token, "/answer", { item_id: s.json.item.id, selected: 0 }), taker.post(token, "/finish")]);
    await waitForStatus(sessionId, "evaluated");
    const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM session_items WHERE session_id = ? AND status = 'presented'").bind(sessionId).first<any>();
    expect(open.n).toBe(0);
  });
});

describe("answer validation", () => {
  async function itemOf(type: string) {
    const { token } = await setup({ test: { question_types: [type], followups_enabled: false } });
    const s = await taker.post(token, "/start");
    return { token, item: s.json.item };
  }

  it("mcq_single: rejects an out-of-range option, an array, and a fraction", async () => {
    const { token, item } = await itemOf("mcq_single");
    for (const selected of [item.options.length, [0], 0.5, -1]) {
      expect((await taker.post(token, "/answer", { item_id: item.id, selected })).status, JSON.stringify(selected)).toBe(422);
    }
  });

  it("mcq_multi: rejects duplicates and out-of-range options", async () => {
    const { token, item } = await itemOf("mcq_multi");
    expect((await taker.post(token, "/answer", { item_id: item.id, selected: [0, 0] })).status).toBe(422);
    expect((await taker.post(token, "/answer", { item_id: item.id, selected: [item.options.length] })).status).toBe(422);
  });

  it("mcq_multi: selecting every option is not rewarded", async () => {
    const { token, item } = await itemOf("mcq_multi");
    await taker.post(token, "/answer", { item_id: item.id, selected: item.options.map((_: string, i: number) => i) });
    const row = await env.DB.prepare("SELECT score FROM session_items WHERE id = ?").bind(item.id).first<any>();
    expect(row.score).toBeLessThan(0.5);
  });

  it("matching: rejects more matches than left items and out-of-range targets", async () => {
    const { token, item } = await itemOf("matching");
    expect((await taker.post(token, "/answer", { item_id: item.id, matches: [...item.left.map(() => 0), 0] })).status).toBe(422);
    expect((await taker.post(token, "/answer", { item_id: item.id, matches: item.left.map(() => item.right.length) })).status).toBe(422);
  });

  it("matching: mapping every left item to the same right item scores at most one pair", async () => {
    const { token, item } = await itemOf("matching");
    await taker.post(token, "/answer", { item_id: item.id, matches: item.left.map(() => 0) });
    const row = await env.DB.prepare("SELECT score FROM session_items WHERE id = ?").bind(item.id).first<any>();
    expect(row.score).toBeLessThanOrEqual(1 / item.left.length + 1e-9);
  });

  it("ordering: rejects a partial or repeated order", async () => {
    const { token, item } = await itemOf("ordering");
    expect((await taker.post(token, "/answer", { item_id: item.id, order: [0, 1] })).status).toBe(422);
    expect((await taker.post(token, "/answer", { item_id: item.id, order: item.items.map(() => 0) })).status).toBe(422);
  });

  it("rejects invalid JSON with 400 and oversized text with 422", async () => {
    const { token, item } = await itemOf("text");
    expect((await call(`/api/session/${token}/answer`, { raw: "{not json", admin: false })).status).toBe(400);
    expect((await taker.post(token, "/answer", { item_id: item.id, text: "x".repeat(50_001) })).status).toBe(422);
  });

  it("an empty written answer is accepted and scores low", async () => {
    const { token, item } = await itemOf("text");
    expect((await taker.post(token, "/answer", { item_id: item.id, text: "" })).status).toBe(200);
    const row = await env.DB.prepare("SELECT score FROM session_items WHERE id = ?").bind(item.id).first<any>();
    expect(row.score ?? 0).toBeLessThan(0.5);
  });

  it("answering an already-answered question returns 409", async () => {
    const { token, item } = await itemOf("mcq_single");
    await taker.post(token, "/answer", { item_id: item.id, selected: 0 });
    expect((await taker.post(token, "/answer", { item_id: item.id, selected: 1 })).status).toBe(409);
  });
});

describe("admin console rules", () => {
  it("cannot edit or delete a published test", async () => {
    const { testId } = await setup();
    expect((await call(`/api/admin/tests/${testId}`, { method: "PATCH", body: { title: "x" } })).status).toBe(409);
    expect((await call(`/api/admin/tests/${testId}`, { method: "DELETE" })).status).toBe(409);
  });

  it("rejects a test that uses a sub-topic of a different topic", async () => {
    const a = await call("/api/admin/topics", { body: { name: uniq("A") } });
    const b = await call("/api/admin/topics", { body: { name: uniq("B") } });
    const bSub = await call("/api/admin/topics", { body: { name: "sub", parent_id: b.json.topic.id } });
    const r = await call("/api/admin/tests", { body: { title: "x", topics: [{ topic_id: a.json.topic.id, subtopic_ids: [bSub.json.topic.id] }] } });
    expect(r.status).toBe(422);
  });

  it("rejects a test that lists a sub-topic as a main topic", async () => {
    const a = await call("/api/admin/topics", { body: { name: uniq("A") } });
    const sub = await call("/api/admin/topics", { body: { name: "sub", parent_id: a.json.topic.id } });
    const r = await call("/api/admin/tests", { body: { title: "x", topics: [{ topic_id: sub.json.topic.id }] } });
    expect(r.status).toBe(422);
  });

  it("rejects a test that lists the same topic twice", async () => {
    const a = await call("/api/admin/topics", { body: { name: uniq("A") } });
    const r = await call("/api/admin/tests", { body: { title: "x", topics: [{ topic_id: a.json.topic.id }, { topic_id: a.json.topic.id }] } });
    expect(r.status).toBe(422);
  });

  it("rejects a question whose sub-topic belongs to another topic", async () => {
    const a = await call("/api/admin/topics", { body: { name: uniq("A") } });
    const b = await call("/api/admin/topics", { body: { name: uniq("B") } });
    const bSub = await call("/api/admin/topics", { body: { name: "sub", parent_id: b.json.topic.id } });
    const r = await call("/api/admin/questions", {
      body: { topic_id: a.json.topic.id, subtopic_id: bSub.json.topic.id, type: "mcq_single", difficulty: 2, prompt: "Which one?", options: ["a", "b"], correct: 0 },
    });
    expect(r.status).toBe(422);
  });

  it("cannot delete a topic that a test uses", async () => {
    const { topicIds } = await setup({ publish: false });
    expect((await call(`/api/admin/topics/${topicIds[0]}`, { method: "DELETE" })).status).toBe(409);
  });

  it("renaming a topic to another topic's name (different case) is rejected", async () => {
    const n = uniq("Name");
    await call("/api/admin/topics", { body: { name: n } });
    const other = await call("/api/admin/topics", { body: { name: uniq("Other") } });
    expect((await call(`/api/admin/topics/${other.json.topic.id}`, { method: "PATCH", body: { name: n.toUpperCase() } })).status).toBe(409);
  });

  // KNOWN BUG: publish counts every bank question in the topic, ignoring the sub-topics the test selected.
  it("bank-only publish requires active questions in the selected sub-topics", async () => {
    const t = await call("/api/admin/topics", { body: { name: uniq("Bank") } });
    const s1 = await call("/api/admin/topics", { body: { name: "One", parent_id: t.json.topic.id } });
    const s2 = await call("/api/admin/topics", { body: { name: "Two", parent_id: t.json.topic.id } });
    await call("/api/admin/questions", {
      body: { topic_id: t.json.topic.id, subtopic_id: s1.json.topic.id, type: "mcq_single", difficulty: 2, prompt: "Which one?", options: ["a", "b"], correct: 0 },
    });
    const test = await call("/api/admin/tests", { body: { title: "x", source_mode: "bank_only", topics: [{ topic_id: t.json.topic.id, subtopic_ids: [s2.json.topic.id] }] } });
    expect((await call(`/api/admin/tests/${test.json.test.id}/publish`, { body: {} })).status).toBe(409);
  });

  it("bank-only: a session ends when the bank runs out instead of repeating questions", async () => {
    const t = await call("/api/admin/topics", { body: { name: uniq("Small bank") } });
    for (let i = 0; i < 2; i++) {
      await call("/api/admin/questions", { body: { topic_id: t.json.topic.id, type: "mcq_single", difficulty: 3, prompt: `Question ${i}?`, options: ["a", "b"], correct: 0 } });
    }
    const test = await call("/api/admin/tests", { body: { title: "x", source_mode: "bank_only", max_questions: 10, topics: [{ topic_id: t.json.topic.id }] } });
    await call(`/api/admin/tests/${test.json.test.id}/publish`, { body: {} });
    const inv = await call(`/api/admin/tests/${test.json.test.id}/invitations`, { body: { name: "Bo", email: `${uniq("b").replace(/\s/g, "")}@example.com` } });
    let res = await taker.post(inv.json.token, "/start");
    const seen: string[] = [];
    while (res.json.item) {
      seen.push(res.json.item.prompt);
      res = await taker.post(inv.json.token, "/answer", { item_id: res.json.item.id, selected: 0 });
    }
    expect(seen).toHaveLength(2);
    expect(new Set(seen).size).toBe(2);
    expect(res.json.end_reason).toBe("exhausted");
  });

  it("a score override is reflected in the stored overall score", async () => {
    const { token, sessionId } = await setup({ test: { max_questions: 3, question_types: ["mcq_single"] } });
    let res = await taker.post(token, "/start");
    while (res.json.item) res = await taker.post(token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, false) });
    await waitForStatus(sessionId, "evaluated");
    const before = (await call(`/api/admin/sessions/${sessionId}`)).json;
    for (const it of before.items) await call(`/api/admin/items/${it.id}`, { method: "PATCH", body: { score: 1 } });
    const after = (await call(`/api/admin/sessions/${sessionId}`)).json;
    expect(after.session.overall_score).toBeGreaterThan(before.session.overall_score);
  });

  it("cannot override a question that was never answered", async () => {
    const { token, sessionId } = await setup();
    await taker.post(token, "/start");
    await taker.post(token, "/finish");
    await waitForStatus(sessionId, "evaluated");
    const d = (await call(`/api/admin/sessions/${sessionId}`)).json;
    const skipped = d.items.find((i: any) => i.status === "skipped");
    expect((await call(`/api/admin/items/${skipped.id}`, { method: "PATCH", body: { score: 1 } })).status).toBe(409);
  });

  it("re-evaluation with regrade keeps human overrides", async () => {
    const { token, sessionId } = await setup({ test: { max_questions: 2, question_types: ["text"], followups_enabled: false } });
    let res = await taker.post(token, "/start");
    while (res.json.item) res = await taker.post(token, "/answer", { item_id: res.json.item.id, text: "partial" });
    await waitForStatus(sessionId, "evaluated");
    const d = (await call(`/api/admin/sessions/${sessionId}`)).json;
    await call(`/api/admin/items/${d.items[0].id}`, { method: "PATCH", body: { score: 0.9 } });
    expect((await call(`/api/admin/sessions/${sessionId}/reevaluate?regrade=true`, { body: {} })).status).toBe(202);
    await waitForStatus(sessionId, "evaluated");
    const row = await env.DB.prepare("SELECT score, graded_by FROM session_items WHERE id = ?").bind(d.items[0].id).first<any>();
    expect(row).toMatchObject({ score: 0.9, graded_by: "human" });
  });

  it("a person who scores nothing gets a low score, not an empty one", async () => {
    const { token, sessionId } = await setup({ test: { max_questions: 3, question_types: ["mcq_single"] } });
    let res = await taker.post(token, "/start");
    while (res.json.item) res = await taker.post(token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, false) });
    await waitForStatus(sessionId, "evaluated");
    const s = (await call(`/api/admin/sessions/${sessionId}`)).json.session;
    expect(s.overall_score).not.toBeNull();
    expect(s.overall_score).toBeLessThan(4);
  });

  it("a person who answers nothing gets no score rather than a mid-range one", async () => {
    const { token, sessionId } = await setup();
    await taker.post(token, "/start");
    await taker.post(token, "/finish");
    await waitForStatus(sessionId, "evaluated");
    const s = (await call(`/api/admin/sessions/${sessionId}`)).json.session;
    expect(s.overall_score).toBeNull();
  });

  it("a strong candidate scores clearly higher than a weak one on the same test", async () => {
    const { testId } = await setup({ test: { max_questions: 12, question_types: ["mcq_single", "matching", "ordering"], followups_enabled: false } });
    const scores: number[] = [];
    for (const good of [true, false]) {
      const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "P", email: `${uniq("p").replace(/\s/g, "")}@example.com` } });
      let res = await taker.post(inv.json.token, "/start");
      while (res.json.item) res = await taker.post(inv.json.token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, good) });
      await waitForStatus(inv.json.session_id, "evaluated");
      scores.push((await call(`/api/admin/sessions/${inv.json.session_id}`)).json.session.overall_score);
    }
    expect(scores[0]! - scores[1]!).toBeGreaterThan(4);
    expect(scores[0]!).toBeGreaterThanOrEqual(6);
  });
});

describe("more edge cases", () => {
  // KNOWN BUG (same cause): such a test publishes, and every session ends at once with zero questions.
  it("bank-only test whose selected sub-topics have no questions still gives the person questions", async () => {
    const t = await call("/api/admin/topics", { body: { name: uniq("Bank2") } });
    const s1 = await call("/api/admin/topics", { body: { name: "One", parent_id: t.json.topic.id } });
    const s2 = await call("/api/admin/topics", { body: { name: "Two", parent_id: t.json.topic.id } });
    await call("/api/admin/questions", {
      body: { topic_id: t.json.topic.id, subtopic_id: s1.json.topic.id, type: "mcq_single", difficulty: 2, prompt: "Which one?", options: ["a", "b"], correct: 0 },
    });
    const test = await call("/api/admin/tests", { body: { title: "x", source_mode: "bank_only", topics: [{ topic_id: t.json.topic.id, subtopic_ids: [s2.json.topic.id] }] } });
    const pub = await call(`/api/admin/tests/${test.json.test.id}/publish`, { body: {} });
    if (pub.status === 409) return; // refused at publish time, so nobody can be invited to it
    const inv = await call(`/api/admin/tests/${test.json.test.id}/invitations`, { body: { name: "Al", email: `${uniq("a").replace(/\s/g, "")}@example.com` } });
    const res = await taker.post(inv.json.token, "/start");
    expect(res.json.item, "the person got no questions at all").not.toBeNull();
  });

  it("cannot invite to an archived test", async () => {
    const { testId } = await setup();
    await call(`/api/admin/tests/${testId}/archive`, { body: {} });
    expect((await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "x", email: "x@example.com" } })).status).toBe(409);
  });

  it("cannot re-evaluate a session that is still in progress", async () => {
    const { token, sessionId } = await setup();
    await taker.post(token, "/start");
    expect((await call(`/api/admin/sessions/${sessionId}/reevaluate`, { body: {} })).status).toBe(409);
  });

  it("cannot delete a question used in a session", async () => {
    const t = await call("/api/admin/topics", { body: { name: uniq("Del") } });
    const q = await call("/api/admin/questions", { body: { topic_id: t.json.topic.id, type: "mcq_single", difficulty: 3, prompt: "Which one?", options: ["a", "b"], correct: 0 } });
    const test = await call("/api/admin/tests", { body: { title: "x", source_mode: "bank_only", question_types: ["mcq_single"], topics: [{ topic_id: t.json.topic.id }] } });
    await call(`/api/admin/tests/${test.json.test.id}/publish`, { body: {} });
    const inv = await call(`/api/admin/tests/${test.json.test.id}/invitations`, { body: { name: "x", email: `${uniq("d").replace(/\s/g, "")}@example.com` } });
    await taker.post(inv.json.token, "/start");
    expect((await call(`/api/admin/questions/${q.json.question.id}`, { method: "DELETE" })).status).toBe(409);
  });

  it("rejects blank names and non-positive weights", async () => {
    expect((await call("/api/admin/topics", { body: { name: "   " } })).status).toBe(422);
    const a = await call("/api/admin/topics", { body: { name: uniq("W") } });
    expect((await call("/api/admin/tests", { body: { title: "x", topics: [{ topic_id: a.json.topic.id, weight: 0 }] } })).status).toBe(422);
    expect((await call("/api/admin/tests", { body: { title: "   ", topics: [{ topic_id: a.json.topic.id }] } })).status).toBe(422);
  });

  it("an invitation with a custom expiry expires on that day", async () => {
    const { testId } = await setup();
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "x", email: `${uniq("e").replace(/\s/g, "")}@example.com`, expires_in_days: 2 } });
    const days = (Date.parse(inv.json.invite_expires_at) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(1.9);
    expect(days).toBeLessThan(2.1);
  });

  it("the taker's report endpoint says 'not ready' while evaluation runs", async () => {
    const { token } = await setup({ test: { purpose: "internal", max_questions: 1, question_types: ["mcq_single"] } });
    const s = await taker.post(token, "/start");
    await taker.post(token, "/answer", { item_id: s.json.item.id, ...answerFor(s.json.item, true) });
    const r = await taker.get(token, "/report");
    expect([200, 202]).toContain(r.status);
    if (r.status === 202) expect(r.json.ready).toBe(false);
  });

  it("the progress number counts primary questions only", async () => {
    const { token } = await setup({ test: { question_types: ["text"], max_followups: 1, max_questions: 3 } });
    let res = await taker.post(token, "/start");
    const numbers: [number, boolean][] = [];
    while (res.json.item) {
      numbers.push([res.json.item.number, res.json.item.is_followup]);
      res = await taker.post(token, "/answer", { item_id: res.json.item.id, text: "partial" });
    }
    expect(numbers.filter(([, f]) => !f).map(([n]) => n)).toEqual([1, 2, 3]);
  });

  it("time left shown to the taker never exceeds the test duration", async () => {
    const { token } = await setup({ test: { duration_minutes: 10 } });
    const r = await taker.post(token, "/start");
    expect(r.json.remaining_seconds).toBeLessThanOrEqual(600);
    expect(r.json.remaining_seconds).toBeGreaterThan(590);
  });
});
