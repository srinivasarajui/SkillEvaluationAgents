import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { gradeAnswer } from "../src/agents/grader";
import { mockReport, writeReport, type ReportInput } from "../src/agents/reporter";
import { judgeScope, mockJudge } from "../src/agents/scopeJudge";
import {
  buildVocabulary, codeCheck, detectMentions, graderScope, inferItems, liveScope, loadVocabulary, renderScope, resolveScope, rowToTerm,
  scopeCheck, selectionFilter, type ScopeItemInput, type Vocabulary,
} from "../src/services/scope";
import type { TestRow } from "../src/lib/types";
import { SEED_TERMS } from "../src/services/scopeVocab";
import { call, makeUser, ORIGIN, req, uniq } from "./helpers";

const E = env as unknown as Env;

/** The seed vocabulary, offline (no D1). */
function seedVocab(): Vocabulary {
  return buildVocabulary(SEED_TERMS.map((t) => rowToTerm({
    id: t.id, kind: t.kind, name: t.name, aliases_json: JSON.stringify(t.aliases), versions_json: JSON.stringify(t.versions),
    parent_id: t.parent, relation: t.relation, implies_json: JSON.stringify(t.implies), detect: t.detect, description: t.description, status: "active",
  })));
}
const V = seedVocab();
const id = (name: string) => {
  const t = [...V.terms.values()].find((x) => x.name === name);
  if (!t) throw new Error(`no term ${name}`);
  return t.id;
};
const inc = (name: string, version?: string): ScopeItemInput => ({ term_id: id(name), mode: "include", version: version ?? null });
const exc = (name: string): ScopeItemInput => ({ term_id: id(name), mode: "exclude" });
const names = (ids: string[]) => ids.map((x) => V.terms.get(x)!.name);
const field = (text: string) => [{ where: "prompt", text }];
const terms = (text: string) => [...new Set(detectMentions(V, field(text)).mentions.map((m) => V.terms.get(m.termId)!.name))].sort();

describe("scope vocabulary seed", () => {
  it("has unique ids and names, and parents before children", () => {
    const ids = SEED_TERMS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    const keys = SEED_TERMS.map((t) => `${t.kind}:${t.name.toLowerCase()}`);
    expect(new Set(keys).size).toBe(keys.length);
    const seen = new Set<string>();
    for (const t of SEED_TERMS) {
      if (t.parent) expect(seen.has(t.parent), `${t.name} parent`).toBe(true);
      for (const i of t.implies) expect(ids, `${t.name} implies`).toContain(i);
      seen.add(t.id);
    }
  });

  it("covers the common ecosystems, with React built-ins and ecosystem libraries", () => {
    for (const n of ["JavaScript", "TypeScript", "React", "Node.js", "SQL", "PostgreSQL", "Python", "Java", "Spring", "CSS", "Git", "Docker", "AWS"]) id(n);
    const react = V.children.get(id("React"))!;
    const builtins = react.filter((t) => t.relation === "builtin").map((t) => t.name);
    const eco = react.filter((t) => t.relation === "ecosystem").map((t) => t.name);
    expect(builtins).toEqual(expect.arrayContaining(["useState", "useReducer", "useContext", "Context", "lifting state up"]));
    expect(eco).toEqual(expect.arrayContaining(["Redux", "Zustand", "MobX", "Jotai", "Recoil", "TanStack Query"]));
  });

  it("is written to D1 once and can be re-applied", async () => {
    const a = await loadVocabulary(E.DB);
    const b = await loadVocabulary(E.DB);
    expect(a.terms.size).toBeGreaterThanOrEqual(SEED_TERMS.length);
    expect(b.terms.size).toBe(a.terms.size);
    expect(a.terms.get(id("Zustand"))?.parent).toBe(id("React"));
  });
});

