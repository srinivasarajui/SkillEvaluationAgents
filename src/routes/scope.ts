import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { principal, requirePermission } from "../auth/principal";
import type { QuestionRow, TestRow, TopicRow } from "../lib/types";
import { fail, newId, nowIso, parseJson } from "../lib/util";
import { json } from "../lib/validation";
import {
  inferItems, listScopeItems, loadVocabulary, recheckQuestions, resolveScope, testScope, topicInherited, topicScope,
  type ScopeItem, type ScopeItemInput, type ScopeReport, type TestScope, type Vocabulary,
} from "../services/scope";

/**
 * Scope model API (FR-42..48), mounted at /api/admin/scope: vocabulary (scope_terms), scope chips for topics and
 * tests (scope_items), effective scope previews, the "re-check scope" action and per-question scope details.
 */

const KINDS = ["technology", "framework", "library", "concept"] as const;
const text = (max: number) => z.string().trim().max(max);

const scopeItem = z.object({
  term_id: z.string().min(1).max(100),
  version: text(40).nullish(),
  mode: z.enum(["include", "exclude"]).default("include"),
  note: text(500).default(""),
});
const scopeItems = z.object({ items: z.array(scopeItem).max(200) });

const termCreate = z.object({
  kind: z.enum(KINDS),
  name: text(80).min(1),
  aliases: z.array(text(80).min(1)).max(30).default([]),
  versions: z.array(text(40).min(1)).max(30).default([]),
  parent_id: z.string().min(1).nullish(),
  relation: z.enum(["builtin", "ecosystem"]).nullish(),
  description: text(500).default(""),
});

const recheckRequest = z.object({
  topic_id: z.string().min(1).nullish(),
  since: z.iso.datetime().nullish(),
  all: z.boolean().default(false),
  limit: z.number().int().min(1).max(50).default(20),
});

const overrideRequest = z.object({ reason: text(1000).min(5, "Give a short reason (at least 5 characters)") });

const READ = ["topics.manage", "tests.manage", "questions.manage", "questions.review"] as const;

/** Chips with names, after checking every term exists. */
function namedItems(vocab: Vocabulary, items: ScopeItemInput[], ownerKind: ScopeItem["owner_kind"], ownerId: string): ScopeItem[] {
  const seen = new Set<string>();
  return items.map((i) => {
    const t = vocab.terms.get(i.term_id);
    if (!t) fail(422, `items: unknown term "${i.term_id}"`);
    if (seen.has(i.term_id)) fail(422, `items: "${t.name}" is listed twice`);
    seen.add(i.term_id);
    return { ...i, version: i.version || null, note: i.note ?? "", name: t.name, kind: t.kind, source: "chip", owner_kind: ownerKind, owner_id: ownerId };
  });
}

