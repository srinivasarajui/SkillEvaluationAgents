import { Hono } from "hono";
import type { AppEnv } from "../env";
import { generateQuestions } from "../agents/generator";
import { describeModels } from "../llm/router";
import { LlmError } from "../llm/types";
import { questionBody, rowToBody, splitBody } from "../lib/questions";
import type { ItemRow, QuestionRow, SessionRow, TestRow, TopicRow } from "../lib/types";
import { addMs, fail, newId, newToken, nowIso, parseJson, safeEqual, sha256Hex } from "../lib/util";
import {
  body, generateRequest, inviteRequest, itemOverride, questionMeta, questionStatusUpdate, testCreate, testUpdate,
  topicCreate, topicUpdate,
} from "../lib/validation";
import { loadReport, recomputeAndStore } from "../services/results";
import { startEvaluation } from "../services/session";

export const admin = new Hono<AppEnv>();

// ---- Auth (NFR-2) ---------------------------------------------------------------------------
admin.use("*", async (c, next) => {
  const expected = c.env.ADMIN_API_KEY;
  if (!expected) fail(503, "Admin API is disabled: ADMIN_API_KEY is not configured");
  const header = c.req.header("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token || !safeEqual(token, expected)) fail(401, "Invalid or missing admin API key");
  await next();
});

admin.get("/config/llm", (c) => c.json({ agents: describeModels(c.env), gateway: c.env.AI_GATEWAY_ID ?? null }));

// ---- Helpers ----------------------------------------------------------------------------------
async function getTopic(db: D1Database, id: string): Promise<TopicRow> {
  const t = await db.prepare("SELECT * FROM topics WHERE id = ?").bind(id).first<TopicRow>();
  if (!t) fail(404, "Topic not found");
  return t;
}

/** Validates topic/sub-topic pairing for bank questions. */
async function checkTopicPair(db: D1Database, topicId: string, subtopicId?: string | null) {
  const topic = await getTopic(db, topicId);
  if (topic.parent_id) fail(422, "topic_id must be a top-level topic");
  if (subtopicId) {
    const sub = await db.prepare("SELECT * FROM topics WHERE id = ?").bind(subtopicId).first<TopicRow>();
    if (!sub || sub.parent_id !== topicId) fail(422, "subtopic_id must be a sub-topic of topic_id");
    return { topic, sub };
  }
  return { topic, sub: null };
}

async function getTest(db: D1Database, id: string): Promise<TestRow> {
  const t = await db.prepare("SELECT * FROM tests WHERE id = ?").bind(id).first<TestRow>();
  if (!t) fail(404, "Test not found");
  return t;
}

const requireDraft = (t: TestRow) => {
  if (t.status !== "draft") fail(409, `Test is ${t.status}; only draft tests can be changed`);
};

function presentQuestion(q: QuestionRow) {
  return {
    id: q.id, topic_id: q.topic_id, subtopic_id: q.subtopic_id, status: q.status, source: q.source,
    times_used: q.times_used, created_at: q.created_at, updated_at: q.updated_at, ...rowToBody(q),
  };
}

// ---- Topics & sub-topics (FR-1, FR-2) ---------------------------------------------------------
admin.get("/topics", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT t.*, (SELECT COUNT(*) FROM questions q WHERE q.topic_id = t.id OR q.subtopic_id = t.id) AS question_count
     FROM topics t ORDER BY COALESCE(t.parent_id, t.id), t.parent_id IS NOT NULL, t.name`,
  ).all<TopicRow & { question_count: number }>();
  const tops = results.filter((t) => !t.parent_id);
  return c.json({ topics: tops.map((t) => ({ ...t, subtopics: results.filter((s) => s.parent_id === t.id) })) });
});

admin.post("/topics", async (c) => {
  const input = await body(c, topicCreate);
  if (input.parent_id) {
    const parent = await getTopic(c.env.DB, input.parent_id);
    if (parent.parent_id) fail(422, "Sub-topics cannot have sub-topics (two levels only)");
  }
  const clash = await c.env.DB.prepare("SELECT id FROM topics WHERE COALESCE(parent_id, '') = ? AND name = ? COLLATE NOCASE")
    .bind(input.parent_id ?? "", input.name).first();
  if (clash) fail(409, `"${input.name}" already exists here`);
  const id = newId(input.parent_id ? "st" : "tp");
  await c.env.DB.prepare("INSERT INTO topics (id, parent_id, name, description) VALUES (?, ?, ?, ?)")
    .bind(id, input.parent_id ?? null, input.name, input.description).run();
  return c.json({ topic: await getTopic(c.env.DB, id) }, 201);
});

admin.patch("/topics/:id", async (c) => {
  const t = await getTopic(c.env.DB, c.req.param("id"));
  const input = await body(c, topicUpdate);
  const n = { ...t, ...input };
  if (input.name && input.name.toLowerCase() !== t.name.toLowerCase()) {
    const clash = await c.env.DB.prepare("SELECT id FROM topics WHERE COALESCE(parent_id, '') = ? AND name = ? COLLATE NOCASE")
      .bind(t.parent_id ?? "", input.name).first();
    if (clash) fail(409, `"${input.name}" already exists here`);
  }
  await c.env.DB.prepare("UPDATE topics SET name = ?, description = ? WHERE id = ?").bind(n.name, n.description, t.id).run();
  return c.json({ topic: n });
});

admin.delete("/topics/:id", async (c) => {
  const t = await getTopic(c.env.DB, c.req.param("id"));
  const used = await c.env.DB.prepare(
    `SELECT 1 FROM topics WHERE parent_id = ?1
     UNION SELECT 1 FROM questions WHERE topic_id = ?1 OR subtopic_id = ?1
     UNION SELECT 1 FROM test_topics WHERE topic_id = ?1 OR subtopic_ids_json LIKE '%"' || ?1 || '"%'
     UNION SELECT 1 FROM session_items WHERE topic_id = ?1 OR subtopic_id = ?1 LIMIT 1`,
  ).bind(t.id).first();
  if (used) fail(409, "Topic has sub-topics or is used by questions, tests or sessions");
  await c.env.DB.prepare("DELETE FROM topics WHERE id = ?").bind(t.id).run();
  return c.body(null, 204);
});

// ---- Question bank (FR-3..8) --------------------------------------------------------------------
admin.get("/questions", async (c) => {
  const q = c.req.query();
  const where: string[] = [];
  const binds: unknown[] = [];
  for (const [col, val] of [["topic_id", q.topic_id], ["subtopic_id", q.subtopic_id], ["type", q.type], ["status", q.status], ["source", q.source]] as const) {
    if (val) {
      where.push(`${col} = ?`);
      binds.push(val);
    }
  }
  const limit = Math.min(500, Number(q.limit) || 200);
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM questions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ${limit}`,
  ).bind(...binds).all<QuestionRow>();
  return c.json({ questions: results.map(presentQuestion) });
});