describe("code named-entity check", () => {
  it("matches names on word boundaries and never the everyday word", () => {
    expect(terms("How would you react to a slow render in React?")).toEqual(["React"]);
    expect(terms("Express your answer in words.")).toEqual([]);
    expect(terms("Build the API with Express.js")).toEqual(["Express"]);
    expect(terms("Use useState and useReducer here")).toEqual(["useReducer", "useState"]);
    expect(terms("The Context of this question")).toEqual([]);
    expect(terms("Share it with React Context")).toEqual(["Context"]);
  });

  it("keeps the longer name when one contains another", () => {
    expect(terms("Configure Redux Toolkit")).toEqual(["Redux Toolkit"]);
  });

  it("reads package names from imports in JS, Python and Java", () => {
    const d = detectMentions(V, [{
      where: "starter_code",
      text: [
        "import { create } from 'zustand';",
        "import React from \"react\";",
        "const x = require('lodash/fp');",
        "import './local.css';",
        "from flask import Flask",
        "import os, sys",
        "import org.springframework.boot.SpringApplication;",
        "import java.util.List;",
        "import { mystery } from 'left-pad-x';",
      ].join("\n"),
    }]);
    const got = new Set(d.mentions.filter((m) => m.via === "import").map((m) => V.terms.get(m.termId)!.name));
    for (const n of ["Zustand", "React", "Lodash", "Flask", "Python", "Spring Boot", "Java"]) expect(got, n).toContain(n);
    expect(d.unknownPackages.map((p) => p.spec)).toEqual(["left-pad-x"]);
  });

  it("flags unknown library-like names for the judge", () => {
    expect(detectMentions(V, field("Compare it with Foobar.js")).unknownNames.map((n) => n.name)).toEqual(["Foobar.js"]);
    expect(detectMentions(V, field("Put it in index.js next to Node.js code")).unknownNames).toEqual([]);
  });
});

describe("effective scope: inheritance and narrowing", () => {
  it("includes built-ins and implied terms, never ecosystem libraries", () => {
    const s = resolveScope(V, [inc("React")]);
    expect(s.open).toBe(false);
    const allowed = names(s.allowed);
    expect(allowed).toEqual(expect.arrayContaining(["React", "useState", "useReducer", "Context", "JavaScript", "JSX", "Promise"]));
    expect(allowed).not.toContain("Zustand");
    expect(allowed).not.toContain("Redux");
    expect(s.not_named.map((t) => t.name)).toEqual(expect.arrayContaining(["Zustand", "Redux", "MobX"]));
  });

  it("lets exclusions win, including an excluded term's built-ins", () => {
    const s = resolveScope(V, [inc("React"), exc("class components")]);
    expect(names(s.allowed)).not.toContain("class components");
    expect(names(s.excluded)).toContain("class components");
    const t = resolveScope(V, [inc("React"), inc("TypeScript")], [exc("React")]);
    expect(names(t.allowed)).not.toContain("useState");
    expect(names(t.allowed)).toContain("TypeScript");
  });

  it("only narrows at test level: pins versions, adds exclusions, ignores new includes", () => {
    const s = resolveScope(V, [inc("React"), inc("Zustand")], [inc("React", "19"), exc("Zustand"), inc("Redux")]);
    expect(s.includes).toEqual([expect.objectContaining({ name: "React", version: "19" })]);
    expect(names(s.allowed)).not.toContain("Zustand");
    expect(names(s.allowed)).not.toContain("Redux");
  });

  it("infers includes from a topic name, and exclusions from negated mentions", () => {
    const items = inferItems(V, [{ text: "React", description: false }, { text: "Hooks and state, no Redux please", description: true }]);
    expect(items.map((i) => [i.name, i.mode])).toEqual(expect.arrayContaining([["React", "include"], ["Redux", "exclude"]]));
  });

  it("renders the SCOPE block for prompts", () => {
    const block = renderScope(resolveScope(V, [inc("React", "19")], [exc("class components")]));
    expect(block).toContain("INCLUDE: React 19");
    expect(block).toContain("useReducer");
    expect(block).toContain("EXCLUDE (never use or mention): class components");
    expect(block).toMatch(/NOT NAMED.*Zustand/);
  });
});