async function replaceItems(db: D1Database, ownerKind: "topic" | "test", ownerId: string, items: ScopeItem[]) {
  await db.batch([
    db.prepare("DELETE FROM scope_items WHERE owner_kind = ? AND owner_id = ?").bind(ownerKind, ownerId),
    ...items.map((i, n) =>
      db.prepare("INSERT INTO scope_items (id, owner_kind, owner_id, term_id, version, mode, note, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(newId("si"), ownerKind, ownerId, i.term_id, i.version ?? null, i.mode, i.note ?? "", n)),
    ...(ownerKind === "topic" ? [db.prepare("UPDATE topics SET scope_version = scope_version + 1 WHERE id = ?").bind(ownerId)] : []),
  ]);
}

async function getTopic(db: D1Database, id: string): Promise<TopicRow & { scope_version: number }> {
  const t = await db.prepare("SELECT * FROM topics WHERE id = ?").bind(id).first<TopicRow & { scope_version: number }>();
  if (!t) fail(404, "Topic not found");
  return t;
}

async function getTest(db: D1Database, id: string): Promise<TestRow & { scope_snapshot_json: string | null; scope_version: number }> {
  const t = await db.prepare("SELECT * FROM tests WHERE id = ?").bind(id).first<TestRow & { scope_snapshot_json: string | null; scope_version: number }>();
  if (!t) fail(404, "Test not found");
  return t;
}

/** A topic's own chips, what it inherits (parent chips, names) and its effective scope. */
async function topicView(db: D1Database, vocab: Vocabulary, id: string, override?: ScopeItem[]) {
  const t = await getTopic(db, id);
  const items = override ?? (await listScopeItems(db, "topic", [id]));
  const ov = { ownerId: id, items: items.map((i) => ({ ...i, owner_id: id })) };
  const all = await topicInherited(db, vocab, id, null, ov);
  const own = new Set(items.map((i) => i.term_id));
  return {
    topic_id: id,
    parent_id: t.parent_id,
    scope_version: t.scope_version,
    items,
    inherited: all.filter((i) => !own.has(i.term_id) && i.owner_id !== id),
    effective: await topicScope(db, vocab, id, null, ov),
  };
}

/** What each topic of a test passes on (chips and inferred terms), for the test form. */
async function testInherited(db: D1Database, vocab: Vocabulary, testId: string) {
  const { results } = await db.prepare(
    `SELECT tt.topic_id, tp.name, tt.subtopic_ids_json FROM test_topics tt JOIN topics tp ON tp.id = tt.topic_id WHERE tt.test_id = ? ORDER BY tt.position`,
  ).bind(testId).all<{ topic_id: string; name: string; subtopic_ids_json: string }>();
  const out: { topic_id: string; name: string; items: ScopeItem[] }[] = [];
  for (const r of results) {
    const chosen = parseJson<string[]>(r.subtopic_ids_json, []);
    const subs = chosen.length
      ? chosen
      : (await db.prepare("SELECT id FROM topics WHERE parent_id = ?").bind(r.topic_id).all<{ id: string }>()).results.map((x) => x.id);
    out.push({ topic_id: r.topic_id, name: r.name, items: await topicInherited(db, vocab, r.topic_id, subs) });
  }
  return out;
}

/** FR-43: a test can only narrow. An include must name a term its topics include (it may pin a version). */
function checkNarrowing(items: ScopeItem[], inherited: { items: ScopeItem[] }[]) {
  const included = new Set(inherited.flatMap((t) => t.items.filter((i) => i.mode === "include").map((i) => i.term_id)));
  for (const i of items) {
    if (i.mode === "include" && !included.has(i.term_id)) {
      fail(422, `items: "${i.name}" is not in the topics' scope. A test can only narrow its topics' scope; to widen it, edit the topic.`);
    }
  }
}

async function testView(db: D1Database, vocab: Vocabulary, id: string, override?: ScopeItem[]) {
  const t = await getTest(db, id);
  const items = override ?? (await listScopeItems(db, "test", [id]));
  return {
    test_id: id,
    status: t.status,
    scope_version: t.scope_version,
    items,
    inherited: await testInherited(db, vocab, id),
    effective: await testScope(db, vocab, id, items),
    snapshot: parseJson<TestScope | null>(t.scope_snapshot_json, null),
  };
}

export const scope = new Hono<AppEnv>()
  /** Mount and permission probe (kept as the foundation defined it). */
  .get("/status", requirePermission("topics.manage", "tests.manage", "questions.manage"), (c) =>
    c.json({ feature: "scope", ready: false }))

  // ---- Vocabulary ---------------------------------------------------------------------------------
  /** The whole vocabulary (a few hundred terms), for chip autocomplete. Each term lists its built-ins' names. */
  .get("/terms", requirePermission(...READ), async (c) => {
    const vocab = await loadVocabulary(c.env.DB);
    const terms = [...vocab.terms.values()].map((t) => ({
      id: t.id, kind: t.kind, name: t.name, aliases: t.aliases, versions: t.versions, parent_id: t.parent,
      parent_name: t.parent ? vocab.terms.get(t.parent)?.name ?? null : null, relation: t.relation, status: t.status,
      builtins: (vocab.children.get(t.id) ?? []).filter((x) => x.relation === "builtin").map((x) => x.name),
    }));
    return c.json({ terms });
  })

  /** A new term. With topics.manage it is active at once; otherwise it is a draft that topics.manage accepts (FR-44). */
  .post("/terms", requirePermission("topics.manage", "tests.manage", "questions.manage"), json(termCreate), async (c) => {
    const input = c.req.valid("json");
    const vocab = await loadVocabulary(c.env.DB);
    if (input.parent_id && !vocab.terms.has(input.parent_id)) fail(422, "parent_id: unknown term");
    if (!input.parent_id && input.relation) fail(422, "relation: needs parent_id");
    const clash = await c.env.DB.prepare("SELECT id FROM scope_terms WHERE kind = ? AND name = ? COLLATE NOCASE").bind(input.kind, input.name).first();
    if (clash) fail(409, `"${input.name}" is already in the vocabulary`);
    const status = principal(c).permissions.has("topics.manage") ? "active" : "draft";
    const id = newId("term");
    await c.env.DB.prepare(
      `INSERT INTO scope_terms (id, kind, name, aliases_json, versions_json, parent_id, relation, description, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, input.kind, input.name, JSON.stringify(input.aliases), JSON.stringify(input.versions), input.parent_id ?? null,
      input.parent_id ? input.relation ?? "ecosystem" : null, input.description, status).run();
    return c.json({ term: { id, kind: input.kind, name: input.name, status } }, 201);
  })

  .post("/terms/:id/accept", requirePermission("topics.manage"), async (c) => {
    const res = await c.env.DB.prepare("UPDATE scope_terms SET status = 'active' WHERE id = ?").bind(c.req.param("id")).run();
    if (!res.meta.changes) fail(404, "Term not found");
    return c.json({ ok: true });
  })

  // ---- Topic and sub-topic chips ------------------------------------------------------------------
  .get("/topics/:id", requirePermission(...READ), async (c) =>
    c.json(await topicView(c.env.DB, await loadVocabulary(c.env.DB), c.req.param("id"))))

  .put("/topics/:id", requirePermission("topics.manage"), json(scopeItems), async (c) => {
    const id = c.req.param("id");
    await getTopic(c.env.DB, id);
    const vocab = await loadVocabulary(c.env.DB);
    await replaceItems(c.env.DB, "topic", id, namedItems(vocab, c.req.valid("json").items, "topic", id));
    return c.json(await topicView(c.env.DB, vocab, id));
  })

  /** Live preview of unsaved chips. */
  .post("/topics/:id/preview", requirePermission("topics.manage"), json(scopeItems), async (c) => {
    const id = c.req.param("id");
    const vocab = await loadVocabulary(c.env.DB);
    return c.json(await topicView(c.env.DB, vocab, id, namedItems(vocab, c.req.valid("json").items, "topic", id)));
  })

  // ---- Test chips (narrowing only) ----------------------------------------------------------------
  .get("/tests/:id", requirePermission(...READ), async (c) =>
    c.json(await testView(c.env.DB, await loadVocabulary(c.env.DB), c.req.param("id"))))

  .put("/tests/:id", requirePermission("tests.manage"), json(scopeItems), async (c) => {
    const id = c.req.param("id");
    const t = await getTest(c.env.DB, id);
    if (t.status !== "draft") fail(409, `Test is ${t.status}; only draft tests can be changed`);
    const vocab = await loadVocabulary(c.env.DB);
    const items = namedItems(vocab, c.req.valid("json").items, "test", id);
    checkNarrowing(items, await testInherited(c.env.DB, vocab, id));
    await replaceItems(c.env.DB, "test", id, items);
    return c.json(await testView(c.env.DB, vocab, id));
  })

  .post("/tests/:id/preview", requirePermission("tests.manage"), json(scopeItems), async (c) => {
    const id = c.req.param("id");
    const vocab = await loadVocabulary(c.env.DB);
    return c.json(await testView(c.env.DB, vocab, id, namedItems(vocab, c.req.valid("json").items, "test", id)));
  })

  /** Effective scope for a topic and sub-topic choice, for tests that are not saved yet (the new-test form). */
  .post("/preview", requirePermission("tests.manage", "topics.manage"), json(z.object({
    topics: z.array(z.object({ topic_id: z.string().min(1), subtopic_ids: z.array(z.string()).default([]) })).max(20),
    items: z.array(scopeItem).max(200).default([]),
  })), async (c) => {
    const { topics, items } = c.req.valid("json");
    const vocab = await loadVocabulary(c.env.DB);
    const narrowing = namedItems(vocab, items, "test", "preview");
    const out = [];
    for (const t of topics) {
      const inherited = await topicInherited(c.env.DB, vocab, t.topic_id, t.subtopic_ids.length ? t.subtopic_ids : null);
      out.push({ topic_id: t.topic_id, items: inherited, effective: resolveScope(vocab, inherited, narrowing) });
    }
    return c.json({ topics: out });
  })

  /** Terms named in a free text (topic name / description), as suggested chips. */
  .post("/suggest", requirePermission("topics.manage", "tests.manage"), json(z.object({ text: text(5000) })), async (c) => {
    const vocab = await loadVocabulary(c.env.DB);
    return c.json({ items: inferItems(vocab, [{ text: c.req.valid("json").text, description: true }]) });
  })

  // ---- Question checks ----------------------------------------------------------------------------
  /** "Re-check scope": one batch; call again with the returned `since` while `remaining` > 0. */
  .post("/recheck", requirePermission("questions.manage"), json(recheckRequest), async (c) => {
    const r = c.req.valid("json");
    return c.json(await recheckQuestions(c.env, { topicId: r.topic_id, since: r.since, all: r.all, limit: r.limit }));
  })

  .get("/questions/:id", requirePermission("questions.manage", "questions.review"), async (c) => {
    const q = await c.env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(c.req.param("id"))
      .first<QuestionRow & { scope_check: string; scope_report_json: string | null; scope_checked_version: number | null }>();
    if (!q) fail(404, "Question not found");
    const { results } = await c.env.DB.prepare(
      "SELECT st.name, st.kind, qt.role FROM question_terms qt JOIN scope_terms st ON st.id = qt.term_id WHERE qt.question_id = ? ORDER BY st.name",
    ).bind(q.id).all<{ name: string; kind: string; role: "uses" | "assesses" }>();
    return c.json({
      question_id: q.id,
      scope_check: q.scope_check,
      scope_checked_version: q.scope_checked_version,
      report: parseJson<ScopeReport | null>(q.scope_report_json, null),
      uses: results.filter((r) => r.role === "uses").map((r) => r.name),
      assesses: results.filter((r) => r.role === "assesses").map((r) => r.name),
    });
  })

  /** FR-46: an admin may override a rejection, with a written reason. */
  .post("/questions/:id/override", requirePermission("questions.manage", "questions.review"), json(overrideRequest), async (c) => {
    const q = await c.env.DB.prepare("SELECT id, scope_check, scope_report_json FROM questions WHERE id = ?").bind(c.req.param("id"))
      .first<{ id: string; scope_check: string; scope_report_json: string | null }>();
    if (!q) fail(404, "Question not found");
    if (q.scope_check !== "fail" && q.scope_check !== "pending") fail(409, "Only a failed or unchecked scope check can be overridden");
    const report = parseJson<Record<string, unknown>>(q.scope_report_json, {});
    report.override = { reason: c.req.valid("json").reason, by: principal(c).actorId, at: nowIso() };
    await c.env.DB.prepare("UPDATE questions SET scope_check = 'overridden', scope_report_json = ?, updated_at = ? WHERE id = ?")
      .bind(JSON.stringify(report), nowIso(), q.id).run();
    return c.json({ question_id: q.id, scope_check: "overridden" as const });
  });