admin.post("/questions", async (c) => {
  let raw: Record<string, unknown>;
  try {
    raw = await c.req.json();
  } catch {
    fail(400, "Request body must be valid JSON");
  }
  const meta = questionMeta.safeParse(raw);
  const q = questionBody.safeParse(raw);
  if (!meta.success || !q.success) {
    const issues = [...(meta.error?.issues ?? []), ...(q.error?.issues ?? [])];
    fail(422, issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  }
  await checkTopicPair(c.env.DB, meta.data.topic_id, meta.data.subtopic_id);
  const { content, key } = splitBody(q.data);
  const id = newId("q");
  await c.env.DB.prepare(
    `INSERT INTO questions (id, topic_id, subtopic_id, type, difficulty, focus, prompt, content_json, answer_key_json, status, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual')`,
  ).bind(id, meta.data.topic_id, meta.data.subtopic_id ?? null, q.data.type, q.data.difficulty, q.data.focus, q.data.prompt,
    JSON.stringify(content), JSON.stringify(key), meta.data.status).run();
  const row = await c.env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(id).first<QuestionRow>();
  return c.json({ question: presentQuestion(row!) }, 201);
});

admin.get("/questions/:id", async (c) => {
  const row = await c.env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(c.req.param("id")).first<QuestionRow>();
  if (!row) fail(404, "Question not found");
  return c.json({ question: presentQuestion(row) });
});

/** Replace a question's body (type may not change) or just its status. */
admin.patch("/questions/:id", async (c) => {
  const row = await c.env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(c.req.param("id")).first<QuestionRow>();
  if (!row) fail(404, "Question not found");
  const raw = (await c.req.json().catch(() => fail(400, "Request body must be valid JSON"))) as Record<string, unknown>;
  if (Object.keys(raw).length === 1 && "status" in raw) {
    const s = questionStatusUpdate.safeParse(raw);
    if (!s.success) fail(422, "status must be draft, active or retired");
    await c.env.DB.prepare("UPDATE questions SET status = ?, updated_at = ? WHERE id = ?").bind(s.data.status, nowIso(), row.id).run();
  } else {
    const q = questionBody.safeParse({ ...rowToBody(row), ...raw, type: row.type });
    if (!q.success) fail(422, q.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    const status = raw.status === undefined ? row.status : questionStatusUpdate.parse({ status: raw.status }).status;
    const { content, key } = splitBody(q.data);
    await c.env.DB.prepare(
      `UPDATE questions SET difficulty = ?, focus = ?, prompt = ?, content_json = ?, answer_key_json = ?, status = ?, updated_at = ? WHERE id = ?`,
    ).bind(q.data.difficulty, q.data.focus, q.data.prompt, JSON.stringify(content), JSON.stringify(key), status, nowIso(), row.id).run();
  }
  const updated = await c.env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(row.id).first<QuestionRow>();
  return c.json({ question: presentQuestion(updated!) });
});

admin.delete("/questions/:id", async (c) => {
  const id = c.req.param("id");
  const used = await c.env.DB.prepare("SELECT 1 FROM session_items WHERE question_id = ? LIMIT 1").bind(id).first();
  if (used) fail(409, "Question has been used in sessions; retire it instead");
  const res = await c.env.DB.prepare("DELETE FROM questions WHERE id = ?").bind(id).run();
  if (!res.meta.changes) fail(404, "Question not found");
  return c.body(null, 204);
});

admin.post("/questions/generate", async (c) => {
  const req = await body(c, generateRequest);
  const { topic, sub } = await checkTopicPair(c.env.DB, req.topic_id, req.subtopic_id);
  const { results: existing } = await c.env.DB.prepare(
    "SELECT prompt FROM questions WHERE topic_id = ? AND type = ? ORDER BY created_at DESC LIMIT 25",
  ).bind(req.topic_id, req.type).all<{ prompt: string }>();
  let generated;
  try {
    generated = await generateQuestions(c.env, {
      topic: { name: topic.name, description: topic.description },
      subtopic: sub ? { name: sub.name, description: sub.description } : null,
      type: req.type,
      difficulty: req.difficulty,
      count: req.count,
      focus: req.focus,
      language: req.language,
      avoid: existing.map((e) => e.prompt),
    });
  } catch (e) {
    if (e instanceof LlmError || e instanceof Error) fail(502, e.message);
    throw e;
  }
  const ids: string[] = [];
  await c.env.DB.batch(
    generated.map((q) => {
      const { content, key } = splitBody(q);
      const id = newId("q");
      ids.push(id);
      return c.env.DB.prepare(
        `INSERT INTO questions (id, topic_id, subtopic_id, type, difficulty, focus, prompt, content_json, answer_key_json, status, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'ai')`,
      ).bind(id, req.topic_id, req.subtopic_id ?? null, q.type, q.difficulty, q.focus, q.prompt, JSON.stringify(content), JSON.stringify(key));
    }),
  );
  const { results } = await c.env.DB.prepare(`SELECT * FROM questions WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<QuestionRow>();
  return c.json({ questions: results.map(presentQuestion) }, 201);
});

// ---- Tests (FR-9..11) ---------------------------------------------------------------------------
async function validateTestTopics(db: D1Database, topics: { topic_id: string; subtopic_ids: string[] }[]) {
  const seen = new Set<string>();
  for (const t of topics) {
    if (seen.has(t.topic_id)) fail(422, "topics: duplicate topic_id");
    seen.add(t.topic_id);
    const topic = await db.prepare("SELECT * FROM topics WHERE id = ?").bind(t.topic_id).first<TopicRow>();
    if (!topic || topic.parent_id) fail(422, `Unknown top-level topic: ${t.topic_id}`);
    if (t.subtopic_ids.length) {
      const { results } = await db.prepare(
        `SELECT id FROM topics WHERE parent_id = ? AND id IN (${t.subtopic_ids.map(() => "?").join(",")})`,
      ).bind(t.topic_id, ...t.subtopic_ids).all<{ id: string }>();
      if (results.length !== new Set(t.subtopic_ids).size) fail(422, `subtopic_ids must be sub-topics of ${topic.name}`);
    }
  }
}

const topicStmts = (db: D1Database, testId: string, topics: { topic_id: string; weight: number; subtopic_ids: string[] }[]) =>
  topics.map((t, i) =>
    db.prepare("INSERT INTO test_topics (test_id, topic_id, weight, subtopic_ids_json, position) VALUES (?, ?, ?, ?, ?)")
      .bind(testId, t.topic_id, t.weight, JSON.stringify([...new Set(t.subtopic_ids)]), i),
  );

async function testDetail(db: D1Database, id: string) {
  const t = await getTest(db, id);
  const { results } = await db.prepare(
    `SELECT tt.topic_id, tp.name, tt.weight, tt.subtopic_ids_json FROM test_topics tt JOIN topics tp ON tp.id = tt.topic_id
     WHERE tt.test_id = ? ORDER BY tt.position`,
  ).bind(id).all<{ topic_id: string; name: string; weight: number; subtopic_ids_json: string }>();
  const { question_types_json, ...rest } = t;
  return {
    ...rest,
    followups_enabled: t.followups_enabled === 1,
    question_types: parseJson<string[]>(question_types_json, []),
    topics: results.map(({ subtopic_ids_json, ...r }) => ({ ...r, subtopic_ids: parseJson<string[]>(subtopic_ids_json, []) })),
  };
}

admin.get("/tests", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT t.id, t.title, t.purpose, t.duration_minutes, t.status, t.created_at,
       (SELECT COUNT(*) FROM sessions s WHERE s.test_id = t.id) AS session_count
     FROM tests t ORDER BY t.created_at DESC`,
  ).all();
  return c.json({ tests: results });
});

admin.post("/tests", async (c) => {
  const input = await body(c, testCreate);
  await validateTestTopics(c.env.DB, input.topics);
  const id = newId("ts");
  const visibility = input.report_visibility ?? (input.purpose === "internal" ? "candidate_full" : "evaluator");
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO tests (id, title, description, purpose, duration_minutes, start_difficulty, max_questions, question_types_json,
         source_mode, followups_enabled, max_followups, report_visibility)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, input.title, input.description, input.purpose, input.duration_minutes, input.start_difficulty, input.max_questions,
      JSON.stringify([...new Set(input.question_types)]), input.source_mode, input.followups_enabled ? 1 : 0, input.max_followups, visibility),
    ...topicStmts(c.env.DB, id, input.topics),
  ]);
  return c.json({ test: await testDetail(c.env.DB, id) }, 201);
});