describe("golden scope cases (code check)", () => {
  const reactState = resolveScope(V, inferItems(V, [{ text: "React", description: false }, { text: "State management", description: false }]));
  const check = (scope = reactState, text: string) => codeCheck(V, scope, field(text));

  it("React state management rejects Zustand, Redux and MobX, and accepts useReducer and Context", () => {
    for (const text of [
      "Which Zustand API creates a store?",
      "When would you reach for Redux instead of local state?",
      "How do MobX observables update components?",
      "Which hook reads the store? import { useStore } from 'zustand'",
    ]) expect(check(reactState, text).ok, text).toBe(false);
    for (const text of [
      "When is useReducer a better fit than useState?",
      "How does lifting state up avoid duplicated state?",
      "What re-renders when a React Context value changes?",
    ]) expect(check(reactState, text).ok, text).toBe(true);
  });

  it("React + Redux Toolkit accepts Redux Toolkit", () => {
    const s = resolveScope(V, [inc("React"), inc("Redux Toolkit")]);
    expect(check(s, "How does createSlice in Redux Toolkit generate actions?").ok).toBe(true);
    expect(check(s, "Compare it with Zustand.").ok).toBe(false);
  });

  it("'no class components' rejects class component questions", () => {
    const s = resolveScope(V, [inc("React"), exc("class components")]);
    const r = check(s, "What does componentDidMount do in a class component?");
    expect(r.ok).toBe(false);
    expect(r.violations[0]!.reason).toMatch(/Excluded/);
  });

  it("an open scope only enforces exclusions", () => {
    const open = resolveScope(V, [exc("Redux")]);
    expect(open.open).toBe(true);
    expect(check(open, "Zustand or Jotai?").ok).toBe(true);
    expect(check(open, "Explain Redux reducers").ok).toBe(false);
  });

  it("uses the author's self-check as well as the text", () => {
    expect(codeCheck(V, reactState, field("Pick the best approach."), ["React", "Zustand"]).ok).toBe(false);
  });
});

describe("Scope Judge (mock)", () => {
  it("flags undecided names and excluded names, deterministically", async () => {
    expect(mockJudge({ scope: "", item: "Use Foobar.js", undecided: ["Foobar.js"] })).toMatchObject({ in_scope: false });
    expect(mockJudge({ scope: "", item: "Plain question", undecided: [] })).toEqual({ in_scope: true, violations: [], assumed_knowledge: [] });
    expect(mockJudge({ scope: "", item: "Use props", undecided: [], excluded: ["props"] }).in_scope).toBe(false);
    expect((await judgeScope(E, { scope: "", item: "x", undecided: ["Foobar.js"] })).in_scope).toBe(false);
  });

  it("runs after a clean code check and can reject what code could not decide", async () => {
    const vocab = await loadVocabulary(E.DB);
    const scope = resolveScope(vocab, [{ term_id: "v_react", mode: "include" }]);
    const ok = await scopeCheck(E, vocab, scope, { fields: field("When is useReducer better than useState?") }, { judge: "always" });
    expect(ok.report).toMatchObject({ status: "pass", judge: { ran: true, in_scope: true } });
    const unsure = await scopeCheck(E, vocab, scope, { fields: field("Would Foobar.js help here?") }, { judge: "undecided" });
    expect(unsure.report.status).toBe("fail");
    const codeOnly = await scopeCheck(E, vocab, scope, { fields: field("When is useReducer better?") }, { judge: "never" });
    expect(codeOnly.report.status).toBe("pending");
    const bad = await scopeCheck(E, vocab, scope, { fields: field("Which Zustand API creates a store?") }, { judge: "always" });
    expect(bad.report).toMatchObject({ status: "fail", judge: null });
  });

  it("fails closed for live items when the judge is unavailable", async () => {
    const failing = { ...E, LLM_SCOPE_JUDGE: "mock:fail" } as Env;
    const vocab = await loadVocabulary(E.DB);
    const scope = resolveScope(vocab, [{ term_id: "v_react", mode: "include" }]);
    const live = await scopeCheck(failing, vocab, scope, { fields: field("Would Foobar.js help?") }, { judge: "undecided" });
    expect(live.report.status).toBe("fail");
    const bank = await scopeCheck(failing, vocab, scope, { fields: field("Explain useState.") }, { judge: "always" });
    expect(bank.report.status).toBe("pending");
  });
});

