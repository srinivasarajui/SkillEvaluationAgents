import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import { principal, requirePermission, requireStaff } from "../auth/principal";
import { describeModels } from "../llm/router";
import { LlmError } from "../llm/types";
import { appOrigin, takeUrl } from "../lib/links";
import { linkMail, sendMail, type MailResult } from "../lib/mailer";
import { questionBody, rowToBody, splitBody } from "../lib/questions";
import type { ItemRow, QuestionRow, SessionRow, TestRow, TopicRow } from "../lib/types";
import { addMs, fail, newId, newToken, nowIso, parseJson, sha256Hex } from "../lib/util";
import {
  formatIssues, generateRequest, inviteRequest, itemOverride, json, query, questionCreate, questionListQuery, questionPatch,
  testCreate, testUpdate, topicCreate, topicUpdate,
} from "../lib/validation";
import { sessionTrails, weeklyCounts } from "../services/muggu";
import { defaultLevelFor } from "../services/proctoring";
import { loadReport, recomputeAndStore } from "../services/results";
import { bankScopeFilter, checkStoredQuestion, generateInScope, questionScopeStatements, sessionScopeSummary, snapshotTestScope } from "../services/scope";
import { startEvaluation } from "../services/session";
import { access, ensureParticipantAccount, hasPendingStaffInvitation, PENDING_STAFF, type PersonRow } from "./access";
import { groups, personTeamId, setPersonTeam } from "./groups";

// ---- Helpers ----------------------------------------------------------------------------------
/** Session columns that are proctoring data: returned to staff with proctoring.view only. */
const PROCTORING_SESSION_FIELDS = [
  "client_ip", "client_user_agent", "client_lease_id", "client_lease_expires_at", "proctoring_consent_json", "proctoring_override_reason",
] as const;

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
  const scoped = q as QuestionRow & { scope_check?: "pending" | "pass" | "fail" | "overridden"; flags_json?: string };
  return {
    id: q.id, topic_id: q.topic_id, subtopic_id: q.subtopic_id, status: q.status, source: q.source,
    times_used: q.times_used, created_at: q.created_at, updated_at: q.updated_at,
    scope_check: scoped.scope_check ?? "pending", flags: parseJson<string[]>(scoped.flags_json, []), ...rowToBody(q),
  };
}

async function getQuestion(db: D1Database, id: string): Promise<QuestionRow> {
  const row = await db.prepare("SELECT * FROM questions WHERE id = ?").bind(id).first<QuestionRow>();
  if (!row) fail(404, "Question not found");
  return row;
}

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
  const topics = results.map(({ subtopic_ids_json, ...r }) => ({ ...r, subtopic_ids: parseJson<string[]>(subtopic_ids_json, []) }));
  // Sub-topic names, so the test page needs no topics permission to show them.
  const subIds = [...new Set(topics.flatMap((x) => x.subtopic_ids))];
  const names = new Map<string, string>();
  if (subIds.length) {
    const subs = await db.prepare("SELECT id, name FROM topics WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(subIds)).all<{ id: string; name: string }>();
    for (const r of subs.results) names.set(r.id, r.name);
  }
  return {
    ...rest,
    followups_enabled: t.followups_enabled === 1,
    question_types: parseJson<string[]>(question_types_json, []),
    topics: topics.map((x) => ({ ...x, subtopics: x.subtopic_ids.map((id) => ({ id, name: names.get(id) ?? id })) })),
  };
}

async function checkCohort(db: D1Database, id: string | null | undefined) {
  if (id && !(await db.prepare("SELECT 1 FROM cohorts WHERE id = ?").bind(id).first())) fail(422, "cohort_id must be an existing cohort");
}

interface CalibrationRow {
  seq: number;
  item_id: string | null;
  source: "random" | "engine" | "agent";
  rec_json: string | null;
  target_json: string;
  surprise: "harder" | "easier" | null;
  reason: string | null;
  fallback_reason: string | null;
  violations_json: string | null;
  served_question_id: string | null;
  served_difficulty: number | null;
  served_tier: string | null;
  model: string | null;
  latency_ms: number | null;
  created_at: string;
}

/**
 * Exposure of the questions this session served, in the test's window (FR-58): to everyone, to the
 * session's cohort and team, and whether each was over the soft cap for those groups.
 */
async function sessionExposure(db: D1Database, s: SessionRow, test: TestRow) {
  const since = new Date(Date.now() - test.exposure_window_days * 86_400_000).toISOString();
  const { results } = await db.prepare(
    `SELECT e.question_id, e.item_id,
       (SELECT COUNT(*) FROM exposures x WHERE x.question_id = e.question_id AND x.exposed_at >= ?2) AS all_window,
       (SELECT COUNT(*) FROM exposures x WHERE x.question_id = e.question_id AND x.exposed_at >= ?2 AND x.cohort_id = ?3) AS cohort_window,
       (SELECT COUNT(*) FROM exposures x WHERE x.question_id = e.question_id AND x.exposed_at >= ?2 AND x.team_id = ?4) AS team_window,
       (SELECT COUNT(*) FROM exposures x WHERE x.question_id = e.question_id) AS all_time
     FROM exposures e WHERE e.session_id = ?1 ORDER BY e.id`,
  ).bind(s.id, since, s.cohort_id, s.team_id).all<{
    question_id: string; item_id: string | null; all_window: number; cohort_window: number; team_window: number; all_time: number;
  }>();
  return {
    window_days: test.exposure_window_days,
    soft_cap: test.exposure_soft_cap,
    questions: results.map((r) => ({ ...r, over_cap: r.cohort_window > test.exposure_soft_cap || r.team_window > test.exposure_soft_cap })),
  };
}