admin.get("/tests/:id", async (c) => c.json({ test: await testDetail(c.env.DB, c.req.param("id")) }));

admin.patch("/tests/:id", async (c) => {
  const t = await getTest(c.env.DB, c.req.param("id"));
  requireDraft(t);
  const input = await body(c, testUpdate);
  if (input.topics) await validateTestTopics(c.env.DB, input.topics);
  const n = {
    ...t,
    ...input,
    question_types_json: input.question_types ? JSON.stringify([...new Set(input.question_types)]) : t.question_types_json,
    followups_enabled: input.followups_enabled === undefined ? t.followups_enabled : input.followups_enabled ? 1 : 0,
    report_visibility: input.report_visibility ?? t.report_visibility,
  };
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE tests SET title = ?, description = ?, purpose = ?, duration_minutes = ?, start_difficulty = ?, max_questions = ?,
         question_types_json = ?, source_mode = ?, followups_enabled = ?, max_followups = ?, report_visibility = ?, updated_at = ?
       WHERE id = ?`,
    ).bind(n.title, n.description, n.purpose, n.duration_minutes, n.start_difficulty, n.max_questions, n.question_types_json,
      n.source_mode, n.followups_enabled, n.max_followups, n.report_visibility, nowIso(), t.id),
    ...(input.topics
      ? [c.env.DB.prepare("DELETE FROM test_topics WHERE test_id = ?").bind(t.id), ...topicStmts(c.env.DB, t.id, input.topics)]
      : []),
  ]);
  return c.json({ test: await testDetail(c.env.DB, t.id) });
});

admin.post("/tests/:id/publish", async (c) => {
  const t = await getTest(c.env.DB, c.req.param("id"));
  requireDraft(t);
  if (t.source_mode === "bank_only") {
    const { results } = await c.env.DB.prepare(
      `SELECT tp.name, (SELECT COUNT(*) FROM questions q WHERE q.topic_id = tt.topic_id AND q.status = 'active') AS n
       FROM test_topics tt JOIN topics tp ON tp.id = tt.topic_id WHERE tt.test_id = ?`,
    ).bind(t.id).all<{ name: string; n: number }>();
    const empty = results.filter((r) => r.n === 0).map((r) => r.name);
    if (empty.length) fail(409, `Bank-only test needs active bank questions for every topic (missing: ${empty.join(", ")})`);
  }
  await c.env.DB.prepare("UPDATE tests SET status = 'published', updated_at = ? WHERE id = ?").bind(nowIso(), t.id).run();
  return c.json({ test: await testDetail(c.env.DB, t.id) });
});

admin.post("/tests/:id/archive", async (c) => {
  const t = await getTest(c.env.DB, c.req.param("id"));
  await c.env.DB.prepare("UPDATE tests SET status = 'archived', updated_at = ? WHERE id = ?").bind(nowIso(), t.id).run();
  return c.json({ test: await testDetail(c.env.DB, t.id) });
});

admin.delete("/tests/:id", async (c) => {
  const t = await getTest(c.env.DB, c.req.param("id"));
  requireDraft(t);
  await c.env.DB.prepare("DELETE FROM tests WHERE id = ?").bind(t.id).run();
  return c.body(null, 204);
});

// ---- Invitations & sessions (FR-12, FR-13) ---------------------------------------------------------
admin.post("/tests/:id/invitations", async (c) => {
  const t = await getTest(c.env.DB, c.req.param("id"));
  if (t.status !== "published") fail(409, "Only published tests accept invitations");
  const input = await body(c, inviteRequest);
  await c.env.DB.prepare(
    `INSERT INTO people (id, name, email, kind) VALUES (?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET name = excluded.name, kind = COALESCE(?, kind)`,
  ).bind(newId("pp"), input.name, input.email, input.kind ?? "candidate", input.kind ?? null).run();
  const person = await c.env.DB.prepare("SELECT id, name, email, kind FROM people WHERE email = ?").bind(input.email)
    .first<{ id: string; name: string; email: string; kind: string }>();

  const token = newToken();
  const sessionId = newId("ss");
  const days = input.expires_in_days ?? (Number(c.env.INVITE_TTL_DAYS) || 7);
  const expires = addMs(nowIso(), days * 86_400_000);
  await c.env.DB.prepare("INSERT INTO sessions (id, test_id, person_id, token_hash, invite_expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(sessionId, t.id, person!.id, await sha256Hex(token), expires).run();
  return c.json(
    {
      session_id: sessionId,
      person,
      invite_expires_at: expires,
      token, // returned once; only its hash is stored
      url: `${new URL(c.req.url).origin}/take.html#${token}`,
    },
    201,
  );
});