describe("grader and reporter respect scope", () => {
  const base = {
    topic: "React", kind: "text" as const, difficulty: 3, focus: "design", prompt: "Explain lifting state up.", rubric: "Mentions a shared parent.",
    referenceAnswer: "Move shared state to the closest common parent.", answer: "Put it in the parent", allowFollowup: true,
  };

  it("drops a follow-up that fails the scope check", async () => {
    expect((await gradeAnswer(E, base)).followup).not.toBeNull();
    expect((await gradeAnswer(E, { ...base, scope: { block: "SCOPE", checkFollowup: async () => true } })).followup).not.toBeNull();
    expect((await gradeAnswer(E, { ...base, scope: { block: "SCOPE", checkFollowup: async () => false } })).followup).toBeNull();
    expect((await gradeAnswer(E, { ...base, scope: { block: "SCOPE", checkFollowup: async () => { throw new Error("x"); } } })).followup).toBeNull();
  });

  const input: ReportInput = {
    testTitle: "React basics", purpose: "internal", overall: 7,
    topics: [{ name: "React", score: 7, level: "Advanced", stdError: 1, subtopics: [], items: [] }],
  };

  it("keeps a report whose text is in scope", async () => {
    const r = await writeReport(E, { ...input, scope: { block: "SCOPE", findViolations: () => [] } });
    expect(r.summary).toBe(mockReport(input).summary);
  });

  it("falls back to a template when the report keeps naming out-of-scope terms", async () => {
    let calls = 0;
    const r = await writeReport(E, { ...input, scope: { block: "SCOPE", findViolations: (t) => (calls++, t.some((x) => x.includes("across")) ? ["Zustand"] : []) } });
    expect(calls).toBe(2);
    expect(r.summary).toMatch(/^Overall score 7\/10/);
  });
});

describe("selection filter", () => {
  it("passes the allowed set as one JSON parameter", () => {
    const s = selectionFilter(resolveScope(V, [inc("React")]));
    expect(s.binds).toHaveLength(1);
    expect(JSON.parse(s.binds[0] as string)).toContain(id("useState"));
    expect(s.sql).toContain("NOT IN (SELECT value FROM json_each(?))");
    expect(selectionFilter(resolveScope(V, [])).sql).toContain("IN (SELECT value FROM json_each(?))");
  });
});

// ---- API ------------------------------------------------------------------------------------------
async function reactTopic(sub = "State management") {
  const t = await call("/api/admin/topics", { body: { name: uniq("React"), description: "Components and hooks" } });
  const s = await call("/api/admin/topics", { body: { name: sub, parent_id: t.json.topic.id } });
  return { topicId: t.json.topic.id as string, subId: s.json.topic.id as string };
}

const BANNED = /zustand|redux|mobx/i;
const allText = (q: any) => JSON.stringify([q.prompt, q.options, q.explanation, q.rubric, q.reference_answer, q.starter_code, q.left, q.right, q.items]);