async function getSession(db: D1Database, id: string): Promise<SessionRow> {
  const s = await db.prepare("SELECT * FROM sessions WHERE id = ?").bind(id).first<SessionRow>();
  if (!s) fail(404, "Session not found");
  return s;
}

/** Score at or above which a session counts as a pass on the dashboard (Advanced and up). */
const PASS_SCORE = 6;
/** AI grades below this confidence are flagged for review on the dashboard. */
const LOW_CONFIDENCE = 0.6;
/** Sessions with at least this many integrity signals (tab switches, pastes, ...) are flagged on the dashboard. */
const INTEGRITY_FLAG_EVENTS = 3;

async function emailTestLink(env: Env, person: PersonRow, test: TestRow, url: string, expires: string): Promise<MailResult> {
  return sendMail(env, linkMail(
    person.email,
    `You're invited: ${test.title}`,
    `You have been invited to take "${test.title}", a ${test.duration_minutes}-minute adaptive technical assessment.`,
    "Open your private test link",
    url,
    `The link is personal; please don't share it. It works until ${expires.slice(0, 10)}.`,
  ));
}

// ---- Content: topics, question bank, tests, sessions --------------------------------------------
const content = new Hono<AppEnv>()
  .get("/config/llm", requirePermission("dashboard.view", "questions.manage"), (c) =>
    c.json({ agents: describeModels(c.env), gateway: c.env.AI_GATEWAY_ID ?? null }))

  // ---- Dashboard -------------------------------------------------------------------------------
  .get("/dashboard", requirePermission("dashboard.view"), async (c) => {
    const db = c.env.DB;
    const canSeeProctoring = principal(c).permissions.has("proctoring.view");
    const since = addMs(nowIso(), -30 * 86_400_000);
    const week = addMs(nowIso(), -7 * 86_400_000);
    const eightWeeks = addMs(nowIso(), -56 * 86_400_000);
    const [live, ended] = await Promise.all([
      db.prepare(
        `SELECT s.id, s.started_at, s.deadline_at, t.id AS test_id, t.title AS test_title, t.max_questions, p.name AS person_name
         FROM sessions s JOIN tests t ON t.id = s.test_id JOIN people p ON p.id = s.person_id
         WHERE s.status = 'in_progress' ORDER BY s.started_at, s.id LIMIT 20`,
      ).all<{ id: string; started_at: string | null; deadline_at: string | null; test_id: string; test_title: string; max_questions: number; person_name: string }>(),
      db.prepare("SELECT ended_at FROM sessions WHERE ended_at >= ?").bind(eightWeeks).all<{ ended_at: string }>(),
    ]);
    const [byStatus, recent, thisWeek, topics, tests, latest, activity, lowConfidence, integrity, failed] = await Promise.all([
      db.prepare("SELECT status, COUNT(*) AS n FROM sessions GROUP BY status").all<{ status: string; n: number }>(),
      db.prepare(
        `SELECT COUNT(*) AS taken, SUM(CASE WHEN overall_score >= ?1 THEN 1 ELSE 0 END) AS passed, AVG(overall_score) AS avg_score
         FROM sessions WHERE status = 'evaluated' AND evaluated_at >= ?2`,
      ).bind(PASS_SCORE, since).first<{ taken: number; passed: number | null; avg_score: number | null }>(),
      db.prepare(
        `SELECT SUM(CASE WHEN created_at >= ?1 THEN 1 ELSE 0 END) AS invited,
           SUM(CASE WHEN started_at >= ?1 THEN 1 ELSE 0 END) AS started,
           SUM(CASE WHEN ended_at >= ?1 THEN 1 ELSE 0 END) AS finished,
           SUM(CASE WHEN status = 'evaluated' AND evaluated_at >= ?1 THEN 1 ELSE 0 END) AS evaluated,
           AVG(CASE WHEN status = 'evaluated' AND evaluated_at >= ?1 THEN overall_score END) AS avg_score
         FROM sessions`,
      ).bind(week).first<{ invited: number | null; started: number | null; finished: number | null; evaluated: number | null; avg_score: number | null }>(),
      db.prepare(
        `SELECT tr.topic_id, tp.name, COUNT(*) AS sessions, AVG(tr.score) AS avg_score
         FROM topic_results tr JOIN topics tp ON tp.id = tr.topic_id JOIN sessions s ON s.id = tr.session_id
         WHERE tr.score IS NOT NULL AND s.status = 'evaluated'
         GROUP BY tr.topic_id ORDER BY sessions DESC, tp.name LIMIT 20`,
      ).all<{ topic_id: string; name: string; sessions: number; avg_score: number }>(),
      db.prepare(
        `SELECT t.id, t.title, t.purpose, t.status, COUNT(s.id) AS sessions,
           SUM(CASE WHEN s.status = 'evaluated' THEN 1 ELSE 0 END) AS evaluated,
           SUM(CASE WHEN s.status = 'evaluated' AND s.overall_score >= ?1 THEN 1 ELSE 0 END) AS passed,
           AVG(CASE WHEN s.status = 'evaluated' THEN s.overall_score END) AS avg_score
         FROM tests t LEFT JOIN sessions s ON s.test_id = t.id
         WHERE t.status != 'draft' GROUP BY t.id ORDER BY t.created_at DESC LIMIT 20`,
      ).bind(PASS_SCORE).all<{ id: string; title: string; purpose: string; status: string; sessions: number; evaluated: number; passed: number; avg_score: number | null }>(),
      db.prepare(
        `SELECT s.id, s.overall_score, s.evaluated_at, t.title AS test_title, p.name AS person_name, p.kind AS person_kind
         FROM sessions s JOIN tests t ON t.id = s.test_id JOIN people p ON p.id = s.person_id
         WHERE s.status = 'evaluated' ORDER BY s.evaluated_at DESC LIMIT 10`,
      ).all<{ id: string; overall_score: number | null; evaluated_at: string; test_title: string; person_name: string; person_kind: string }>(),
      // Latest activity of any kind: invited, started, finished or evaluated.
      db.prepare(
        `SELECT s.id, s.status, s.overall_score, s.end_reason, t.id AS test_id, t.title AS test_title, p.name AS person_name, p.kind AS person_kind,
           COALESCE(s.evaluated_at, s.ended_at, s.started_at, s.created_at) AS at
         FROM sessions s JOIN tests t ON t.id = s.test_id JOIN people p ON p.id = s.person_id
         ORDER BY at DESC LIMIT 12`,
      ).all<{ id: string; status: string; overall_score: number | null; end_reason: string | null; test_id: string; test_title: string; person_name: string; person_kind: string; at: string }>(),
      db.prepare(
        `SELECT s.id AS session_id, p.name AS person_name, t.title AS test_title, COUNT(*) AS n, MIN(i.confidence) AS lowest, MAX(i.graded_at) AS at
         FROM session_items i JOIN sessions s ON s.id = i.session_id JOIN tests t ON t.id = s.test_id JOIN people p ON p.id = s.person_id
         WHERE i.graded_by = 'ai' AND i.confidence IS NOT NULL AND i.confidence < ?1
         GROUP BY s.id ORDER BY at DESC LIMIT 10`,
      ).bind(LOW_CONFIDENCE).all<{ session_id: string; person_name: string; test_title: string; n: number; lowest: number; at: string }>(),
      db.prepare(
        `SELECT s.id AS session_id, p.name AS person_name, t.title AS test_title, COUNT(*) AS n, MAX(e.occurred_at) AS at,
           group_concat(DISTINCT e.type) AS types
         FROM session_events e JOIN sessions s ON s.id = e.session_id JOIN tests t ON t.id = s.test_id JOIN people p ON p.id = s.person_id
         GROUP BY s.id HAVING n >= ?1
         ${canSeeProctoring ? `UNION ALL
         SELECT s.id, p.name, t.title, (SELECT COUNT(*) FROM proctor_events pe WHERE pe.session_id = s.id AND pe.severity != 'info'),
           ir.computed_at, ir.level || ' proctoring concern'
         FROM integrity_reviews ir JOIN sessions s ON s.id = ir.session_id JOIN tests t ON t.id = s.test_id JOIN people p ON p.id = s.person_id
         WHERE ir.status = 'open' AND ir.level IN ('medium', 'high')` : ""}
         ORDER BY at DESC LIMIT 10`,
      ).bind(INTEGRITY_FLAG_EVENTS).all<{ session_id: string; person_name: string; test_title: string; n: number; at: string; types: string }>(),
      db.prepare(
        `SELECT s.id AS session_id, p.name AS person_name, t.title AS test_title, s.error, COALESCE(s.ended_at, s.created_at) AS at
         FROM sessions s JOIN tests t ON t.id = s.test_id JOIN people p ON p.id = s.person_id
         WHERE s.status = 'failed' ORDER BY at DESC LIMIT 10`,
      ).all<{ session_id: string; person_name: string; test_title: string; error: string | null; at: string }>(),
    ]);
    const rate = (passed: number | null, n: number) => (n ? Math.round(((passed ?? 0) / n) * 1000) / 1000 : null);
    const statusCounts: Record<string, number> = Object.fromEntries(byStatus.results.map((r) => [r.status, r.n]));
    /** Sessions a reviewer should look at: low-confidence AI grades, many integrity signals, failed evaluations. */
    const flags = [
      ...failed.results.map((f) => ({
        kind: "evaluation_failed" as const, session_id: f.session_id, person_name: f.person_name, test_title: f.test_title, count: 1,
        detail: f.error ?? "The evaluation did not finish", at: f.at,
      })),
      ...lowConfidence.results.map((f) => ({
        kind: "low_confidence" as const, session_id: f.session_id, person_name: f.person_name, test_title: f.test_title, count: f.n,
        detail: `${f.n} AI-graded answer${f.n === 1 ? "" : "s"} below ${Math.round(LOW_CONFIDENCE * 100)}% confidence (lowest ${Math.round(f.lowest * 100)}%)`,
        at: f.at,
      })),
      ...integrity.results.map((f) => ({
        kind: "integrity" as const, session_id: f.session_id, person_name: f.person_name, test_title: f.test_title, count: f.n,
        detail: `${f.n} integrity signals (${f.types.split(",").join(", ")})`, at: f.at,
      })),
    ].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 20);
    const trails = await sessionTrails(db, [...live.results.map((l) => l.id), ...flags.map((f) => f.session_id), ...activity.results.map((a) => a.id)]);
    return c.json({
      /** Sessions finished per week, the last 8 weeks, oldest first. */
      weekly: weeklyCounts(ended.results.map((e) => e.ended_at), Date.now()),
      /** Sessions being taken right now, oldest start first so rows keep their place as they update. */
      live: live.results,
      /** Each listed session's questions so far (live, flagged and recent sessions), for its muggu thumbnail. */
      trails,
      pass_score: PASS_SCORE,
      sessions_by_status: statusCounts,
      in_progress: statusCounts.in_progress ?? 0,
      this_week: {
        invited: thisWeek?.invited ?? 0,
        started: thisWeek?.started ?? 0,
        finished: thisWeek?.finished ?? 0,
        evaluated: thisWeek?.evaluated ?? 0,
        avg_score: thisWeek?.avg_score === null || thisWeek?.avg_score === undefined ? null : Math.round(thisWeek.avg_score * 10) / 10,
      },
      last_30_days: {
        evaluated: recent?.taken ?? 0,
        pass_rate: rate(recent?.passed ?? 0, recent?.taken ?? 0),
        avg_score: recent?.avg_score ?? null,
      },
      topics: topics.results,
      tests: tests.results.map((t) => ({ ...t, pass_rate: rate(t.passed, t.evaluated) })),
      recent: latest.results,
      activity: activity.results,
      flags,
    });
  })

  // ---- Topics & sub-topics (FR-1, FR-2) ----------------------------------------------------------
  .get("/topics", requirePermission("topics.manage", "questions.manage", "tests.manage", "dashboard.view"), async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT t.*, (SELECT COUNT(*) FROM questions q WHERE q.topic_id = t.id OR q.subtopic_id = t.id) AS question_count
       FROM topics t ORDER BY COALESCE(t.parent_id, t.id), t.parent_id IS NOT NULL, t.name`,
    ).all<TopicRow & { question_count: number }>();
    const tops = results.filter((t) => !t.parent_id);
    return c.json({ topics: tops.map((t) => ({ ...t, subtopics: results.filter((s) => s.parent_id === t.id) })) });
  })

  .post("/topics", requirePermission("topics.manage"), json(topicCreate), async (c) => {
    const input = c.req.valid("json");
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
  })

  .patch("/topics/:id", requirePermission("topics.manage"), json(topicUpdate), async (c) => {
    const t = await getTopic(c.env.DB, c.req.param("id"));
    const input = c.req.valid("json");
    const n = { ...t, ...input };
    if (input.name && input.name.toLowerCase() !== t.name.toLowerCase()) {
      const clash = await c.env.DB.prepare("SELECT id FROM topics WHERE COALESCE(parent_id, '') = ? AND name = ? COLLATE NOCASE")
        .bind(t.parent_id ?? "", input.name).first();
      if (clash) fail(409, `"${input.name}" already exists here`);
    }
    await c.env.DB.prepare("UPDATE topics SET name = ?, description = ? WHERE id = ?").bind(n.name, n.description, t.id).run();
    return c.json({ topic: n });
  })

  .delete("/topics/:id", requirePermission("topics.manage"), async (c) => {
    const t = await getTopic(c.env.DB, c.req.param("id"));
    const used = await c.env.DB.prepare(
      `SELECT 1 FROM topics WHERE parent_id = ?1
       UNION SELECT 1 FROM questions WHERE topic_id = ?1 OR subtopic_id = ?1
       UNION SELECT 1 FROM test_topics WHERE topic_id = ?1 OR subtopic_ids_json LIKE '%"' || ?1 || '"%'
       UNION SELECT 1 FROM session_items WHERE topic_id = ?1 OR subtopic_id = ?1 LIMIT 1`,
    ).bind(t.id).first();
    if (used) fail(409, "Topic has sub-topics or is used by questions, tests or sessions");
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM scope_items WHERE owner_kind = 'topic' AND owner_id = ?").bind(t.id),
      c.env.DB.prepare("DELETE FROM topics WHERE id = ?").bind(t.id),
    ]);
    return c.body(null, 204);
  })

  // ---- Question bank (FR-3..8) --------------------------------------------------------------------
  .get("/questions", requirePermission("questions.manage"), query(questionListQuery), async (c) => {
    const q = c.req.valid("query");
    const where: string[] = [];
    const binds: unknown[] = [];
    for (const [col, val] of [["topic_id", q.topic_id], ["subtopic_id", q.subtopic_id], ["type", q.type], ["status", q.status], ["source", q.source]] as const) {
      if (val) {
        where.push(`${col} = ?`);
        binds.push(val);
      }
    }
    const limit = Math.max(1, Math.min(500, Math.floor(Number(q.limit)) || 200));
    const { results } = await c.env.DB.prepare(
      `SELECT * FROM questions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ${limit}`,
    ).bind(...binds).all<QuestionRow>();
    return c.json({ questions: results.map(presentQuestion) });
  })

  .post("/questions", requirePermission("questions.manage"), json(questionCreate), async (c) => {
    const q = c.req.valid("json");
    await checkTopicPair(c.env.DB, q.topic_id, q.subtopic_id);
    const { content: shown, key } = splitBody(q);
    const id = newId("q");
    await c.env.DB.prepare(
      `INSERT INTO questions (id, topic_id, subtopic_id, type, difficulty, focus, prompt, content_json, answer_key_json, status, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual')`,
    ).bind(id, q.topic_id, q.subtopic_id ?? null, q.type, q.difficulty, q.focus, q.prompt,
      JSON.stringify(shown), JSON.stringify(key), q.status).run();
    await checkStoredQuestion(c.env, id, "never");
    return c.json({ question: presentQuestion(await getQuestion(c.env.DB, id)) }, 201);
  })

  .get("/questions/:id", requirePermission("questions.manage"), async (c) =>
    c.json({ question: presentQuestion(await getQuestion(c.env.DB, c.req.param("id"))) }))

  /** Replace a question's body (type may not change) or just its status. */
  .patch("/questions/:id", requirePermission("questions.manage"), json(questionPatch), async (c) => {
    const row = await getQuestion(c.env.DB, c.req.param("id"));
    const raw = c.req.valid("json");
    // FR-6, FR-52: making a generated question live is an approval, so it needs questions.review and is
    // recorded the same way as a bulk approve. Hand-written questions can be activated by their managers.
    const p = principal(c);
    const activating = raw.status === "active" && row.status !== "active";
    if (activating && row.source !== "manual" && !p.permissions.has("questions.review")) {
      fail(403, 'Approving a generated question needs the "questions.review" permission');
    }
    if (Object.keys(raw).length === 1 && "status" in raw && raw.status) {
      await c.env.DB.prepare("UPDATE questions SET status = ?, updated_at = ? WHERE id = ?").bind(raw.status, nowIso(), row.id).run();
    } else {
      const q = questionBody.safeParse({ ...rowToBody(row), ...raw, type: row.type });
      if (!q.success) fail(422, formatIssues(q.error.issues));
      const status = raw.status ?? row.status;
      const { content: shown, key } = splitBody(q.data);
      await c.env.DB.prepare(
        `UPDATE questions SET difficulty = ?, focus = ?, prompt = ?, content_json = ?, answer_key_json = ?, status = ?, updated_at = ? WHERE id = ?`,
      ).bind(q.data.difficulty, q.data.focus, q.data.prompt, JSON.stringify(shown), JSON.stringify(key), status, nowIso(), row.id).run();
      await checkStoredQuestion(c.env, row.id, "never");
    }
    if (activating) {
      const at = nowIso();
      await c.env.DB.prepare(
        `UPDATE questions SET reviewed_by = ?, reviewed_at = ?, retired_reason = NULL,
           scope_check = CASE WHEN scope_check = 'fail' THEN 'overridden' ELSE scope_check END WHERE id = ?`,
      ).bind(p.actorId, at, row.id).run();
    }
    return c.json({ question: presentQuestion(await getQuestion(c.env.DB, row.id)) });
  })

  .delete("/questions/:id", requirePermission("questions.manage"), async (c) => {
    const id = c.req.param("id");
    const used = await c.env.DB.prepare("SELECT 1 FROM session_items WHERE question_id = ? LIMIT 1").bind(id).first();
    if (used) fail(409, "Question has been used in sessions; retire it instead");
    const res = await c.env.DB.prepare("DELETE FROM questions WHERE id = ?").bind(id).run();
    if (!res.meta.changes) fail(404, "Question not found");
    return c.body(null, 204);
  })

  .post("/questions/generate", requirePermission("questions.manage"), json(generateRequest), async (c) => {
    const req = c.req.valid("json");
    const { topic, sub } = await checkTopicPair(c.env.DB, req.topic_id, req.subtopic_id);
    const { results: existing } = await c.env.DB.prepare(
      "SELECT prompt FROM questions WHERE topic_id = ? AND type = ? ORDER BY created_at DESC LIMIT 25",
    ).bind(req.topic_id, req.type).all<{ prompt: string }>();
    let generated;
    try {
      // FR-46: every draft passes the scope check; out-of-scope items are regenerated once, then saved as flagged drafts.
      generated = await generateInScope(c.env, {
        topic: { name: topic.name, description: topic.description },
        subtopic: sub ? { name: sub.name, description: sub.description } : null,
        type: req.type,
        difficulty: req.difficulty,
        count: req.count,
        focus: req.focus,
        language: req.language,
        avoid: existing.map((e) => e.prompt),
      }, { topicId: req.topic_id, subtopicId: req.subtopic_id ?? null });
    } catch (e) {
      if (e instanceof LlmError || e instanceof Error) fail(502, e.message);
      throw e;
    }
    const ids: string[] = [];
    const toSave = [
      ...generated.accepted.map((q) => ({ q, flags: q.report.status === "pending" ? ["scope_unchecked"] : [] })),
      ...generated.flagged.map((q) => ({ q, flags: ["out_of_scope"] })),
    ];
    await c.env.DB.batch(
      toSave.flatMap(({ q: checked, flags }) => {
        const q = checked.body;
        const { content: shown, key } = splitBody(q);
        const id = newId("q");
        ids.push(id);
        return [
          c.env.DB.prepare(
            `INSERT INTO questions (id, topic_id, subtopic_id, type, difficulty, focus, prompt, content_json, answer_key_json, status, source)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'ai')`,
          ).bind(id, req.topic_id, req.subtopic_id ?? null, q.type, q.difficulty, q.focus, q.prompt, JSON.stringify(shown), JSON.stringify(key)),
          ...questionScopeStatements(c.env.DB, id, checked, generated.version, flags),
        ];
      }),
    );
    const { results } = await c.env.DB.prepare(`SELECT * FROM questions WHERE id IN (SELECT value FROM json_each(?)) ORDER BY created_at`)
      .bind(JSON.stringify(ids)).all<QuestionRow>();
    return c.json({ questions: results.map(presentQuestion), rejected: generated.rejected }, 201);
  })

  // ---- Tests (FR-9..11) ---------------------------------------------------------------------------
  .get("/tests", requirePermission("tests.manage", "tests.publish", "invitations.manage", "sessions.view", "dashboard.view"), async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT t.id, t.title, t.purpose, t.duration_minutes, t.status, t.created_at,
         (SELECT COUNT(*) FROM sessions s WHERE s.test_id = t.id) AS session_count
       FROM tests t ORDER BY t.created_at DESC`,
    ).all<{ id: string; title: string; purpose: string; duration_minutes: number; status: string; created_at: string; session_count: number }>();
    return c.json({ tests: results });
  })

  .post("/tests", requirePermission("tests.manage"), json(testCreate), async (c) => {
    const input = c.req.valid("json");
    await validateTestTopics(c.env.DB, input.topics);
    await checkCohort(c.env.DB, input.default_cohort_id);
    const id = newId("ts");
    const visibility = input.report_visibility ?? (input.purpose === "internal" ? "candidate_full" : "evaluator");
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO tests (id, title, description, purpose, duration_minutes, start_difficulty, max_questions, question_types_json,
           source_mode, followups_enabled, max_followups, report_visibility, surprise_rate, agent_runtime, default_cohort_id,
           exposure_window_days, exposure_soft_cap)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, input.title, input.description, input.purpose, input.duration_minutes, input.start_difficulty, input.max_questions,
        JSON.stringify([...new Set(input.question_types)]), input.source_mode, input.followups_enabled ? 1 : 0, input.max_followups, visibility,
        input.surprise_rate, input.agent_runtime, input.default_cohort_id, input.exposure_window_days, input.exposure_soft_cap),
      ...topicStmts(c.env.DB, id, input.topics),
      c.env.DB.prepare("UPDATE tests SET proctoring_level = ? WHERE id = ?").bind(input.proctoring_level ?? defaultLevelFor(input.purpose), id),
    ]);
    return c.json({ test: await testDetail(c.env.DB, id) }, 201);
  })

  .get("/tests/:id", requirePermission("tests.manage", "tests.publish", "invitations.manage", "sessions.view", "dashboard.view"), async (c) =>
    c.json({ test: await testDetail(c.env.DB, c.req.param("id")) }))

  .patch("/tests/:id", requirePermission("tests.manage"), json(testUpdate), async (c) => {
    const t = await getTest(c.env.DB, c.req.param("id"));
    requireDraft(t);
    const input = c.req.valid("json");
    if (input.topics) await validateTestTopics(c.env.DB, input.topics);
    if (input.default_cohort_id) await checkCohort(c.env.DB, input.default_cohort_id);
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
           question_types_json = ?, source_mode = ?, followups_enabled = ?, max_followups = ?, report_visibility = ?,
           surprise_rate = ?, agent_runtime = ?, default_cohort_id = ?, exposure_window_days = ?, exposure_soft_cap = ?, updated_at = ?
         WHERE id = ?`,
      ).bind(n.title, n.description, n.purpose, n.duration_minutes, n.start_difficulty, n.max_questions, n.question_types_json,
        n.source_mode, n.followups_enabled, n.max_followups, n.report_visibility,
        n.surprise_rate, n.agent_runtime, n.default_cohort_id, n.exposure_window_days, n.exposure_soft_cap, nowIso(), t.id),
      ...(input.topics
        ? [c.env.DB.prepare("DELETE FROM test_topics WHERE test_id = ?").bind(t.id), ...topicStmts(c.env.DB, t.id, input.topics)]
        : []),
      ...(input.proctoring_level ? [c.env.DB.prepare("UPDATE tests SET proctoring_level = ? WHERE id = ?").bind(input.proctoring_level, t.id)] : []),
    ]);
    return c.json({ test: await testDetail(c.env.DB, t.id) });
  })

  .post("/tests/:id/publish", requirePermission("tests.publish"), async (c) => {
    const t = await getTest(c.env.DB, c.req.param("id"));
    requireDraft(t);
    await snapshotTestScope(c.env.DB, t.id); // FR-43: the effective scope is frozen at publish
    if (t.source_mode === "bank_only") {
      // Only questions the test can serve count: the allowed types, in the selected sub-topics (or in no
      // sub-topic), and inside the frozen scope (the same filter selection uses).
      const scoped = await getTest(c.env.DB, t.id);
      const types = JSON.stringify(parseJson<string[]>(t.question_types_json, []));
      const { results: topics } = await c.env.DB.prepare(
        "SELECT tt.topic_id, tt.subtopic_ids_json, tp.name FROM test_topics tt JOIN topics tp ON tp.id = tt.topic_id WHERE tt.test_id = ?",
      ).bind(t.id).all<{ topic_id: string; subtopic_ids_json: string; name: string }>();
      const empty: string[] = [];
      for (const tt of topics) {
        const filter = await bankScopeFilter(c.env, scoped, tt.topic_id);
        const r = await c.env.DB.prepare(
          `SELECT COUNT(*) AS n FROM questions q WHERE q.topic_id = ? AND q.status = 'active'
             AND q.type IN (SELECT value FROM json_each(?))
             AND (json_array_length(?) = 0 OR q.subtopic_id IS NULL OR q.subtopic_id IN (SELECT value FROM json_each(?)))
             AND ${filter.sql}`,
        ).bind(tt.topic_id, types, tt.subtopic_ids_json, tt.subtopic_ids_json, ...filter.binds).first<{ n: number }>();
        if (!r?.n) empty.push(tt.name);
      }
      if (empty.length) {
        fail(409, `Bank-only test needs active bank questions of its question types and scope for every topic (missing: ${empty.join(", ")})`);
      }
    }
    await c.env.DB.prepare("UPDATE tests SET status = 'published', updated_at = ? WHERE id = ?").bind(nowIso(), t.id).run();
    return c.json({ test: await testDetail(c.env.DB, t.id) });
  })

  .post("/tests/:id/archive", requirePermission("tests.publish"), async (c) => {
    const t = await getTest(c.env.DB, c.req.param("id"));
    await c.env.DB.prepare("UPDATE tests SET status = 'archived', updated_at = ? WHERE id = ?").bind(nowIso(), t.id).run();
    return c.json({ test: await testDetail(c.env.DB, t.id) });
  })

  .delete("/tests/:id", requirePermission("tests.manage"), async (c) => {
    const t = await getTest(c.env.DB, c.req.param("id"));
    requireDraft(t);
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM scope_items WHERE (owner_kind = 'test' AND owner_id = ?1) OR (owner_kind = 'test_topic' AND owner_id LIKE ?1 || ':%')").bind(t.id),
      c.env.DB.prepare("DELETE FROM tests WHERE id = ?").bind(t.id),
    ]);
    return c.body(null, 204);
  })

  // ---- Invitations & sessions (FR-12, FR-13) ---------------------------------------------------------
  /**
   * Invite a person to a published test. delivery "link": a private link (emailed, and returned once);
   * "account": the person takes it from "My tests" (an account invitation is created if they have no account).
   * The private link is always returned so the admin can copy it.
   */
  .post("/tests/:id/invitations", requirePermission("invitations.manage"), json(inviteRequest), async (c) => {
    const t = await getTest(c.env.DB, c.req.param("id"));
    if (t.status !== "published") fail(409, "Only published tests accept invitations");
    const input = c.req.valid("json");
    await c.env.DB.prepare(
      `INSERT INTO people (id, name, email, kind) VALUES (?, ?, ?, ?)
       ON CONFLICT(email) DO UPDATE SET name = excluded.name, kind = COALESCE(?, kind)`,
    ).bind(newId("pp"), input.name, input.email, input.kind ?? "candidate", input.kind ?? null).run();
    const person = (await c.env.DB.prepare("SELECT id, name, email, kind, user_id FROM people WHERE email = ?").bind(input.email).first<PersonRow>())!;
    const delivery = input.delivery ?? (person.kind === "employee" ? "account" : "link");
    if (delivery === "account" && (await hasPendingStaffInvitation(c.env.DB, person))) fail(409, PENDING_STAFF);
    // Exposure groups: the cohort defaults to the test's; the team defaults to the person's (and an explicit one is kept on the person).
    const cohortId = input.cohort_id === undefined ? t.default_cohort_id : input.cohort_id;
    if (input.cohort_id) await checkCohort(c.env.DB, input.cohort_id);
    if (input.team_id && !(await c.env.DB.prepare("SELECT 1 FROM teams WHERE id = ?").bind(input.team_id).first())) fail(422, "team_id must be an existing team");
    if (input.team_id) await setPersonTeam(c.env.DB, person.id, input.team_id);
    const teamId = input.team_id === undefined ? await personTeamId(c.env.DB, person.id) : input.team_id;

    const token = newToken();
    const sessionId = newId("ss");
    const days = input.expires_in_days ?? (Number(c.env.INVITE_TTL_DAYS) || 7);
    const expires = addMs(nowIso(), days * 86_400_000);
    await c.env.DB.prepare(
      "INSERT INTO sessions (id, test_id, person_id, token_hash, invite_expires_at, delivery, cohort_id, team_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(sessionId, t.id, person.id, await sha256Hex(token), expires, delivery, cohortId ?? null, teamId ?? null).run();
    if (input.proctoring_level) {
      await c.env.DB.prepare("UPDATE sessions SET proctoring_level = ?, proctoring_override_reason = ? WHERE id = ?")
        .bind(input.proctoring_level, input.proctoring_override_reason ?? null, sessionId).run();
    }

    const origin = appOrigin(c.env, c.req.url);
    const url = takeUrl(origin, token);
    let account = null;
    let email: MailResult | null = null;
    if (delivery === "account") {
      account = await ensureParticipantAccount(c.env, person, origin, principal(c).actorId, { notify: input.notify, test: t });
      email = account.email;
    } else if (input.notify) {
      email = await emailTestLink(c.env, person, t, url, expires);
    }
    const { user_id, ...personOut } = person;
    return c.json(
      {
        session_id: sessionId,
        person: { ...personOut, has_account: !!user_id || account?.status === "has_account" },
        invite_expires_at: expires,
        delivery,
        cohort_id: cohortId ?? null,
        team_id: teamId ?? null,
        token, // returned once; only its hash is stored
        url,
        account: account && { status: account.status, invitation_id: account.invitation_id, accept_url: account.accept_url },
        email,
      },
      201,
    );
  })

  /** Invitation managers without sessions.view see who was invited and the status, but no scores or results. */
  .get("/tests/:id/sessions", requirePermission("sessions.view", "invitations.manage"), async (c) => {
    const t = await getTest(c.env.DB, c.req.param("id"));
    const canSeeResults = principal(c).permissions.has("sessions.view");
    const { results } = await c.env.DB.prepare(
      `SELECT s.id, s.status, s.delivery, s.invite_expires_at, s.started_at, s.ended_at, s.end_reason, s.end_kind, s.score_visibility,
         s.overall_score, s.error, s.created_at, s.cohort_id, (SELECT name FROM cohorts WHERE id = s.cohort_id) AS cohort_name,
         p.id AS person_id, p.name AS person_name, p.email AS person_email, p.kind AS person_kind,
         (p.user_id IS NOT NULL) AS person_has_account, r.recommendation,
         (SELECT COUNT(*) FROM session_items i WHERE i.session_id = s.id AND i.parent_item_id IS NULL AND i.status != 'skipped') AS questions
       FROM sessions s JOIN people p ON p.id = s.person_id LEFT JOIN reports r ON r.session_id = s.id
       WHERE s.test_id = ? ORDER BY s.created_at DESC`,
    ).bind(t.id).all<Record<string, unknown> & { overall_score: number | null; recommendation: string | null; error: string | null }>();
    return c.json({
      sessions: canSeeResults ? results : results.map((r) => ({ ...r, overall_score: null, recommendation: null, error: null })),
    });
  })

  .get("/sessions/:id", requirePermission("sessions.view"), async (c) => {
    const db = c.env.DB;
    const s = await getSession(db, c.req.param("id"));
    const test = await getTest(db, s.test_id);
    const [person, items, events, report, topics, decisions, exposure, groupNames] = await Promise.all([
      db.prepare("SELECT id, name, email, kind, (user_id IS NOT NULL) AS has_account FROM people WHERE id = ?").bind(s.person_id).first(),
      db.prepare("SELECT * FROM session_items WHERE session_id = ? ORDER BY seq").bind(s.id).all<ItemRow>(),
      db.prepare("SELECT type, detail, occurred_at FROM session_events WHERE session_id = ? ORDER BY id").bind(s.id).all(),
      loadReport(db, s, test),
      db.prepare("SELECT id, name FROM topics").all<{ id: string; name: string }>(),
      db.prepare(
        `SELECT seq, item_id, source, rec_json, target_json, surprise, reason, fallback_reason, violations_json, served_question_id,
           served_difficulty, served_tier, model, latency_ms, created_at
         FROM calibration_decisions WHERE session_id = ? ORDER BY seq`,
      ).bind(s.id).all<CalibrationRow>(),
      sessionExposure(db, s, test),
      db.prepare("SELECT (SELECT name FROM cohorts WHERE id = ?) AS cohort_name, (SELECT name FROM teams WHERE id = ?) AS team_name")
        .bind(s.cohort_id, s.team_id).first<{ cohort_name: string | null; team_name: string | null }>(),
    ]);
    const names = new Map(topics.results.map((t) => [t.id, t.name]));
    const servedIds = items.results.map((i) => i.question_id).filter((x): x is string => !!x);
    const [scopeInfo, scopeChecks] = await Promise.all([
      sessionScopeSummary(db, test, names).catch((e) => (console.error("session scope summary failed", e), null)),
      servedIds.length
        ? db.prepare("SELECT id, scope_check FROM questions WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(servedIds))
          .all<{ id: string; scope_check: string }>()
        : Promise.resolve({ results: [] as { id: string; scope_check: string }[] }),
    ]);
    const scopeCheckOf = new Map(scopeChecks.results.map((r) => [r.id, r.scope_check]));
    const { token_hash: _omit, account_token_hash: _omit2, ...rest } = s;
    // Proctoring data (network address, browser, camera consent, device lease, accommodation note) is for proctoring.view only.
    const session: Omit<typeof rest, (typeof PROCTORING_SESSION_FIELDS)[number]> & Partial<typeof rest> = { ...rest };
    if (!principal(c).permissions.has("proctoring.view")) {
      for (const k of PROCTORING_SESSION_FIELDS) delete (session as Record<string, unknown>)[k];
    }
    return c.json({
      session: { ...session, cohort_name: groupNames?.cohort_name ?? null, team_name: groupNames?.team_name ?? null },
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
        scope_check: i.question_id ? scopeCheckOf.get(i.question_id) ?? null : null,
      })),
      events: events.results,
      /** The scope the session ran under (frozen at publish) and how its questions were checked (FR-43, FR-46). */
      scope: scopeInfo,
      /** One row per primary item: what the engine suggested, what was chosen and what was served (FR-62). */
      calibration: decisions.results.map((d) => {
        const target = parseJson<{ topic_id: string; subtopic_id: string | null; type: string; difficulty: number } | null>(d.target_json, null);
        const rec = parseJson<{ topicId: string; type: string; difficulty: number } | null>(d.rec_json, null);
        return {
          seq: d.seq, item_id: d.item_id, source: d.source, surprise: d.surprise, reason: d.reason, fallback_reason: d.fallback_reason,
          violations: parseJson<string[]>(d.violations_json, []),
          recommended: rec && { topic: names.get(rec.topicId) ?? rec.topicId, type: rec.type, difficulty: rec.difficulty },
          target: target && { topic: names.get(target.topic_id) ?? target.topic_id, type: target.type, difficulty: target.difficulty },
          served: { question_id: d.served_question_id, difficulty: d.served_difficulty, tier: d.served_tier },
          model: d.model, latency_ms: d.latency_ms, created_at: d.created_at,
        };
      }),
      exposure,
    });
  })

  .post("/sessions/:id/revoke", requirePermission("invitations.manage"), async (c) => {
    const s = await getSession(c.env.DB, c.req.param("id"));
    if (s.status !== "invited") fail(409, `Only unused invitations can be revoked (status: ${s.status})`);
    await c.env.DB.prepare("UPDATE sessions SET status = 'revoked' WHERE id = ? AND status = 'invited'").bind(s.id).run();
    return c.json({ session_id: s.id, status: "revoked" as const });
  })

  .post("/sessions/:id/reevaluate", requirePermission("sessions.review"), async (c) => {
    const s = await getSession(c.env.DB, c.req.param("id"));
    if (!["completed", "evaluated", "failed"].includes(s.status)) fail(409, `Session cannot be re-evaluated in status ${s.status}`);
    let workflowId: string;
    try {
      workflowId = await startEvaluation(c.env, s.id, c.req.query("regrade") === "true");
    } catch {
      fail(503, "Could not start the evaluation workflow; try again");
    }
    return c.json({ session_id: s.id, status: "evaluating" as const, workflow_id: workflowId }, 202);
  })

  .get("/sessions/:id/workflow", requirePermission("sessions.view"), async (c) => {
    const s = await getSession(c.env.DB, c.req.param("id"));
    if (!s.workflow_id) fail(404, "No evaluation has run for this session");
    const instance = await c.env.EVALUATION_WORKFLOW.get(s.workflow_id);
    return c.json({ workflow_id: s.workflow_id, ...(await instance.status()) });
  })

  // ---- Human override (FR-31) ----------------------------------------------------------------------------
  .patch("/items/:id", requirePermission("sessions.review"), json(itemOverride), async (c) => {
    const input = c.req.valid("json");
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

/**
 * Staff API. Every route needs a signed-in staff user with the route's permission, or the ADMIN_API_KEY
 * bearer (all permissions). Participants get 403; anonymous callers 401.
 */
export const admin = new Hono<AppEnv>()
  .use("*", requireStaff)
  .route("/", content)
  .route("/", access)
  .route("/", groups);
