import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { judgeVerdict, mockVerdict } from "../src/agents/bankAuthor";
import type { QuestionBody } from "../src/lib/questions";
import {
  allocateSlots, batchSlots, checkBatch, gapSlots, largestRemainder, levelCounts, setScopeChecker, structuralProblems, summarisePlan,
  type BuildItemRow,
} from "../src/services/bank";
import { DUPLICATE_THRESHOLD, jaccard, minhash, minhashSimilarity, nearest, shingles } from "../src/services/dedup";
import { fitItem, proposeDuplicates, proposeForQuestions, type QuestionStat } from "../src/services/steward";
import { call, makeUser, req, uniq } from "./helpers";

// ---- Helpers ---------------------------------------------------------------------------------------------
async function topic(subs: string[] = []) {
  const t = await call("/api/admin/topics", { body: { name: uniq("Topic"), description: "Core ideas." } });
  const subIds: string[] = [];
  for (const s of subs) subIds.push((await call("/api/admin/topics", { body: { name: s, parent_id: t.json.topic.id } })).json.topic.id);
  return { id: t.json.topic.id as string, subIds };
}

async function waitBuild(id: string, ms = 20_000) {
  const until = Date.now() + ms;
  for (;;) {
    const r = await call(`/api/admin/bank/builds/${id}`);
    if (!["queued", "running"].includes(r.json.build.status)) return r.json;
    if (Date.now() > until) throw new Error(`build still ${r.json.build.status}`);
    await new Promise((res) => setTimeout(res, 50));
  }
}

const mcq = (prompt: string, difficulty = 3): QuestionBody => ({
  type: "mcq_single", prompt, difficulty, focus: "knowledge", options: ["One", "Two", "Three", "Four"], correct: 0, explanation: "",
});

async function insertQuestion(topicId: string, prompt: string, fields: Record<string, unknown> = {}) {
  const id = `q_${crypto.randomUUID().slice(0, 12)}`;
  const f = { status: "active", difficulty: 3, type: "mcq_single", subtopic_id: null, ...fields };
  await env.DB.prepare(
    `INSERT INTO questions (id, topic_id, subtopic_id, type, difficulty, prompt, content_json, answer_key_json, status, source)
     VALUES (?, ?, ?, ?, ?, ?, '{"options":["One","Two","Three","Four"]}', '{"correct":0,"explanation":""}', ?, 'manual')`,
  ).bind(id, topicId, f.subtopic_id, f.type, f.difficulty, prompt, f.status).run();
  return id;
}

afterEach(() => setScopeChecker(null));

// ---- Planning (pure) -------------------------------------------------------------------------------------
describe("build planning", () => {
  it("apportions by largest remainder", () => {
    expect(largestRemainder([1, 1, 1], 10)).toEqual([4, 3, 3]);
    expect(largestRemainder([0, 2, 1], 3)).toEqual([0, 2, 1]);
    expect(largestRemainder([1, 1], 0)).toEqual([0, 0]);
  });

  it("spreads levels: range, explicit and balanced", () => {
    expect(levelCounts({ mode: "range", min: 1, max: 5 }, 20)).toEqual([4, 4, 4, 4, 4]);
    expect(levelCounts({ mode: "range", min: 2, max: 4 }, 7)).toEqual([0, 3, 2, 2, 0]);
    expect(levelCounts({ mode: "explicit", counts: [0, 2, 3, 2, 0] }, 99)).toEqual([0, 2, 3, 2, 0]);
    expect(levelCounts({ mode: "balanced" }, 10, 3)).toEqual([1, 2, 4, 2, 1]);
    expect(levelCounts({ mode: "balanced", center: 1 }, 10).reduce((a, b) => a + b)).toBe(10);
  });

  it("reaches every topic × type combination and mixes levels", () => {
    const cells = [{ topic_id: "a", subtopic_id: "a1", weight: 0.5 }, { topic_id: "a", subtopic_id: "a2", weight: 0.5 }];
    const slots = allocateSlots(cells, ["mcq_single", "text"], [1, 1, 1, 1, 0]);
    expect(slots).toHaveLength(4);
    const combos = new Set(slots.map((s) => `${s.subtopic_id}|${s.type}`));
    expect(combos.size).toBe(4);
    expect(summarisePlan(slots).by_level).toEqual([1, 1, 1, 1, 0]);

    const big = allocateSlots([{ topic_id: "t", subtopic_id: null, weight: 1 }], ["mcq_single", "coding"], [4, 4, 4, 4, 4]);
    const byType = summarisePlan(big).by_type;
    expect(byType.mcq_single! + byType.coding!).toBe(20);
    expect(byType.mcq_single!).toBeGreaterThan(byType.coding!); // type weights 3 vs 1.5
    const codingLevels = new Set(big.filter((s) => s.type === "coding").map((s) => s.difficulty));
    expect(codingLevels.size).toBeGreaterThanOrEqual(4);
  });

  it("follows topic weights", () => {
    const slots = allocateSlots([{ topic_id: "a", subtopic_id: null, weight: 3 }, { topic_id: "b", subtopic_id: null, weight: 1 }], ["text"], [0, 0, 8, 0, 0]);
    expect(slots.filter((s) => s.topic_id === "a")).toHaveLength(6);
  });

  it("batches at most 5 of one topic and type", () => {
    const slots = allocateSlots([{ topic_id: "a", subtopic_id: "x", weight: 1 }, { topic_id: "b", subtopic_id: null, weight: 1 }], ["mcq_single", "text"], [3, 3, 3, 3, 3]);
    const batches = batchSlots(slots);
    expect(batches.flat()).toHaveLength(15);
    for (const b of batches) {
      expect(b.length).toBeLessThanOrEqual(5);
      expect(new Set(b.map((s) => `${s.topic_id}|${s.type}`)).size).toBe(1);
    }
  });

  it("fills gaps largest first, round-robin, up to a limit", () => {
    const slots = gapSlots([
      { topic_id: "a", subtopic_id: null, type: "text", difficulty: 1, gap: 1 },
      { topic_id: "a", subtopic_id: null, type: "text", difficulty: 3, gap: 3 },
    ], 3);
    expect(slots.map((s) => s.difficulty)).toEqual([3, 1, 3]);
  });
});