describe("golden test: React state management generation", () => {
  it("never saves Zustand, Redux or MobX when the scope names no library (mock slips once)", async () => {
    const { topicId, subId } = await reactTopic();
    for (const type of ["mcq_single", "text"]) {
      const r = await call("/api/admin/questions/generate", { body: { topic_id: topicId, subtopic_id: subId, type, difficulty: 3, count: 3 } });
      expect(r.status).toBe(201);
      expect(r.json.questions).toHaveLength(3);
      for (const q of r.json.questions) {
        expect(allText(q), type).not.toMatch(BANNED);
        expect(q.scope_check).toBe("pass");
        expect(q.status).toBe("draft");
      }
      // The mock's out-of-scope item was caught by the code check and replaced.
      expect(r.json.rejected).toHaveLength(1);
      expect(r.json.rejected[0].prompt).toMatch(/Zustand/);
      expect(r.json.rejected[0].violations[0]).toMatchObject({ term: "Zustand" });
    }
    const terms = await E.DB.prepare(
      "SELECT DISTINCT st.name FROM question_terms qt JOIN scope_terms st ON st.id = qt.term_id JOIN questions q ON q.id = qt.question_id WHERE q.topic_id = ?",
    ).bind(topicId).all<{ name: string }>();
    expect(terms.results.map((r) => r.name)).toContain("React");
    expect(terms.results.map((r) => r.name)).not.toContain("Zustand");
  });

  it("allows Zustand when the scope names it", async () => {
    const { topicId, subId } = await reactTopic();
    const put = await call(`/api/admin/scope/topics/${subId}`, { method: "PUT", body: { items: [{ term_id: "v_zustand", mode: "include" }] } });
    expect(put.status).toBe(200);
    expect(put.json.effective.allowed).toContain("v_zustand");
    const r = await call("/api/admin/questions/generate", { body: { topic_id: topicId, subtopic_id: subId, type: "mcq_single", difficulty: 3, count: 3 } });
    expect(r.status).toBe(201);
    expect(r.json.rejected).toEqual([]);
    const zustand = r.json.questions.filter((q: any) => /Zustand/.test(q.prompt));
    expect(zustand).toHaveLength(1);
    expect(zustand[0].scope_check).toBe("pass");
  });

  it("saves a still-failing item as a flagged draft when regeneration also fails", async () => {
    // Exclude React itself on the sub-topic: every generated item names the topic "React …" and fails.
    const { topicId, subId } = await reactTopic();
    await call(`/api/admin/scope/topics/${subId}`, { method: "PUT", body: { items: [{ term_id: "v_react", mode: "exclude" }] } });
    const r = await call("/api/admin/questions/generate", { body: { topic_id: topicId, subtopic_id: subId, type: "mcq_single", difficulty: 2, count: 1 } });
    expect(r.status).toBe(201);
    expect(r.json.questions).toHaveLength(1);
    expect(r.json.questions[0]).toMatchObject({ scope_check: "fail", status: "draft", flags: ["out_of_scope"] });
  });
});

