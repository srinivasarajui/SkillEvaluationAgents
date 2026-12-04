import { env, exports } from "cloudflare:workers";
import type { Env } from "../src/env";
import { startEvaluation } from "../src/services/session";
import { describe, expect, it } from "vitest";

const ADMIN = { Authorization: "Bearer test-admin-key", "Content-Type": "application/json" };

async function call(path: string, init: { method?: string; body?: unknown; admin?: boolean } = {}) {
  const res = await exports.default.fetch(`https://example.com${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: init.admin === false ? { "Content-Type": "application/json" } : ADMIN,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : null) as any };
}

async function waitForStatus(sessionId: string, wanted: string, ms = 10_000) {
  const until = Date.now() + ms;
  for (;;) {
    const s = await env.DB.prepare("SELECT status, error FROM sessions WHERE id = ?").bind(sessionId).first<{ status: string; error: string }>();
    if (s?.status === wanted) return s;
    if (s?.status === "failed" || Date.now() > until) throw new Error(`session status ${s?.status} (${s?.error ?? ""})`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Answer whatever item is shown; `good` picks the right answer for auto-graded items (mock agents). */
function answerFor(item: any, good: boolean) {
  switch (item.type) {
    case "mcq_single":
      return { selected: good ? item.options.findIndex((o: string) => o === "Right answer") : item.options.findIndex((o: string) => o !== "Right answer") };
    case "mcq_multi":
      return { selected: item.options.map((o: string, i: number) => [o, i]).filter(([o]: [string]) => good ? o.startsWith("Right") : o.startsWith("Wrong")).map(([, i]: [string, number]) => i) };
    case "matching":
      return { matches: item.left.map((l: string) => item.right.indexOf(({ Alpha: "First", Beta: "Second", Gamma: "Third" } as any)[l])).map((v: number, i: number) => good ? v : (v + 1) % item.right.length) };
    case "ordering": {
      const order = ["Step one", "Step two", "Step three", "Step four"].map((s) => item.items.indexOf(s));
      return { order: good ? order : [...order].reverse() };
    }
    case "text":
      return { text: good ? "Because of tradeoffs between performance and maintainability." : "no idea" };
    case "coding":
      return { code: good ? "def sum_list(xs):\n    return sum(xs)\n" : "" };
  }
}

describe("end-to-end adaptive evaluation (mock agents)", () => {
  it("runs topics → bank → test → invite → adaptive session → evaluation → report", async () => {
    // Catalog
    const ts = await call("/api/admin/topics", { body: { name: "TypeScript", description: "Language and type system" } });
    expect(ts.status).toBe(201);
    const generics = await call("/api/admin/topics", { body: { name: "Generics", parent_id: ts.json.topic.id } });
    const narrowing = await call("/api/admin/topics", { body: { name: "Narrowing", parent_id: ts.json.topic.id } });
    const sql = await call("/api/admin/topics", { body: { name: "SQL" } });
    expect((await call("/api/admin/topics", { body: { name: "typescript" } })).status).toBe(409);
    expect((await call("/api/admin/topics", { body: { name: "Deep", parent_id: generics.json.topic.id } })).status).toBe(422);

    // Bank: one manual question + AI-generated drafts
    const manual = await call("/api/admin/questions", {
      body: { topic_id: ts.json.topic.id, subtopic_id: generics.json.topic.id, type: "mcq_single", difficulty: 3, prompt: "Which is right?", options: ["Right answer", "No", "Nope"], correct: 0 },
    });
    expect(manual.status).toBe(201);
    expect((await call("/api/admin/questions", { body: { topic_id: ts.json.topic.id, type: "mcq_single", difficulty: 3, prompt: "Bad one", options: ["a", "b"], correct: 5 } })).status).toBe(422);
    const gen = await call("/api/admin/questions/generate", { body: { topic_id: sql.json.topic.id, type: "matching", difficulty: 2, count: 2 } });
    expect(gen.status).toBe(201);
    expect(gen.json.questions).toHaveLength(2);
    expect(gen.json.questions[0]).toMatchObject({ status: "draft", source: "ai", type: "matching" });

    // Test
    const test = await call("/api/admin/tests", {
      body: {
        title: "Backend engineer",
        purpose: "internal",
        duration_minutes: 30,
        max_questions: 8,
        topics: [
          { topic_id: ts.json.topic.id, weight: 2, subtopic_ids: [generics.json.topic.id, narrowing.json.topic.id] },
          { topic_id: sql.json.topic.id, weight: 1 },
        ],
      },
    });
    expect(test.status).toBe(201);
    expect(test.json.test.report_visibility).toBe("candidate_full");
    const testId = test.json.test.id;
    expect((await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "A", email: "a@example.com" } })).status).toBe(409);
    expect((await call(`/api/admin/tests/${testId}/publish`, { body: {} })).status).toBe(200);

    // Invite (identity never leaves the server to the LLM; token returned once)
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Asha", email: "Asha@Example.com", kind: "employee" } });
    expect(inv.status).toBe(201);
    const token = inv.json.token as string;
    const sessionId = inv.json.session_id as string;

    // Taker: intro, start, answer adaptively until the question cap
    const intro = await call(`/api/session/${token}`, { admin: false });
    expect(intro.json).toMatchObject({ status: "invited", person_name: "Asha" });
    expect(intro.json.test.topics[0].subtopics).toEqual(["Generics", "Narrowing"]);

    let res = await call(`/api/session/${token}/start`, { body: {}, admin: false });
    expect(res.status).toBe(200);
    const seen: any[] = [];
    let guard = 0;
    while (res.json.item && guard++ < 40) {
      const item = res.json.item;
      for (const k of ["correct", "rubric", "reference_answer", "pairs", "order", "explanation"]) expect(item).not.toHaveProperty(k); // FR-8
      seen.push(item);
      res = await call(`/api/session/${token}/answer`, { body: { item_id: item.id, ...answerFor(item, true) }, admin: false });
      expect(res.status).toBe(200);
    }
    expect(res.json.status).toBe("ended");
    expect(res.json.end_reason).toBe("max_questions");
    expect(seen.filter((i) => !i.is_followup)).toHaveLength(8);
    expect(new Set(seen.map((i) => i.type)).size).toBeGreaterThanOrEqual(4); // type rotation
    expect(new Set(seen.map((i) => i.topic))).toEqual(new Set(["TypeScript", "SQL"]));
    // answering an already-answered item is rejected
    expect((await call(`/api/session/${token}/answer`, { body: { item_id: seen[0].id, selected: 0 }, admin: false })).status).toBe(409);

    // Evaluation workflow → report
    await waitForStatus(sessionId, "evaluated");
    const detail = await call(`/api/admin/sessions/${sessionId}`);
    expect(detail.status).toBe(200);
    expect(detail.json.overall_score).toBeGreaterThan(5);
    expect(detail.json.topic_scores).toHaveLength(2);
    expect(detail.json.report.coverage.topics[0].subtopics_in_scope).toEqual(["Generics", "Narrowing"]);
    expect(detail.json.report.recommendation).toBeNull(); // internal test
    expect(detail.json.items.every((i: any) => i.status === "graded")).toBe(true);
    expect(JSON.stringify(detail.json)).not.toContain("token_hash");

    // Taker sees their own full report (internal test)
    const mine = await call(`/api/session/${token}/report`, { admin: false });
    expect(mine.status).toBe(200);
    expect(mine.json).toMatchObject({ ready: true, overall_score: detail.json.overall_score });
    expect(mine.json.report.learning_plan).toBeDefined();

    // Evaluator override recomputes scores
    const anItem = detail.json.items.find((i: any) => i.parent_item_id === null);
    const ov = await call(`/api/admin/items/${anItem.id}`, { method: "PATCH", body: { score: 0, feedback: "Reviewed: wrong." } });
    expect(ov.status).toBe(200);
    expect(ov.json.overall_score).toBeLessThan(detail.json.overall_score);
  });

  it("adapts difficulty down for weak answers and supports finishing early", async () => {
    const topic = await call("/api/admin/topics", { body: { name: "Kubernetes" } });
    const test = await call("/api/admin/tests", {
      body: { title: "K8s", duration_minutes: 20, question_types: ["mcq_single"], followups_enabled: false, topics: [{ topic_id: topic.json.topic.id }] },
    });
    expect(test.json.test.report_visibility).toBe("evaluator");
    await call(`/api/admin/tests/${test.json.test.id}/publish`, { body: {} });
    const inv = await call(`/api/admin/tests/${test.json.test.id}/invitations`, { body: { name: "Bo", email: "bo@example.com" } });
    const token = inv.json.token;

    let res = await call(`/api/session/${token}/start`, { body: {}, admin: false });
    const difficulties: number[] = [];
    for (let i = 0; i < 4; i++) {
      const it = await env.DB.prepare("SELECT difficulty FROM session_items WHERE id = ?").bind(res.json.item.id).first<{ difficulty: number }>();
      difficulties.push(it!.difficulty);
      res = await call(`/api/session/${token}/answer`, { body: { item_id: res.json.item.id, ...answerFor(res.json.item, false) }, admin: false });
    }
    // The first question is random around the start level (FR-59); wrong answers then bring the level down.
    expect(Math.abs(difficulties[0]! - 3)).toBeLessThanOrEqual(1);
    expect(difficulties[3]).toBeLessThan(3);

    const fin = await call(`/api/session/${token}/finish`, { body: {}, admin: false });
    expect(fin.json).toMatchObject({ status: "ended", end_reason: "finished_early", end_kind: "ended_early", results_shared: false });
    await waitForStatus(inv.json.session_id, "evaluated");
    // hiring test: taker can't see the report
    expect((await call(`/api/session/${token}/report`, { admin: false })).status).toBe(403);
    // Ending early gives no score at all; staff still see the answers and where it stopped.
    const d = await call(`/api/admin/sessions/${inv.json.session_id}`);
    expect(d.json.overall_score).toBeNull();
    expect(d.json.topic_scores).toEqual([]);
    expect(d.json.report).toBeNull();
    expect(d.json.session).toMatchObject({ end_kind: "ended_early", score_visibility: "none" });
    expect(d.json.items.filter((i: any) => i.status === "graded")).toHaveLength(4);
    expect(d.json.items.find((i: any) => i.status === "skipped")?.id).toBe(d.json.session.ended_item_id);
  });

  it("asks interview-style follow-ups after open answers", async () => {
    const topic = await call("/api/admin/topics", { body: { name: "System Design" } });
    const test = await call("/api/admin/tests", {
      body: { title: "SD", duration_minutes: 30, max_questions: 2, question_types: ["text"], max_followups: 1, topics: [{ topic_id: topic.json.topic.id }] },
    });
    await call(`/api/admin/tests/${test.json.test.id}/publish`, { body: {} });
    const inv = await call(`/api/admin/tests/${test.json.test.id}/invitations`, { body: { name: "Cy", email: "cy@example.com" } });
    const token = inv.json.token;

    let res = await call(`/api/session/${token}/start`, { body: {}, admin: false });
    // partial answer → mock grader proposes one follow-up
    res = await call(`/api/session/${token}/answer`, { body: { item_id: res.json.item.id, text: "performance matters" }, admin: false });
    expect(res.json.item.is_followup).toBe(true);
    expect(res.json.item.prompt).toMatch(/why/i);
    // a follow-up never gets its own follow-up when max_followups = 1
    res = await call(`/api/session/${token}/answer`, { body: { item_id: res.json.item.id, text: "latency vs cost" }, admin: false });
    expect(res.json.item.is_followup).toBe(false);
    expect(res.json.item.number).toBe(2);
  });

  it("PATCH keeps unsent test settings; re-inviting keeps the person's kind", async () => {
    const topic = await call("/api/admin/topics", { body: { name: "Go" } });
    const test = await call("/api/admin/tests", {
      body: { title: "Go", purpose: "internal", duration_minutes: 90, source_mode: "ai_only", followups_enabled: false, question_types: ["text"], topics: [{ topic_id: topic.json.topic.id }] },
    });
    const id = test.json.test.id;
    const p = await call(`/api/admin/tests/${id}`, { method: "PATCH", body: { title: "Go (renamed)" } });
    expect(p.status).toBe(200);
    expect(p.json.test).toMatchObject({ title: "Go (renamed)", purpose: "internal", duration_minutes: 90, source_mode: "ai_only", followups_enabled: false, question_types: ["text"] });

    expect((await call(`/api/admin/tests/${id}/publish`, { body: {} })).status).toBe(200);
    await call(`/api/admin/tests/${id}/invitations`, { body: { name: "Di", email: "di@example.com", kind: "employee" } });
    await call(`/api/admin/tests/${id}/invitations`, { body: { name: "Di", email: "di@example.com" } });
    const person = await env.DB.prepare("SELECT kind FROM people WHERE email = ?").bind("di@example.com").first<{ kind: string }>();
    expect(person!.kind).toBe("employee");
  });

  it("marks the session failed when the evaluation workflow cannot start", async () => {
    const topic = await call("/api/admin/topics", { body: { name: "Rust" } });
    const test = await call("/api/admin/tests", { body: { title: "Rust", question_types: ["mcq_single"], topics: [{ topic_id: topic.json.topic.id }] } });
    await call(`/api/admin/tests/${test.json.test.id}/publish`, { body: {} });
    const inv = await call(`/api/admin/tests/${test.json.test.id}/invitations`, { body: { name: "Ed", email: "ed@example.com" } });
    const broken = { ...env, EVALUATION_WORKFLOW: { create: async () => { throw new Error("quota exceeded"); } } } as unknown as Env;
    await expect(startEvaluation(broken, inv.json.session_id)).rejects.toThrow("quota exceeded");
    const s = await env.DB.prepare("SELECT status, error FROM sessions WHERE id = ?").bind(inv.json.session_id).first<{ status: string; error: string }>();
    expect(s).toMatchObject({ status: "failed" });
    expect(s!.error).toMatch(/quota exceeded/);
  });

  it("protects the admin API and validates tokens", async () => {
    expect((await exports.default.fetch("https://example.com/api/admin/topics")).status).toBe(401);
    expect((await exports.default.fetch("https://example.com/api/admin/topics", { headers: { Authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await call("/api/session/not-a-real-token-but-long-enough", { admin: false })).status).toBe(404);
  });
});