// ---- Code checks (pure) ------------------------------------------------------------------------------------
describe("near-duplicates and checks", () => {
  it("scores identical text 1 and unrelated text low; MinHash tracks Jaccard", () => {
    const a = "How does the event loop schedule microtasks after each macrotask in a browser?";
    const b = "How does the event loop schedule microtasks after each macrotask in a browser";
    const c = "Explain why a database index can slow down heavy write workloads in practice.";
    expect(jaccard(shingles(a), shingles(b))).toBe(1);
    expect(jaccard(shingles(a), shingles(c))).toBeLessThan(0.1);
    expect(minhashSimilarity(minhash(shingles(a)), minhash(shingles(b)))).toBe(1);
    expect(minhashSimilarity(minhash(shingles(a)), minhash(shingles(c)))).toBeLessThan(0.3);
    expect(nearest(a, [{ id: "x", prompt: c }, { id: "y", prompt: b }])).toEqual({ id: "y", similarity: 1 });
    expect(nearest(a, [])).toBeNull();
  });

  it("flags unfair options", () => {
    expect(structuralProblems(mcq("Pick one of these."))).toEqual([]);
    expect(structuralProblems({ ...mcq("Pick one."), options: ["A", "B", "None of the above"] } as QuestionBody)).toContain("uses 'all/none of the above'");
  });

  it("judges the vet verdict: blind solve and level mismatch", () => {
    const body = mcq("Which is right?", 2);
    expect(judgeVerdict(body, mockVerdict({ slot: 1, body }))).toEqual({ blind_solve: "pass", est_difficulty: 2, flags: [] });
    expect(judgeVerdict(body, { slot: 1, est_level: 4, answer: 1, key_ok: true })).toEqual({ blind_solve: "fail", est_difficulty: 4, flags: ["blind_solve_failed", "level_mismatch"] });
    const text: QuestionBody = { type: "text", prompt: "Explain caching.", difficulty: 3, focus: "knowledge", rubric: "Mentions invalidation.", reference_answer: "x" };
    expect(judgeVerdict(text, { slot: 1, est_level: 3, key_ok: false }).flags).toEqual(["key_disputed"]);
    expect(judgeVerdict(text, undefined)).toEqual({ blind_solve: "skipped", est_difficulty: null, flags: [] });
  });

  it("rejects invalid, out-of-scope and duplicate drafts (bank and run)", async () => {
    const t = await topic();
    const existing = "How does the event loop schedule microtasks after each macrotask in the browser runtime?";
    await insertQuestion(t.id, existing);
    const items: BuildItemRow[] = ["a", "b", "c", "d", "e"].map((x) => ({
      id: `bbi_${x}${crypto.randomUUID().slice(0, 8)}`, build_id: "b", batch_no: 1, topic_id: t.id, subtopic_id: null, type: "mcq_single", difficulty: 3, status: "planned", question_id: null, reason: null,
    }));
    const fresh = "Which statement about closures capturing loop variables in JavaScript is correct today?";
    const gen = new Map<string, QuestionBody | { error: string }>([
      [items[0]!.id, mcq(existing)],
      [items[1]!.id, mcq(fresh)],
      [items[2]!.id, mcq(fresh)],
      [items[3]!.id, { ...mcq("Valid looking prompt here."), correct: 9 } as QuestionBody],
      [items[4]!.id, mcq("A question that mentions Zustand for state.")],
    ]);
    setScopeChecker(async (_env, _ctx, item) => (item.prompt.includes("Zustand") ? { ok: false, status: "fail", reason: "Zustand is not in scope" } : { ok: true, status: "pass" }));
    const r = await checkBatch(env, { test_id: null }, items, gen);
    expect(r.accepted.map((a) => a.item_id)).toEqual([items[1]!.id]);
    expect(r.accepted[0]!.scope.status).toBe("pass");
    const reasons = Object.fromEntries(r.rejected.map((x) => [x.item_id, x.reason.split(":")[0]]));
    expect(reasons).toEqual({ [items[0]!.id]: "duplicate", [items[2]!.id]: "duplicate", [items[3]!.id]: "invalid", [items[4]!.id]: "out_of_scope" });
    expect(DUPLICATE_THRESHOLD).toBe(0.8);
  });
});