describe("scope API", () => {
  it("saves topic chips, bumps the scope version and previews unsaved chips", async () => {
    const { topicId } = await reactTopic();
    const before = await call(`/api/admin/scope/topics/${topicId}`);
    expect(before.status).toBe(200);
    expect(before.json.items).toEqual([]);
    expect(before.json.inherited.map((i: any) => i.name)).toContain("React"); // inferred from the name
    const v0 = before.json.scope_version;
    const put = await call(`/api/admin/scope/topics/${topicId}`, {
      method: "PUT",
      body: { items: [{ term_id: "v_react", version: "19", mode: "include" }, { term_id: "v_class_components", mode: "exclude", note: "Modern React only" }] },
    });
    expect(put.status).toBe(200);
    expect(put.json.scope_version).toBe(v0 + 1);
    expect(put.json.items.map((i: any) => [i.name, i.mode, i.version])).toEqual([["React", "include", "19"], ["class components", "exclude", null]]);
    expect(put.json.effective.excluded).toContain("v_class_components");
    const preview = await call(`/api/admin/scope/topics/${topicId}/preview`, { body: { items: [{ term_id: "v_react", mode: "include" }, { term_id: "v_redux", mode: "include" }] } });
    expect(preview.json.effective.allowed).toContain("v_redux");
    expect((await call(`/api/admin/scope/topics/${topicId}`)).json.effective.allowed).not.toContain("v_redux");
    expect((await call(`/api/admin/scope/topics/${topicId}`, { method: "PUT", body: { items: [{ term_id: "nope", mode: "include" }] } })).status).toBe(422);
    expect((await call(`/api/admin/scope/topics/${topicId}`, { method: "PUT", body: { items: [{ term_id: "v_react" }, { term_id: "v_react" }] } })).status).toBe(422);
  });

  it("lets a test narrow its topics' scope but never widen it", async () => {
    const { topicId, subId } = await reactTopic();
    const t = await call("/api/admin/tests", { body: { title: uniq("Scope test"), topics: [{ topic_id: topicId, subtopic_ids: [subId] }] } });
    const testId = t.json.test.id;
    const view = await call(`/api/admin/scope/tests/${testId}`);
    expect(view.status).toBe(200);
    expect(view.json.inherited[0].items.map((i: any) => i.name)).toContain("React");
    const widen = await call(`/api/admin/scope/tests/${testId}`, { method: "PUT", body: { items: [{ term_id: "v_redux", mode: "include" }] } });
    expect(widen.status).toBe(422);
    expect(widen.json.error).toMatch(/edit the topic/);
    const narrow = await call(`/api/admin/scope/tests/${testId}`, {
      method: "PUT", body: { items: [{ term_id: "v_react", mode: "include", version: "18" }, { term_id: "v_context", mode: "exclude" }] },
    });
    expect(narrow.status).toBe(200);
    const eff = narrow.json.effective.topics[topicId];
    expect(eff.includes).toEqual([expect.objectContaining({ name: "React", version: "18" })]);
    expect(eff.allowed).not.toContain("v_context");
    // Publishing freezes the scope.
    expect((await call(`/api/admin/tests/${testId}/publish`, { body: {} })).status).toBe(200);
    const after = await call(`/api/admin/scope/tests/${testId}`);
    expect(after.json.snapshot.topics[topicId].excluded).toContain("v_context");
    expect(after.json.scope_version).toBe(view.json.scope_version + 1);
    expect((await call(`/api/admin/scope/tests/${testId}`, { method: "PUT", body: { items: [] } })).status).toBe(409);
    // Unsaved tests: preview by topic choice.
    const pre = await call("/api/admin/scope/preview", { body: { topics: [{ topic_id: topicId, subtopic_ids: [] }], items: [{ term_id: "v_jsx", mode: "exclude" }] } });
    expect(pre.json.topics[0].effective.excluded).toContain("v_jsx");
  });

  it("creates draft terms for non-topic managers and active terms for topic managers", async () => {
    const author = await makeUser({ permissions: ["tests.manage"] });
    const name = uniq("Valtio Plus").replace(/\s/g, "");
    const draft = await req("/api/admin/scope/terms", { cookie: author.cookie, headers: { Origin: ORIGIN }, body: { kind: "library", name, parent_id: "v_react" } });
    expect(draft.status).toBe(201);
    expect(draft.json.term.status).toBe("draft");
    expect((await req(`/api/admin/scope/terms/${draft.json.term.id}/accept`, { cookie: author.cookie, headers: { Origin: ORIGIN }, body: {} })).status).toBe(403);
    expect((await call(`/api/admin/scope/terms/${draft.json.term.id}/accept`, { body: {} })).status).toBe(200);
    const active = await call("/api/admin/scope/terms", { body: { kind: "library", name: uniq("Lib").replace(/\s/g, "") } });
    expect(active.json.term.status).toBe("active");
    expect((await call("/api/admin/scope/terms", { body: { kind: "library", name } })).status).toBe(409);
    const list = await call("/api/admin/scope/terms");
    const react = list.json.terms.find((t: any) => t.id === "v_react");
    expect(react.builtins).toContain("useState");
    expect(list.json.terms.find((t: any) => t.id === draft.json.term.id).relation).toBe("ecosystem");
  });

  it("gates scope routes by permission", async () => {
    const none = await makeUser({ permissions: ["sessions.view"] });
    expect((await req("/api/admin/scope/terms", { cookie: none.cookie })).status).toBe(403);
    const reviewer = await makeUser({ permissions: ["questions.review"] });
    expect((await req("/api/admin/scope/terms", { cookie: reviewer.cookie })).status).toBe(200);
    const { topicId } = await reactTopic();
    expect((await req(`/api/admin/scope/topics/${topicId}`, { method: "PUT", cookie: reviewer.cookie, headers: { Origin: ORIGIN }, body: { items: [] } })).status).toBe(403);
    expect((await req("/api/admin/scope/recheck", { cookie: reviewer.cookie, headers: { Origin: ORIGIN }, body: {} })).status).toBe(403);
  });
});