admin.get("/tests/:id/sessions", async (c) => {
  const t = await getTest(c.env.DB, c.req.param("id"));
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.status, s.invite_expires_at, s.started_at, s.ended_at, s.end_reason, s.overall_score, s.error, s.created_at,
       p.name AS person_name, p.email AS person_email, p.kind AS person_kind, r.recommendation,
       (SELECT COUNT(*) FROM session_items i WHERE i.session_id = s.id AND i.parent_item_id IS NULL AND i.status != 'skipped') AS questions
     FROM sessions s JOIN people p ON p.id = s.person_id LEFT JOIN reports r ON r.session_id = s.id
     WHERE s.test_id = ? ORDER BY s.created_at DESC`,
  ).bind(t.id).all();
  return c.json({ sessions: results });
});

async function getSession(db: D1Database, id: string): Promise<SessionRow> {
  const s = await db.prepare("SELECT * FROM sessions WHERE id = ?").bind(id).first<SessionRow>();
  if (!s) fail(404, "Session not found");
  return s;
}

admin.get("/sessions/:id", async (c) => {
  const db = c.env.DB;
  const s = await getSession(db, c.req.param("id"));
  const test = await getTest(db, s.test_id);
  const [person, items, events, report, topics] = await Promise.all([
    db.prepare("SELECT id, name, email, kind FROM people WHERE id = ?").bind(s.person_id).first(),
    db.prepare("SELECT * FROM session_items WHERE session_id = ? ORDER BY seq").bind(s.id).all<ItemRow>(),
    db.prepare("SELECT type, detail, occurred_at FROM session_events WHERE session_id = ? ORDER BY id").bind(s.id).all(),
    loadReport(db, s, test),
    db.prepare("SELECT id, name FROM topics").all<{ id: string; name: string }>(),
  ]);
  const names = new Map(topics.results.map((t) => [t.id, t.name]));
  const { token_hash: _omit, ...session } = s;
  return c.json({
    session,
    person,
    test: { id: test.id, title: test.title, purpose: test.purpose, duration_minutes: test.duration_minutes },
    ...report,
    items: items.results.map((i) => ({
      id: i.id, seq: i.seq, parent_item_id: i.parent_item_id, question_id: i.question_id,
      topic: names.get(i.topic_id) ?? i.topic_id, subtopic: i.subtopic_id ? names.get(i.subtopic_id) ?? null : null,
      type: i.type, difficulty: i.difficulty, focus: i.focus, prompt: i.prompt, status: i.status,
      content: parseJson(i.content_json, {}), answer_key: parseJson(i.answer_key_json, {}), response: parseJson(i.response_json, null),
      score: i.score, feedback: i.feedback, confidence: i.confidence, graded_by: i.graded_by,
      presented_at: i.presented_at, answered_at: i.answered_at,
    })),
    events: events.results,
  });
});

admin.post("/sessions/:id/revoke", async (c) => {
  const s = await getSession(c.env.DB, c.req.param("id"));
  if (s.status !== "invited") fail(409, `Only unused invitations can be revoked (status: ${s.status})`);
  await c.env.DB.prepare("UPDATE sessions SET status = 'revoked' WHERE id = ? AND status = 'invited'").bind(s.id).run();
  return c.json({ session_id: s.id, status: "revoked" });
});

admin.post("/sessions/:id/reevaluate", async (c) => {
  const s = await getSession(c.env.DB, c.req.param("id"));
  if (!["completed", "evaluated", "failed"].includes(s.status)) fail(409, `Session cannot be re-evaluated in status ${s.status}`);
  let workflowId: string;
  try {
    workflowId = await startEvaluation(c.env, s.id, c.req.query("regrade") === "true");
  } catch {
    fail(503, "Could not start the evaluation workflow; try again");
  }
  return c.json({ session_id: s.id, status: "evaluating", workflow_id: workflowId }, 202);
});

admin.get("/sessions/:id/workflow", async (c) => {
  const s = await getSession(c.env.DB, c.req.param("id"));
  if (!s.workflow_id) fail(404, "No evaluation has run for this session");
  const instance = await c.env.EVALUATION_WORKFLOW.get(s.workflow_id);
  return c.json({ workflow_id: s.workflow_id, ...(await instance.status()) });
});

// ---- Human override (FR-31) ----------------------------------------------------------------------------
admin.patch("/items/:id", async (c) => {
  const input = await body(c, itemOverride);
  const item = await c.env.DB.prepare("SELECT * FROM session_items WHERE id = ?").bind(c.req.param("id")).first<ItemRow>();
  if (!item) fail(404, "Item not found");
  if (item.status === "presented" || item.status === "skipped") fail(409, "Only answered items can be graded");
  const s = await getSession(c.env.DB, item.session_id);
  if (!["completed", "evaluated", "failed"].includes(s.status)) fail(409, `Cannot override while the session is ${s.status}`);
  await c.env.DB.prepare(
    "UPDATE session_items SET status = 'graded', score = ?, feedback = ?, confidence = 1, graded_by = 'human', graded_at = ? WHERE id = ?",
  ).bind(input.score, input.feedback ?? item.feedback ?? "Score set by evaluator.", nowIso(), item.id).run();
  const r = await recomputeAndStore(c.env.DB, s.id);
  return c.json({ item_id: item.id, overall_score: r.overall, topics: r.topics });
});