// ---- Builds through the API and workflow -------------------------------------------------------------------
describe("bank builds", () => {
  it("previews a multi-level plan for a topic with sub-topics", async () => {
    const t = await topic(["Hooks", "Context"]);
    const r = await call("/api/admin/bank/builds/preview", { body: { target: "topic", topic_id: t.id, types: ["mcq_single", "text"], count: 10, spread: { mode: "range", min: 1, max: 5 } } });
    expect(r.status).toBe(200);
    expect(r.json.plan.total).toBe(10);
    expect(r.json.plan.by_level).toEqual([2, 2, 2, 2, 2]);
    expect(Object.keys(r.json.plan.by_cell)).toHaveLength(2);
    expect(r.json.plan.rows.map((x: { subtopic_name: string }) => x.subtopic_name).sort()).toEqual(["Context", "Hooks"]);
  });

  it("caps a build at 200 questions and validates the target", async () => {
    const t = await topic();
    expect((await call("/api/admin/bank/builds", { body: { target: "topic", topic_id: t.id, count: 201, spread: { mode: "balanced" } } })).status).toBe(422);
    const big = await call("/api/admin/bank/builds", { body: { target: "topic", topic_id: t.id, spread: { mode: "explicit", counts: [50, 50, 50, 50, 50] } } });
    expect(big.status).toBe(422);
    expect(big.json.error).toMatch(/at most 200/);
    expect((await call("/api/admin/bank/builds", { body: { target: "subtopic", subtopic_id: t.id, spread: { mode: "balanced" } } })).status).toBe(422);
    expect((await call("/api/admin/bank/builds", { body: { target: "type", topic_id: t.id, spread: { mode: "balanced" } } })).status).toBe(422);
  });

  it("builds a whole test in batches with the mock model and stores drafts", async () => {
    const t1 = await topic(["Alpha", "Beta"]);
    const t2 = await topic();
    const test = await call("/api/admin/tests", { body: { title: uniq("Bank test"), question_types: ["mcq_single", "text", "ordering"], topics: [{ topic_id: t1.id, weight: 2 }, { topic_id: t2.id, weight: 1 }] } });
    const testId = test.json.test.id as string;
    const start = await call("/api/admin/bank/builds", { body: { target: "test", test_id: testId, count: 14, spread: { mode: "range", min: 1, max: 5 } } });
    expect(start.status).toBe(201);
    expect(start.json.build.total).toBe(14);
    const done = await waitBuild(start.json.build.id);
    expect(done.build.status).toBe("completed");
    expect(done.build.made).toBe(14);
    expect(done.build.rejected).toBe(0);
    expect(done.build.batches_done).toBe(done.build.batches);
    expect(done.items.every((i: { status: string; question_id: string }) => i.status === "made" && i.question_id)).toBe(true);
    // Batches: ≤5 of one topic and one type.
    const byBatch = new Map<number, { topic_id: string; type: string }[]>();
    for (const i of done.items) byBatch.set(i.batch_no, [...(byBatch.get(i.batch_no) ?? []), i]);
    for (const b of byBatch.values()) {
      expect(b.length).toBeLessThanOrEqual(5);
      expect(new Set(b.map((x) => `${x.topic_id}|${x.type}`)).size).toBe(1);
    }
    const levels = new Set(done.items.map((i: { difficulty: number }) => i.difficulty));
    expect(levels.size).toBe(5);

    const drafts = await call(`/api/admin/bank/drafts?build_id=${start.json.build.id}`);
    expect(drafts.json.questions).toHaveLength(14);
    for (const q of drafts.json.questions) {
      expect(q.status).toBe("draft");
      expect(q.source).toBe("ai");
      expect(q.blind_solve).toBe("pass");
      expect(q.est_difficulty).toBe(q.difficulty);
      expect(q.flags).toEqual([]);
    }
    const row = await env.DB.prepare("SELECT minhash FROM questions WHERE build_id = ? LIMIT 1").bind(start.json.build.id).first<{ minhash: string }>();
    expect(JSON.parse(row!.minhash)).toHaveLength(64);
    const list = await call("/api/admin/bank/builds");
    expect(list.json.builds.some((b: { id: string }) => b.id === start.json.build.id)).toBe(true);
  });

  it("builds one question type for a topic and for a sub-topic", async () => {
    const t = await topic(["Only"]);
    const r = await call("/api/admin/bank/builds", { body: { target: "type", type: "matching", topic_id: t.id, count: 3, spread: { mode: "explicit", counts: [0, 1, 1, 1, 0] } } });
    expect(r.status).toBe(201);
    const done = await waitBuild(r.json.build.id);
    expect(done.build.made).toBe(3);
    expect(done.items.every((i: { type: string; subtopic_id: string }) => i.type === "matching" && i.subtopic_id === t.subIds[0])).toBe(true);
    const s = await call("/api/admin/bank/builds", { body: { target: "subtopic", subtopic_id: t.subIds[0], types: ["coding"], count: 2, spread: { mode: "balanced" } } });
    expect((await waitBuild(s.json.build.id)).build.made).toBe(2);
  });

  it("cancels a running build: the workflow stops and the build stays cancelled", async () => {
    const t = await topic();
    const id = `build_${crypto.randomUUID().slice(0, 12)}`;
    await env.DB.batch([
      env.DB.prepare("INSERT INTO bank_builds (id, requested_by, status, total, batches, scope_json) VALUES (?, 'test', 'running', 2, 2, '{}')").bind(id),
      env.DB.prepare("INSERT INTO bank_build_items (id, build_id, batch_no, topic_id, type, difficulty) VALUES (?, ?, 1, ?, 'text', 2)").bind(`bbi_${crypto.randomUUID().slice(0, 12)}`, id, t.id),
      env.DB.prepare("INSERT INTO bank_build_items (id, build_id, batch_no, topic_id, type, difficulty) VALUES (?, ?, 2, ?, 'text', 4)").bind(`bbi_${crypto.randomUUID().slice(0, 12)}`, id, t.id),
    ]);
    const c = await call(`/api/admin/bank/builds/${id}/cancel`, { body: {} });
    expect(c.status).toBe(200);
    expect(c.json.build.status).toBe("cancelled");
    await env.BANK_BUILD_WORKFLOW.create({ id, params: { buildId: id } });
    await new Promise((res) => setTimeout(res, 500));
    const after = await call(`/api/admin/bank/builds/${id}`);
    expect(after.json.build.status).toBe("cancelled");
    expect(after.json.build.made).toBe(0);
    expect(after.json.items.map((i: { status: string }) => i.status)).toEqual(["planned", "planned"]);
    expect((await call(`/api/admin/bank/builds/${id}/cancel`, { body: {} })).status).toBe(409);
    expect((await call("/api/admin/bank/builds/nope/cancel", { body: {} })).status).toBe(404);
  });
});

