/**
 * The seams between the work packages: the bank build's scope check (WP D + C), the Question Author's builds
 * through BankBuildWorkflow (WP E + D), the Test Builder's scope, proctoring and surprise rate (WP E + B + C + A),
 * selection with scope and exposure together (WP A + C), proctoring signals as activity (WP B + A), and the staff
 * session page's scope information.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { applyTestScope, createDraftTest, splitVersion, startBankBuild as startStaffBuild } from "../src/agents/staff/tools";
import { slotsFor } from "../src/agents/staff/bankBuild";
import { agentName } from "../src/agents/staff/modes";
import { staffPrincipal } from "../src/agents/staff/access";
import type { QuestionBody } from "../src/lib/questions";
import { checkBatch, scopeModelChecker, startBankBuild, staffScopeText, type BuildItemRow } from "../src/services/bank";
import { excludeNames, loadVocabulary, lookupTerm, topicScope } from "../src/services/scope";
import { call, makeUser, req, setup, taker, uniq } from "./helpers";

const E = env as unknown as Env;

async function reactTopic(subs: string[] = ["State management"]) {
  const t = await call("/api/admin/topics", { body: { name: uniq("React"), description: "React components and hooks." } });
  const subIds: string[] = [];
  for (const s of subs) subIds.push((await call("/api/admin/topics", { body: { name: s, parent_id: t.json.topic.id } })).json.topic.id);
  return { id: t.json.topic.id as string, name: t.json.topic.name as string, subIds };
}

const mcq = (prompt: string): QuestionBody => ({
  type: "mcq_single", prompt, difficulty: 3, focus: "knowledge", options: ["One", "Two", "Three", "Four"], correct: 0, explanation: "",
});

const item = (topicId: string, subtopicId: string | null): BuildItemRow => ({
  id: `bbi_${crypto.randomUUID().slice(0, 12)}`, build_id: "b", batch_no: 1, topic_id: topicId, subtopic_id: subtopicId, type: "mcq_single",
  difficulty: 3, status: "planned", question_id: null, reason: null,
});

async function waitBuild(id: string, ms = 20_000) {
  const until = Date.now() + ms;
  for (;;) {
    const b = await E.DB.prepare("SELECT * FROM bank_builds WHERE id = ?").bind(id).first<any>();
    if (b && !["queued", "running"].includes(b.status)) return b;
    if (Date.now() > until) throw new Error(`build still ${b?.status}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("bank builds use the scope model", () => {
  it("the default scope checker rejects a library the scope does not name and keeps built-ins", async () => {
    const t = await reactTopic();
    const ctx = { testId: null, topic: { id: t.id, name: t.name, description: "" }, subtopic: { id: t.subIds[0]!, name: "State management", description: "" } };
    const bad = await scopeModelChecker(E, ctx, mcq("Which Zustand store API keeps a counter in sync across components?"));
    expect(bad.ok).toBe(false);
    expect(bad.status).toBe("fail");
    expect(bad.reason).toMatch(/Zustand/);
    const good = await scopeModelChecker(E, ctx, mcq("When is useReducer a better choice than useState for a counter component?"));
    expect(good.ok).toBe(true);
    expect(good.checked?.uses.length).toBeGreaterThan(0);
  });

  it("enforces the build's own exclusions (from the Question Author) in checkBatch", async () => {
    const t = await reactTopic([]);
    const scope_json = JSON.stringify({ label: "x", target: "topic", types: ["mcq_single"], scope: { technologies: [], concepts: [], exclusions: ["useReducer"] } });
    const [a, b] = [item(t.id, null), item(t.id, null)];
    const gen = new Map<string, QuestionBody>([
      [a.id, mcq("When is useReducer a better fit than several useState calls in one component?")],
      [b.id, mcq("Why does calling useState inside a loop break the rules of hooks in a React component?")],
    ]);
    const r = await checkBatch(E, { test_id: null, scope_json }, [a, b], gen);
    expect(r.accepted.map((x) => x.item_id)).toEqual([b.id]);
    expect(r.rejected[0]).toMatchObject({ item_id: a.id });
    expect(r.rejected[0]!.reason).toMatch(/^out_of_scope: .*useReducer/);
  });

  it("narrows a scope by names: exclusions and their built-ins leave the allowed set", async () => {
    const vocab = await loadVocabulary(E.DB);
    const t = await reactTopic([]);
    const scope = await topicScope(E.DB, vocab, t.id);
    const react = lookupTerm(vocab, "React")!;
    expect(scope.allowed).toContain(react);
    const narrowed = excludeNames(vocab, scope, ["React", "no-such-thing"]);
    expect(narrowed.allowed).not.toContain(react);
    expect(narrowed.excluded).toContain(react);
    expect(narrowed.excludes.map((x) => x.name)).toContain("React");
    expect(excludeNames(vocab, scope, ["unknown"])).toBe(scope);
  });

  it("stores question_terms and the full scope report for drafts made by a build", async () => {
    const t = await reactTopic([]);
    const r = await call("/api/admin/bank/builds", { body: { target: "topic", topic_id: t.id, types: ["mcq_single"], count: 2, spread: { mode: "range", min: 2, max: 3 } } });
    expect(r.status).toBe(201);
    const b = await waitBuild(r.json.build.id);
    expect(b.status).toBe("completed");
    const { results } = await E.DB.prepare("SELECT id, scope_check, scope_checked_version, scope_report_json FROM questions WHERE build_id = ?").bind(b.id).all<any>();
    expect(results.length).toBe(2);
    for (const q of results) {
      expect(["pass", "pending"]).toContain(q.scope_check);
      expect(JSON.parse(q.scope_report_json)).toHaveProperty("checked_at");
    }
    const terms = await E.DB.prepare("SELECT COUNT(*) AS n FROM question_terms WHERE question_id IN (SELECT id FROM questions WHERE build_id = ?)").bind(b.id).first<number>("n");
    expect(terms).toBeGreaterThan(0); // the mock prompt names the topic ("React …")
  });

  it("takes explicit slots from the staff plan, and refuses slots outside the build's topic or types", async () => {
    const t = await reactTopic(["Hooks", "Context"]);
    const other = await reactTopic([]);
    const slots = [{ topic_id: t.id, subtopic_id: t.subIds[1]!, type: "text" as const, difficulty: 4 }];
    const ok = await startBankBuild(E, { target: "topic", topic_id: t.id, types: ["text"], spread: { mode: "explicit", counts: [0, 0, 0, 1, 0] } }, "test", { slots });
    const done = await waitBuild(ok.id);
    expect(done).toMatchObject({ total: 1, made: 1 });
    const q = await E.DB.prepare("SELECT subtopic_id, type, difficulty FROM questions WHERE build_id = ?").bind(ok.id).first();
    expect(q).toEqual({ subtopic_id: t.subIds[1], type: "text", difficulty: 4 });
    await expect(startBankBuild(E, { target: "topic", topic_id: t.id, types: ["text"], spread: { mode: "explicit", counts: [0, 0, 0, 1, 0] } }, "test", {
      slots: [{ ...slots[0]!, topic_id: other.id, subtopic_id: null }],
    })).rejects.toThrow(/do not match/);
    await expect(startBankBuild(E, { target: "topic", topic_id: t.id, types: ["text"], spread: { mode: "explicit", counts: [0, 0, 0, 1, 0] } }, "test", {
      slots: [{ ...slots[0]!, type: "coding" }],
    })).rejects.toThrow(/do not match/);
  });
});

describe("Question Author builds run through BankBuildWorkflow", () => {
  it("plans the agreed table as slots and stores the scope with the build", async () => {
    expect(slotsFor([{ topic_id: "t", subtopic_id: null, type: "mcq_single", level: 2, count: 2 }, { topic_id: "t", subtopic_id: "s", type: "text", level: 3, count: 1 }]))
      .toEqual([
        { topic_id: "t", subtopic_id: null, type: "mcq_single", difficulty: 2 },
        { topic_id: "t", subtopic_id: null, type: "mcq_single", difficulty: 2 },
        { topic_id: "t", subtopic_id: "s", type: "text", difficulty: 3 },
      ]);
    expect(staffScopeText({ technologies: ["React 19"], concepts: [], exclusions: ["Redux"] })).toBe("Scope from staff: technologies: React 19; leave out: Redux.");

    const t = await reactTopic(["Hooks", "Context", "Testing"]);
    const u = await makeUser({ permissions: ["agents.use", "questions.manage"] });
    const thread = agentName(u.id, "question_author");
    const r = await startStaffBuild(
      { env: E, userId: u.id, threadId: thread, background: () => undefined },
      { topic: t.name, subtopics: ["Hooks", "Context"], levels: [2, 3], question_types: ["mcq_single"], count: 4, scope: { technologies: ["React 19"], concepts: [], exclusions: ["Redux"] } },
    );
    expect(r).toMatchObject({ ok: true, total: 4 });
    const b = await waitBuild(r.build_id);
    expect(b).toMatchObject({ status: "completed", total: 4, made: 4, requested_by: u.id, thread_id: thread, target_kind: "topic" });
    expect(b.workflow_id).toBeTruthy(); // BankBuildWorkflow, not the old inline stand-in
    expect(JSON.parse(b.scope_json).scope).toEqual({ technologies: ["React 19"], concepts: [], exclusions: ["Redux"] });
    const subs = await E.DB.prepare("SELECT DISTINCT subtopic_id FROM questions WHERE build_id = ? ORDER BY subtopic_id").bind(b.id).all<{ subtopic_id: string }>();
    expect(subs.results.map((x) => x.subtopic_id).sort()).toEqual([t.subIds[0], t.subIds[1]].sort());
  });
});

describe("Test Builder: scope, proctoring and surprise rate", () => {
  it("creates the draft with proctoring and surprise rate through the API and saves scope chips", async () => {
    const t = await reactTopic(["Hooks"]);
    const u = await makeUser({ permissions: ["agents.use", "tests.manage"] });
    const r = await createDraftTest({ env: E, userId: u.id, threadId: agentName(u.id, "test_builder") }, {
      title: uniq("Frontend"), purpose: "internal", topics: [{ name: t.name, subtopics: ["Hooks"] }],
      proctoring_level: "camera", surprise_rate: 0.1,
      scope: { technologies: ["React 19", "Vue 3"], concepts: [], exclusions: ["Redux", "Made-up lib"] },
    });
    expect(r).toMatchObject({ ok: true, proctoring_level: "camera", surprise_rate: 0.1 });
    expect(r.scope.excluded).toEqual(["Redux"]);
    expect(r.scope.pinned).toEqual(["React 19"]);
    expect(r.scope.text_only).toEqual(["Made-up lib", "Vue 3"]);
    const test = await E.DB.prepare("SELECT status, proctoring_level, surprise_rate FROM tests WHERE id = ?").bind(r.test_id).first();
    expect(test).toEqual({ status: "draft", proctoring_level: "camera", surprise_rate: 0.1 });
    const view = await call(`/api/admin/scope/tests/${r.test_id}`);
    expect(view.status).toBe(200);
    const chips = await E.DB.prepare("SELECT term_id, mode FROM scope_items WHERE owner_kind = 'test' AND owner_id = ?").bind(r.test_id).all<{ term_id: string; mode: string }>();
    const vocab = await loadVocabulary(E.DB);
    expect(chips.results).toEqual(expect.arrayContaining([
      { term_id: lookupTerm(vocab, "Redux"), mode: "exclude" }, { term_id: lookupTerm(vocab, "React"), mode: "include" },
    ]));
    expect(chips.results).toHaveLength(2);
  });

  it("pins a version for a technology the topic includes", async () => {
    const t = await reactTopic([]);
    const u = await makeUser({ permissions: ["agents.use", "tests.manage"] });
    const created = await createDraftTest({ env: E, userId: u.id, threadId: "x" }, { title: uniq("T"), purpose: "hiring", topics: [{ name: t.name, subtopics: [] }] });
    const p = (await staffPrincipal(E, u.id))!;
    const res = await applyTestScope(E, p, created.test_id, { technologies: ["React 19"], concepts: [], exclusions: [] });
    expect(res).toEqual({ excluded: [], pinned: ["React 19"], text_only: [] });
    const row = await E.DB.prepare("SELECT version, mode FROM scope_items WHERE owner_kind = 'test' AND owner_id = ?").bind(created.test_id).first();
    expect(row).toEqual({ version: "19", mode: "include" });
    // Hiring defaults when the conversation does not set them.
    expect(await E.DB.prepare("SELECT proctoring_level FROM tests WHERE id = ?").bind(created.test_id).first("proctoring_level")).toBe("browser");
  });

  it("splits a trailing version from a name", () => {
    expect(splitVersion("React 19")).toEqual({ name: "React", version: "19" });
    expect(splitVersion("Python v3.12")).toEqual({ name: "Python", version: "3.12" });
    expect(splitVersion("Node.js")).toEqual({ name: "Node.js", version: null });
  });
});

describe("selection: scope, exposure and the calibration log together", () => {
  it("never serves an excluded question, still records exposure and a calibration decision for each item", async () => {
    const ids = await setup({ test: { source_mode: "bank_only", question_types: ["mcq_single"], max_questions: 3, proctoring_level: "off" }, publish: false });
    const topicId = ids.topicIds[0]!;
    const vocab = await loadVocabulary(E.DB);
    const insert = async (prompt: string, d: number) => {
      const q = await call("/api/admin/questions", { body: { topic_id: topicId, type: "mcq_single", difficulty: d, prompt, options: ["A", "B", "C"], correct: 0 } });
      expect(q.status).toBe(201);
      return q.json.question.id as string;
    };
    const redux: string[] = [];
    for (const d of [1, 2, 3, 4, 5]) redux.push(await insert(`Level ${d}: which Redux middleware handles async thunks? ${uniq("r")}`, d));
    for (const d of [1, 2, 3, 4, 5]) await insert(`Level ${d}: what does a closure capture in a loop? ${uniq("c")}`, d);
    const put = await call(`/api/admin/scope/tests/${ids.testId}`, { method: "PUT", body: { items: [{ term_id: lookupTerm(vocab, "Redux"), mode: "exclude" }] } });
    expect(put.status).toBe(200);
    expect((await call(`/api/admin/tests/${ids.testId}/publish`, { body: {} })).status).toBe(200);
    const inv = await call(`/api/admin/tests/${ids.testId}/invitations`, { body: { name: "Scoped", email: `${uniq("s").replace(/\s/g, "")}@example.com` } });
    const token = inv.json.token as string;
    let r = await taker.post(token, "/start");
    const served: string[] = [];
    let guard = 0;
    while (r.json.item && guard++ < 10) {
      const it = await E.DB.prepare("SELECT question_id FROM session_items WHERE id = ?").bind(r.json.item.id).first<string>("question_id");
      served.push(it!);
      r = await taker.post(token, "/answer", { item_id: r.json.item.id, selected: 0 });
      expect(r.status).toBe(200);
    }
    expect(served.length).toBeGreaterThan(0);
    expect(served.some((q) => redux.includes(q))).toBe(false);
    const sid = inv.json.session_id as string;
    const exp = await E.DB.prepare("SELECT COUNT(*) AS n FROM exposures WHERE session_id = ?").bind(sid).first<number>("n");
    const dec = await E.DB.prepare("SELECT COUNT(*) AS n FROM calibration_decisions WHERE session_id = ?").bind(sid).first<number>("n");
    expect(exp).toBe(served.length);
    expect(dec).toBe(served.length);

    // The staff session page shows the scope it ran under and each served question's scope check.
    const d = await call(`/api/admin/sessions/${sid}`);
    expect(d.json.scope.frozen).toBe(true);
    expect(d.json.scope.topics[0].excludes).toContain("Redux");
    expect(d.json.items.every((i: any) => i.scope_check !== undefined)).toBe(true);
  });
});

describe("proctoring signals count as activity", () => {
  it("browser events move last_activity_at; idle notices do not", async () => {
    const ids = await setup({ test: { proctoring_level: "browser" } });
    expect((await req(`/api/proctoring/session/${ids.token}/consent`, { body: { agreed: true, camera: "not_needed" } })).status).toBe(200);
    expect((await taker.post(ids.token, "/start")).status).toBe(200);
    const old = "2026-01-01T00:00:00.000Z";
    const last = () => E.DB.prepare("SELECT last_activity_at FROM sessions WHERE id = ?").bind(ids.sessionId).first<string>("last_activity_at");
    await E.DB.prepare("UPDATE sessions SET last_activity_at = ? WHERE id = ?").bind(old, ids.sessionId).run();
    await req(`/api/proctoring/session/${ids.token}/events`, { body: { events: [{ type: "idle", duration_ms: 60_000 }] } });
    expect(await last()).toBe(old);
    await req(`/api/proctoring/session/${ids.token}/events`, { body: { events: [{ type: "copy" }] } });
    expect(await last()).not.toBe(old);
  });
});