describe("re-check scope and the question badge", () => {
  it("checks legacy questions, records terms, and allows an override with a reason", async () => {
    const { topicId } = await reactTopic("Hooks");
    const legacy = crypto.randomUUID();
    const clean = crypto.randomUUID();
    await E.DB.batch([
      E.DB.prepare(`INSERT INTO questions (id, topic_id, type, difficulty, prompt, content_json, answer_key_json, status)
        VALUES (?, ?, 'text', 3, 'How would Redux reducers handle this?', '{}', '{"rubric":"Mentions reducers and actions.","reference_answer":"Pure reducers."}', 'active')`).bind(legacy, topicId),
      E.DB.prepare(`INSERT INTO questions (id, topic_id, type, difficulty, prompt, content_json, answer_key_json, status)
        VALUES (?, ?, 'text', 3, 'When does useEffect run?', '{}', '{"rubric":"After render, with dependencies.","reference_answer":"After commit."}', 'active')`).bind(clean, topicId),
    ]);
    let r = await call("/api/admin/scope/recheck", { body: { topic_id: topicId, limit: 1 } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ checked: 1, remaining: 1 });
    r = await call("/api/admin/scope/recheck", { body: { topic_id: topicId, since: r.json.since } });
    expect(r.json).toMatchObject({ checked: 1, remaining: 0 });
    // A new run (no `since`) finds nothing stale.
    expect((await call("/api/admin/scope/recheck", { body: { topic_id: topicId } })).json.checked).toBe(0);

    const list = await call(`/api/admin/questions?topic_id=${topicId}`);
    const badge = Object.fromEntries(list.json.questions.map((q: any) => [q.id, q.scope_check]));
    expect(badge).toEqual({ [legacy]: "fail", [clean]: "pass" });
    const detail = await call(`/api/admin/scope/questions/${legacy}`);
    expect(detail.json.uses).toContain("Redux");
    expect(detail.json.report.violations[0]).toMatchObject({ term: "Redux" });

    expect((await call(`/api/admin/scope/questions/${legacy}/override`, { body: { reason: "ok" } })).status).toBe(422);
    const ov = await call(`/api/admin/scope/questions/${legacy}/override`, { body: { reason: "Redux is fine for this cohort" } });
    expect(ov.json.scope_check).toBe("overridden");
    expect((await call(`/api/admin/scope/questions/${clean}/override`, { body: { reason: "Not needed here" } })).status).toBe(409);
    // A scope change makes the clean question stale again; the overridden one is left alone.
    await call(`/api/admin/scope/topics/${topicId}`, { method: "PUT", body: { items: [{ term_id: "v_react", mode: "include" }] } });
    expect((await call("/api/admin/scope/recheck", { body: { topic_id: topicId } })).json.checked).toBe(1);
  });

  it("code-checks manual questions on save", async () => {
    const { topicId } = await reactTopic("Rendering");
    const q = await call("/api/admin/questions", {
      body: { topic_id: topicId, type: "mcq_single", difficulty: 2, prompt: "Which MobX feature tracks changes?", options: ["observable", "action", "flow", "reaction"], correct: 0 },
    });
    expect(q.status).toBe(201);
    expect(q.json.question.scope_check).toBe("fail");
    const fixed = await call(`/api/admin/questions/${q.json.question.id}`, { method: "PATCH", body: { prompt: "Which hook stores local state?", options: ["useState", "useMemo", "useRef", "useId"] } });
    expect(fixed.json.question.scope_check).toBe("pending");
  });
});