// ---- Coverage --------------------------------------------------------------------------------------------
describe("coverage matrix", () => {
  it("counts active and draft questions per cell and fills a gap from a cell", async () => {
    const t = await topic();
    await insertQuestion(t.id, "First active question about the core ideas here.");
    await insertQuestion(t.id, "Second active question about other core ideas.");
    await insertQuestion(t.id, "A retired question that should not count at all.", { status: "retired" });
    const cov = await call(`/api/admin/bank/coverage?topic_id=${t.id}&types=mcq_single`);
    expect(cov.status).toBe(200);
    const cell = cov.json.coverage.cells.find((c: { difficulty: number; type: string }) => c.difficulty === 3 && c.type === "mcq_single");
    expect(cell).toMatchObject({ active: 2, draft: 0, target: 3, gap: 1 });
    expect(cov.json.coverage.cells).toHaveLength(5);

    const fill = await call("/api/admin/bank/builds", { body: { target: "topic", topic_id: t.id, types: ["mcq_single"], spread: { mode: "gaps", cells: [{ topic_id: t.id, subtopic_id: null, difficulty: 3, type: "mcq_single" }] } } });
    expect(fill.status).toBe(201);
    expect(fill.json.build.total).toBe(1);
    await waitBuild(fill.json.build.id);
    const after = await call(`/api/admin/bank/coverage?topic_id=${t.id}&types=mcq_single`);
    expect(after.json.coverage.cells.find((c: { difficulty: number }) => c.difficulty === 3)).toMatchObject({ active: 2, draft: 1, gap: 0 });
    const none = await call("/api/admin/bank/builds", { body: { target: "topic", topic_id: t.id, types: ["mcq_single"], spread: { mode: "gaps", cells: [{ topic_id: t.id, difficulty: 3 }] } } });
    expect(none.status).toBe(422);
  });

  it("computes coverage for a test across its types", async () => {
    const t = await topic(["One", "Two"]);
    const test = await call("/api/admin/tests", { body: { title: uniq("Cov test"), question_types: ["mcq_single", "text"], topics: [{ topic_id: t.id }] } });
    const cov = await call(`/api/admin/bank/coverage?test_id=${test.json.test.id}`);
    expect(cov.json.coverage.rows).toHaveLength(2);
    expect(cov.json.coverage.cells).toHaveLength(2 * 2 * 5);
    expect(cov.json.coverage.totals.gap).toBe(2 * 2 * 5 * 3);
  });
});