describe("in-scope selection (FR-47)", () => {
  it("never serves a bank question whose terms the session scope leaves out", async () => {
    const { topicId } = await reactTopic("Stores");
    await call(`/api/admin/scope/topics/${topicId}`, { method: "PUT", body: { items: [{ term_id: "v_react", mode: "include" }, { term_id: "v_zustand", mode: "include" }] } });
    const mk = (prompt: string) => call("/api/admin/questions", {
      body: { topic_id: topicId, type: "mcq_single", difficulty: 3, status: "active", prompt, options: ["Right answer", "Distractor A", "Distractor B", "Distractor C"], correct: 0 },
    });
    const good = await mk("Which hook stores local state in a function component?");
    const zustand = await mk("Which Zustand function creates a store hook?");
    expect(zustand.json.question.scope_check).toBe("pending"); // in the topic's scope

    const t = await call("/api/admin/tests", {
      body: { title: uniq("Bank only"), source_mode: "bank_only", max_questions: 2, question_types: ["mcq_single"], topics: [{ topic_id: topicId }] },
    });
    const testId = t.json.test.id;
    expect((await call(`/api/admin/scope/tests/${testId}`, { method: "PUT", body: { items: [{ term_id: "v_zustand", mode: "exclude" }] } })).status).toBe(200);
    expect((await call(`/api/admin/tests/${testId}/publish`, { body: {} })).status).toBe(200);
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Tester", email: `${uniq("sel").replace(/\s/g, "")}@example.com` } });
    const token = inv.json.token;
    let res = await call(`/api/session/${token}/start`, { body: {}, admin: false });
    const served: string[] = [];
    let guard = 0;
    while (res.json.item && guard++ < 5) {
      served.push(res.json.item.prompt);
      res = await call(`/api/session/${token}/answer`, { body: { item_id: res.json.item.id, selected: 0 }, admin: false });
    }
    expect(served).toEqual([good.json.question.prompt]);
    expect(res.json.status).toBe("ended");
  });
});

describe("live items and follow-ups", () => {
  it("generates live items inside the session scope and rejects a live item that leaves it", async () => {
    const { topicId, subId } = await reactTopic();
    const t = await call("/api/admin/tests", {
      body: { title: uniq("Live"), source_mode: "ai_only", max_questions: 2, question_types: ["mcq_single"], topics: [{ topic_id: topicId, subtopic_ids: [subId] }] },
    });
    const testId = t.json.test.id;
    await call(`/api/admin/tests/${testId}/publish`, { body: {} });
    const test = await E.DB.prepare("SELECT * FROM tests WHERE id = ?").bind(testId).first<TestRow>();
    const gate = await liveScope(E, test!, topicId);
    expect(gate.block).toMatch(/NOT NAMED.*Zustand/);
    const bad = await gate.check({ type: "mcq_single", prompt: "Which Zustand call creates a store?", options: ["create", "make", "build", "new"], correct: 0, difficulty: 3, focus: "knowledge", explanation: "" });
    expect(bad.report.status).toBe("fail");
    const fu = await graderScope(E, test!, topicId);
    expect(await fu!.checkFollowup({ question: "Why not keep it in a Redux store?", rubric: "Names a trade-off." })).toBe(false);
    expect(await fu!.checkFollowup({ question: "Why lift the state up here?", rubric: "Names a trade-off." })).toBe(true);

    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Tester", email: `${uniq("live").replace(/\s/g, "")}@example.com` } });
    const res = await call(`/api/session/${inv.json.token}/start`, { body: {}, admin: false });
    expect(res.json.item.prompt).not.toMatch(BANNED);
    const row = await E.DB.prepare("SELECT q.scope_check FROM session_items si JOIN questions q ON q.id = si.question_id WHERE si.id = ?")
      .bind(res.json.item.id).first<{ scope_check: string }>();
    expect(row?.scope_check).toBe("pass");
  });
});