// ---- Review ----------------------------------------------------------------------------------------------
describe("drafts review", () => {
  it("needs questions.review to approve; reject retires; edits re-run checks", async () => {
    const t = await topic();
    const r = await call("/api/admin/bank/builds", { body: { target: "topic", topic_id: t.id, types: ["mcq_single"], count: 4, spread: { mode: "explicit", counts: [1, 1, 1, 1, 0] } } });
    await waitBuild(r.json.build.id);
    const ids = (await call(`/api/admin/bank/drafts?build_id=${r.json.build.id}`)).json.questions.map((q: { id: string }) => q.id) as string[];
    expect(ids).toHaveLength(4);

    const manager = await makeUser({ permissions: ["questions.manage"] });
    const denied = await req("/api/admin/bank/questions/bulk", { cookie: manager.cookie, body: { action: "approve", ids: [ids[0]] } });
    expect(denied.status).toBe(403);
    const setLevel = await req("/api/admin/bank/questions/bulk", { cookie: manager.cookie, body: { action: "set_level", ids: [ids[3]], difficulty: 5 } });
    expect(setLevel.json.changed).toBe(1);

    const reviewer = await makeUser({ permissions: ["questions.review"] });
    expect((await req("/api/admin/bank/builds", { cookie: reviewer.cookie, body: { target: "topic", topic_id: t.id, spread: { mode: "balanced" } } })).status).toBe(403);
    const ok = await req("/api/admin/bank/questions/bulk", { cookie: reviewer.cookie, body: { action: "approve", ids: [ids[0], ids[1]] } });
    expect(ok.status).toBe(200);
    expect(ok.json.changed).toBe(2);
    const rej = await req("/api/admin/bank/questions/bulk", { cookie: reviewer.cookie, body: { action: "reject", ids: [ids[2]] } });
    expect(rej.json.changed).toBe(1);
    const rows = await env.DB.prepare("SELECT id, status, retired_reason, reviewed_by, difficulty FROM questions WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).all<{ id: string; status: string; retired_reason: string | null; reviewed_by: string | null; difficulty: number }>();
    const by = new Map(rows.results.map((x) => [x.id, x]));
    expect(by.get(ids[0]!)).toMatchObject({ status: "active", reviewed_by: reviewer.id });
    expect(by.get(ids[2]!)).toMatchObject({ status: "retired", retired_reason: "rejected_draft" });
    expect(by.get(ids[3]!)).toMatchObject({ status: "draft", difficulty: 5 });

    // Filters: by level and status.
    const l5 = await call(`/api/admin/bank/drafts?build_id=${r.json.build.id}&difficulty=5`);
    expect(l5.json.questions.map((q: { id: string }) => q.id)).toEqual([ids[3]]);
    const active = await call(`/api/admin/bank/drafts?build_id=${r.json.build.id}&status=active`);
    expect(active.json.questions).toHaveLength(2);
    // Level 5 against an estimate of 4 is no mismatch; force one and accept the suggested level.
    await env.DB.prepare("UPDATE questions SET est_difficulty = 2, flags_json = '[\"level_mismatch\"]' WHERE id = ?").bind(ids[3]).run();
    expect((await call(`/api/admin/bank/drafts?build_id=${r.json.build.id}&signal=level_mismatch`)).json.questions).toHaveLength(1);
    const acc = await call("/api/admin/bank/questions/bulk", { body: { action: "accept_level", ids: [ids[3]] } });
    expect(acc.json.changed).toBe(1);
    const q3 = await env.DB.prepare("SELECT difficulty, flags_json FROM questions WHERE id = ?").bind(ids[3]).first<{ difficulty: number; flags_json: string }>();
    expect(q3).toEqual({ difficulty: 2, flags_json: "[]" });

    // Edit a draft into a copy of an active question: the re-check flags it.
    const twin = (await call(`/api/admin/questions/${ids[0]}`)).json.question.prompt as string;
    expect((await call(`/api/admin/questions/${ids[3]}`, { method: "PATCH", body: { prompt: twin } })).status).toBe(200);
    const re = await call(`/api/admin/bank/questions/${ids[3]}/recheck`, { body: {} });
    expect(re.status).toBe(200);
    expect(re.json.question.flags).toContain("duplicate");
    expect((await call(`/api/admin/bank/drafts?build_id=${r.json.build.id}&signal=near_duplicate`)).json.questions).toHaveLength(1);
  });

  it("approves all passing drafts of a build", async () => {
    const t = await topic();
    const r = await call("/api/admin/bank/builds", { body: { target: "topic", topic_id: t.id, types: ["text"], count: 3, spread: { mode: "balanced" } } });
    await waitBuild(r.json.build.id);
    const ids = (await call(`/api/admin/bank/drafts?build_id=${r.json.build.id}`)).json.questions.map((q: { id: string }) => q.id);
    await env.DB.prepare("UPDATE questions SET flags_json = '[\"key_disputed\"]', blind_solve = 'disputed' WHERE id = ?").bind(ids[0]).run();
    const res = await call("/api/admin/bank/questions/bulk", { body: { action: "approve_passing", build_id: r.json.build.id } });
    expect(res.json.changed).toBe(2);
    expect((await call(`/api/admin/bank/drafts?build_id=${r.json.build.id}`)).json.questions.map((q: { id: string }) => q.id)).toEqual([ids[0]]);
    expect((await call("/api/admin/bank/questions/bulk", { body: { action: "approve", ids: [] } })).status).toBe(422);
  });

  it("gates the bank API by permission", async () => {
    const nobody = await makeUser({ permissions: ["sessions.view"] });
    for (const path of ["/api/admin/bank/builds", "/api/admin/bank/drafts", "/api/admin/bank/proposals", "/api/admin/bank/coverage?topic_id=x"]) {
      expect((await req(path, { cookie: nobody.cookie })).status).toBe(403);
    }
    expect((await req("/api/admin/bank/steward/run", { cookie: nobody.cookie, body: {} })).status).toBe(403);
    const manager = await makeUser({ permissions: ["questions.manage"] });
    expect((await req("/api/admin/bank/proposals/bulk", { cookie: manager.cookie, body: { ids: ["x"], action: "approve" } })).status).toBe(403);
  });
});

// ---- Steward -----------------------------------------------------------------------------------------------
describe("bank steward", () => {
  it("fits item difficulty from responses", () => {
    const hard = fitItem(Array.from({ length: 20 }, () => ({ theta: 4.5, score: 0 })), 1);
    expect(hard.b).toBeGreaterThan(4.5);
    expect(hard.se).toBeLessThan(0.5);
    expect(hard.facility).toBe(0);
    const right = fitItem(Array.from({ length: 30 }, (_, i) => ({ theta: 3, score: i % 2 })), 3);
    expect(Math.abs(right.b - 3)).toBeLessThan(0.1);
  });

  it("proposes from statistics and finds duplicates (pure)", () => {
    const q = (id: string, extra: Record<string, unknown> = {}) => ({
      id, topic_id: "t", difficulty: 2, status: "active" as const, prompt: `Question ${id} about something quite specific here.`, minhash: null, blind_solve: "pass",
      scope_check: "pass", flags_json: "[]", rest_until: null, times_used: 0, created_at: "2026-01-01T00:00:00.000Z", ...extra,
    });
    const stat = (id: string, s: Partial<QuestionStat>): QuestionStat => ({ question_id: id, n: 0, exposures_all: 0, exposures_90d: 0, cohorts_90d: 0, cohorts_over_cap: 0, last_exposed_at: null, ...s });
    const stats = new Map([
      ["a", stat("a", { n: 20, b: 4.2, se: 0.3, facility: 0.1 })],
      ["b", stat("b", { exposures_90d: 45 })],
      ["c", stat("c", { n: 40, b: 2, se: 0.2, infit: 1.0, outfit: 1.9 })],
      ["e", stat("e", { n: 10, b: 4.2, se: 0.3 })],
    ]);
    const props = proposeForQuestions([q("a"), q("b"), q("c"), q("d", { blind_solve: "disputed" }), q("e"), q("f", { scope_check: "fail" })], stats);
    expect(props.map((p) => `${p.kind}:${p.question_id}`).sort()).toEqual(["out_of_scope:f", "relabel:a", "retire:c", "review_key:d", "rotate_out:b"]);
    expect(props.find((p) => p.kind === "relabel")!.payload).toEqual({ from: 2, to: 4 });

    const dup = proposeDuplicates([
      q("old", { prompt: "Explain how a hash map handles collisions when two keys share a bucket.", times_used: 5 }),
      q("new", { prompt: "Explain how a hash map handles collisions when two keys share a bucket", status: "draft" }),
      q("other", { prompt: "Describe the difference between a process and a thread in an operating system." }),
    ]);
    expect(dup).toHaveLength(1);
    expect(dup[0]!.payload).toEqual({ keep_id: "old", retire_id: "new" });
  });

  it("runs on demand: relabels from observed difficulty, retires duplicates, rotates out over-exposed questions", async () => {
    const t = await topic();
    const target = await insertQuestion(t.id, `Too-easy label question ${crypto.randomUUID()} that everyone fails anyway.`, { difficulty: 1 });
    const keep = await insertQuestion(t.id, "Explain how a hash map handles collisions when two keys share one bucket today.");
    const twin = await insertQuestion(t.id, "Explain how a hash map handles collisions when two keys share one bucket today");
    const popular = await insertQuestion(t.id, `Popular question ${crypto.randomUUID()} shown to very many people recently.`);
    const testId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO tests (id, title, duration_minutes, question_types_json) VALUES (?, ?, 30, '[\"mcq_single\"]')").bind(testId, uniq("Stats test")).run();
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < 40; i++) {
      const person = crypto.randomUUID();
      const session = crypto.randomUUID();
      stmts.push(
        env.DB.prepare("INSERT INTO people (id, name, email) VALUES (?, 'P', ?)").bind(person, `${person}@example.com`),
        env.DB.prepare("INSERT INTO sessions (id, test_id, person_id, token_hash, invite_expires_at, status) VALUES (?, ?, ?, ?, '2099-01-01', 'evaluated')").bind(session, testId, person, crypto.randomUUID()),
        env.DB.prepare("INSERT INTO exposures (question_id, person_id, session_id) VALUES (?, ?, ?)").bind(popular, person, session),
      );
      if (i < 20) {
        // Strong respondents (four other level-4 items right) who all miss the level-1 question.
        for (let k = 1; k <= 4; k++) {
          stmts.push(env.DB.prepare(
            "INSERT INTO session_items (id, session_id, seq, question_id, topic_id, type, difficulty, prompt, status, score) VALUES (?, ?, ?, NULL, ?, 'mcq_single', 4, 'x', 'graded', 1)",
          ).bind(crypto.randomUUID(), session, k, t.id));
        }
        stmts.push(env.DB.prepare(
          "INSERT INTO session_items (id, session_id, seq, question_id, topic_id, type, difficulty, prompt, status, score) VALUES (?, ?, 5, ?, ?, 'mcq_single', 1, 'x', 'graded', 0)",
        ).bind(crypto.randomUUID(), session, target, t.id));
      }
    }
    await env.DB.batch(stmts);

    const run = await call("/api/admin/bank/steward/run", { body: {} });
    expect(run.status).toBe(200);
    expect(run.json.run.created).toBeGreaterThanOrEqual(3);
    const stats = await call(`/api/admin/bank/questions/${target}/stats`);
    expect(stats.json.stats.n).toBe(20);
    expect(stats.json.stats.obs_difficulty).toBeGreaterThan(3);

    const pending = (await call("/api/admin/bank/proposals")).json.proposals as { id: string; kind: string; question_id: string; payload: Record<string, unknown> }[];
    const relabel = pending.find((p) => p.kind === "relabel" && p.question_id === target)!;
    const merge = pending.find((p) => p.kind === "merge_duplicate" && (p.question_id === twin || p.question_id === keep))!;
    const rotate = pending.find((p) => p.kind === "rotate_out" && p.question_id === popular)!;
    expect(relabel.payload.from).toBe(1);
    expect(Number(relabel.payload.to)).toBeGreaterThanOrEqual(4);
    expect(merge).toBeTruthy();
    expect(rotate).toBeTruthy();

    // A second run does not repeat pending proposals.
    const again = await call("/api/admin/bank/steward/run", { body: {} });
    const repeats = (await call("/api/admin/bank/proposals")).json.proposals.filter((p: { question_id: string }) => [target, popular].includes(p.question_id));
    expect(repeats).toHaveLength(2);
    expect(again.status).toBe(200);

    const decided = await call("/api/admin/bank/proposals/bulk", { body: { ids: [relabel.id, merge.id, rotate.id], action: "approve", note: "Looks right" } });
    expect(decided.json.decided.map((d: { status: string }) => d.status)).toEqual(["applied", "applied", "applied"]);
    const q = await env.DB.prepare("SELECT difficulty, difficulty_version FROM questions WHERE id = ?").bind(target).first<{ difficulty: number; difficulty_version: number }>();
    expect(q).toEqual({ difficulty: Number(relabel.payload.to), difficulty_version: 2 });
    const audit = await env.DB.prepare("SELECT old_difficulty, new_difficulty, approved_by FROM question_relabels WHERE question_id = ?").bind(target).first();
    expect(audit).toEqual({ old_difficulty: 1, new_difficulty: Number(relabel.payload.to), approved_by: "api-key" });
    const retired = await env.DB.prepare("SELECT status, retired_reason FROM questions WHERE id = ?").bind(merge.payload.retire_id).first();
    expect(retired).toEqual({ status: "retired", retired_reason: "duplicate" });
    const rest = await env.DB.prepare("SELECT rest_until FROM questions WHERE id = ?").bind(popular).first<{ rest_until: string }>();
    expect(rest!.rest_until > new Date(Date.now() + 80 * 86_400_000).toISOString()).toBe(true);
    // Approving twice changes nothing.
    expect((await call("/api/admin/bank/proposals/bulk", { body: { ids: [relabel.id], action: "approve" } })).json.decided).toEqual([]);
  });

  it("rejects proposals and turns an approved gap proposal into a build", async () => {
    const t = await topic();
    const test = await call("/api/admin/tests", { body: { title: uniq("Gap test"), question_types: ["mcq_single"], topics: [{ topic_id: t.id }] } });
    await env.DB.prepare("UPDATE tests SET status = 'published' WHERE id = ?").bind(test.json.test.id).run();
    await call("/api/admin/bank/steward/run", { body: {} });
    const gap = (await call("/api/admin/bank/proposals?kind=fill_gap")).json.proposals.find((p: { payload: { test_id: string } }) => p.payload.test_id === test.json.test.id);
    expect(gap.payload.gap).toBe(15);
    // A second run replaces the gap proposal with fresh numbers.
    await call("/api/admin/bank/steward/run", { body: {} });
    const gaps = (await call("/api/admin/bank/proposals?kind=fill_gap")).json.proposals.filter((p: { payload: { test_id: string } }) => p.payload.test_id === test.json.test.id);
    expect(gaps).toHaveLength(1);
    const ok = await call("/api/admin/bank/proposals/bulk", { body: { ids: [gaps[0].id], action: "approve" } });
    expect(ok.json.decided[0].status).toBe("applied");
    const buildId = /build (\S+) started/.exec(ok.json.decided[0].note)![1]!;
    const done = await waitBuild(buildId);
    expect(done.build.made).toBe(15);
    const cov = await call(`/api/admin/bank/coverage?test_id=${test.json.test.id}`);
    expect(cov.json.coverage.totals.gap).toBe(0);

    await call("/api/admin/bank/steward/run", { body: {} });
    const any = (await call("/api/admin/bank/proposals")).json.proposals[0];
    if (any) {
      const rej = await call("/api/admin/bank/proposals/bulk", { body: { ids: [any.id], action: "reject", note: "Not now" } });
      expect(rej.json.decided).toEqual([{ id: any.id, status: "rejected", note: "Not now" }]);
    }
  });
});
