import type { Env } from "../env";
import { gradeAnswer } from "../agents/grader";
import { generateQuestionsWithSelfCheck } from "../agents/generator";
import { autoGrade } from "../engine/autograde";
import { present } from "../engine/present";
import { selectNext, type AskedItem, type Target, type TopicPlan } from "../engine/select";
import { splitBody } from "../lib/questions";
import { bankScopeFilter, graderScope, liveScope, questionScopeStatements } from "./scope";
import {
  AUTO_GRADED, type EndReason, type ItemRow, type QuestionRow, type QuestionType, type SessionRow, type TestRow,
  type TopicRow,
} from "../lib/types";
import { fail, newId, nowIso, parseJson } from "../lib/util";

export const GRACE_MS = 30_000;
export const FOLLOWUP_MIN_REMAINING_MS = 2 * 60_000;

export interface SessionCtx {
  session: SessionRow;
  test: TestRow;
  plans: TopicPlan[];
  topics: Map<string, TopicRow>;
}

export async function loadCtx(db: D1Database, session: SessionRow): Promise<SessionCtx> {
  const test = await db.prepare("SELECT * FROM tests WHERE id = ?").bind(session.test_id).first<TestRow>();
  if (!test) throw new Error(`Test ${session.test_id} not found`);
  const { results: tt } = await db
    .prepare("SELECT topic_id, weight, subtopic_ids_json FROM test_topics WHERE test_id = ? ORDER BY position")
    .bind(test.id)
    .all<{ topic_id: string; weight: number; subtopic_ids_json: string }>();
  const ids = tt.map((t) => t.topic_id);
  const { results: rows } = ids.length
    ? await db
        .prepare(`SELECT * FROM topics WHERE id IN (${ids.map(() => "?").join(",")}) OR parent_id IN (${ids.map(() => "?").join(",")})`)
        .bind(...ids, ...ids)
        .all<TopicRow>()
    : { results: [] as TopicRow[] };
  const topics = new Map(rows.map((r) => [r.id, r]));
  const plans: TopicPlan[] = tt.map((t) => {
    const chosen = parseJson<string[]>(t.subtopic_ids_json, []);
    const all = rows.filter((r) => r.parent_id === t.topic_id).map((r) => r.id);
    return { topicId: t.topic_id, weight: t.weight, subtopicIds: chosen.length ? chosen.filter((id) => all.includes(id)) : all };
  });
  return { session, test, plans, topics };
}

export async function listItems(db: D1Database, sessionId: string): Promise<ItemRow[]> {
  const { results } = await db.prepare("SELECT * FROM session_items WHERE session_id = ? ORDER BY seq").bind(sessionId).all<ItemRow>();
  return results;
}

export const remainingMs = (s: SessionRow) => (s.deadline_at ? Date.parse(s.deadline_at) - Date.now() : 0);

const asAsked = (items: ItemRow[]): AskedItem[] =>
  items
    .filter((i) => i.status !== "skipped")
    .map((i) => ({
      topicId: i.topic_id,
      subtopicId: i.subtopic_id,
      type: i.type,
      difficulty: i.difficulty,
      isFollowup: i.parent_item_id !== null,
      score: i.status === "graded" ? i.score : null,
    }));

/** Unused active bank question for a target (FR-18). `strict` keeps difficulty within ±1 and the exact type. */
async function pickFromBank(env: Env, ctx: SessionCtx, target: Target, strict: boolean): Promise<QuestionRow | null> {
  const db = env.DB;
  const plan = ctx.plans.find((p) => p.topicId === target.topicId)!;
  const where = ["q.topic_id = ?", "q.status = 'active'", "q.id NOT IN (SELECT question_id FROM session_items WHERE session_id = ? AND question_id IS NOT NULL)"];
  const binds: unknown[] = [target.topicId, ctx.session.id];
  if (plan.subtopicIds.length) {
    where.push(`(q.subtopic_id IS NULL OR q.subtopic_id IN (${plan.subtopicIds.map(() => "?").join(",")}))`);
    binds.push(...plan.subtopicIds);
  }
  // FR-47: only questions whose terms fit the session's effective scope.
  const scoped = await bankScopeFilter(env, ctx.test, target.topicId);
  where.push(scoped.sql);
  binds.push(...scoped.binds);
  const allowed = parseJson<QuestionType[]>(ctx.test.question_types_json, []);
  if (strict) {
    where.push("q.type = ?", "ABS(q.difficulty - ?) <= 1");
    binds.push(target.type, target.difficulty);
  } else {
    where.push(`q.type IN (${allowed.map(() => "?").join(",")})`);
    binds.push(...allowed);
  }
  const sql = `SELECT q.* FROM questions q WHERE ${where.join(" AND ")}
    ORDER BY (CASE WHEN q.type = ? THEN 0 ELSE 1 END), (CASE WHEN q.subtopic_id IS ? THEN 0 ELSE 1 END),
             ABS(q.difficulty - ?), q.times_used, RANDOM() LIMIT 1`;
  return db.prepare(sql).bind(...binds, target.type, target.subtopicId, target.difficulty).first<QuestionRow>();
}

/** Generate one question on the spot and add it to the bank as `ai_live` (FR-18). */
async function generateLive(env: Env, ctx: SessionCtx, target: Target): Promise<QuestionRow | null> {
  const topic = ctx.topics.get(target.topicId)!;
  const sub = target.subtopicId ? ctx.topics.get(target.subtopicId) ?? null : null;
  const { results: recent } = await env.DB.prepare(
    "SELECT prompt FROM questions WHERE topic_id = ? AND type = ? ORDER BY created_at DESC LIMIT 25",
  ).bind(target.topicId, target.type).all<{ prompt: string }>();
  const gate = await liveScope(env, ctx.test, target.topicId);
  const [g] = await generateQuestionsWithSelfCheck(env, {
    topic: { name: topic.name, description: topic.description },
    subtopic: sub ? { name: sub.name, description: sub.description } : null,
    type: target.type,
    difficulty: target.difficulty,
    count: 1,
    avoid: recent.map((r) => r.prompt),
    scope: gate.block,
  });
  if (!g) return null;
  const q = g.body;
  // FR-46: a live item passes the code check and (for what code cannot decide) the Scope Judge before it is shown.
  const checked = await gate.check(q, g);
  if (checked.report.status !== "pass") {
    console.warn("live question rejected by the scope check", checked.report.violations);
    return null;
  }
  const { content, key } = splitBody(q);
  const id = newId("q");
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO questions (id, topic_id, subtopic_id, type, difficulty, focus, prompt, content_json, answer_key_json, status, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'ai_live')`,
    ).bind(id, target.topicId, target.subtopicId, q.type, q.difficulty, q.focus, q.prompt, JSON.stringify(content), JSON.stringify(key)),
    ...questionScopeStatements(env.DB, id, checked, (ctx.test as { scope_version?: number }).scope_version ?? 1),
  ]);
  return env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(id).first<QuestionRow>();
}

async function obtainQuestion(env: Env, ctx: SessionCtx, target: Target): Promise<QuestionRow | null> {
  const mode = ctx.test.source_mode;
  if (mode !== "ai_only") {
    const hit = await pickFromBank(env, ctx, target, true);
    if (hit) return hit;
  }
  if (mode !== "bank_only") {
    try {
      const q = await generateLive(env, ctx, target);
      if (q) return q;
    } catch (e) {
      console.error("live generation failed", e);
    }
  }
  // ai_only means no bank questions at all, even when generation fails (the topic is then exhausted).
  return mode === "ai_only" ? null : pickFromBank(env, ctx, target, false);
}

async function insertItem(db: D1Database, sessionId: string, fields: Omit<ItemRow, "id" | "session_id" | "seq" | "status" | "response_json" | "score" | "feedback" | "confidence" | "graded_by" | "presented_at" | "answered_at" | "graded_at">): Promise<{ item: ItemRow; created: boolean }> {
  const id = newId("it");
  try {
    await db.prepare(
      `INSERT INTO session_items (id, session_id, seq, question_id, parent_item_id, topic_id, subtopic_id, type, difficulty, focus,
         prompt, content_json, answer_key_json, status)
       VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM session_items WHERE session_id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'presented')`,
    ).bind(
      id, sessionId, sessionId, fields.question_id, fields.parent_item_id, fields.topic_id, fields.subtopic_id, fields.type,
      fields.difficulty, fields.focus, fields.prompt, fields.content_json, fields.answer_key_json,
    ).run();
  } catch (e) {
    // NFR-6: another request already opened an item — return that one.
    const open = await db.prepare("SELECT * FROM session_items WHERE session_id = ? AND status = 'presented'").bind(sessionId).first<ItemRow>();
    if (open) return { item: open, created: false };
    throw e;
  }
  return { item: (await db.prepare("SELECT * FROM session_items WHERE id = ?").bind(id).first<ItemRow>())!, created: true };
}

export type NextResult = { item: ItemRow } | { end: EndReason };

/** Pick and open the next item (FR-16..18), or report why the session must end. */
export async function openNextItem(env: Env, ctx: SessionCtx, items: ItemRow[]): Promise<NextResult> {
  const open = items.find((i) => i.status === "presented");
  if (open) return { item: open };
  const primary = items.filter((i) => i.parent_item_id === null && i.status !== "skipped").length;
  if (primary >= ctx.test.max_questions) return { end: "max_questions" };

  const allowed = parseJson<QuestionType[]>(ctx.test.question_types_json, []);
  const exhausted = new Set<string>();
  const asked = asAsked(items);
  for (let i = 0; i < ctx.plans.length; i++) {
    const target = selectNext({
      topics: ctx.plans,
      allowedTypes: allowed,
      startDifficulty: ctx.test.start_difficulty,
      asked,
      remainingMs: remainingMs(ctx.session),
      exhaustedTopics: exhausted,
    });
    if (!target) break;
    const q = await obtainQuestion(env, ctx, target);
    if (!q) {
      exhausted.add(target.topicId);
      continue;
    }
    const shown = present(q.type, JSON.parse(q.content_json), JSON.parse(q.answer_key_json));
    const { item, created } = await insertItem(env.DB, ctx.session.id, {
      question_id: q.id,
      parent_item_id: null,
      topic_id: q.topic_id,
      subtopic_id: q.subtopic_id,
      type: q.type,
      difficulty: q.difficulty,
      focus: q.focus,
      prompt: q.prompt,
      content_json: JSON.stringify(shown.content),
      answer_key_json: JSON.stringify(shown.key),
    });
    // insertItem returns another request's open item when it lost a race; only count questions actually shown.
    if (created) {
      await env.DB.prepare("UPDATE questions SET times_used = times_used + 1 WHERE id = ?").bind(q.id).run();
    }
    return { item };
  }
  return { end: "exhausted" };
}

export interface AnswerPayload {
  selected?: number | number[] | null;
  matches?: (number | null)[] | null;
  order?: number[] | null;
  text?: string | null;
  code?: string | null;
}

/** Normalise the payload for the item type; rejects payloads that don't fit the shown item. */
export function buildResponse(item: ItemRow, p: AnswerPayload): Record<string, unknown> {
  const content = JSON.parse(item.content_json) as { options?: string[]; left?: string[]; right?: string[]; items?: string[] };
  switch (item.type) {
    case "mcq_single": {
      if (p.selected != null && (typeof p.selected !== "number" || p.selected >= content.options!.length)) fail(422, "selected must be one option index");
      return { selected: p.selected ?? null };
    }
    case "mcq_multi": {
      const sel = p.selected == null ? [] : Array.isArray(p.selected) ? p.selected : [p.selected];
      if (sel.some((s) => s >= content.options!.length) || new Set(sel).size !== sel.length) fail(422, "selected must be distinct option indexes");
      return { selected: sel };
    }
    case "matching": {
      const m = p.matches ?? [];
      if (m.length > content.left!.length || m.some((v) => v !== null && v >= content.right!.length)) fail(422, "matches must map each left item to a right index");
      return { matches: m };
    }
    case "ordering": {
      const o = p.order ?? [];
      if (o.length && (o.length !== content.items!.length || new Set(o).size !== o.length || o.some((v) => v >= o.length))) fail(422, "order must be a permutation of the item indexes");
      return { order: o };
    }
    case "text":
      return { text: p.text ?? "" };
    case "coding":
      return { code: p.code ?? "" };
  }
}

export function responseText(item: ItemRow, response: Record<string, unknown>): string {
  if (item.type === "coding") return String(response.code ?? "");
  if (item.type === "text") return String(response.text ?? "");
  return JSON.stringify(response);
}

function followupDepth(item: ItemRow, items: ItemRow[]): number {
  let depth = 0;
  let cur: ItemRow | undefined = item;
  while (cur?.parent_item_id) {
    depth++;
    cur = items.find((i) => i.id === cur!.parent_item_id);
  }
  return depth;
}

/** AI-grade one open item (text, coding or follow-up). Returns null on agent failure. */
export async function gradeOpenItem(env: Env, ctx: { topics: Map<string, TopicRow>; test?: TestRow }, item: ItemRow, items: ItemRow[], allowFollowup: boolean) {
  const key = JSON.parse(item.answer_key_json) as { rubric?: string; reference_answer?: string };
  const content = JSON.parse(item.content_json) as { language?: string };
  const response = parseJson<Record<string, unknown>>(item.response_json, {});
  const parent = item.parent_item_id ? items.find((i) => i.id === item.parent_item_id) : null;
  return gradeAnswer(env, {
    topic: ctx.topics.get(item.topic_id)?.name ?? item.topic_id,
    subtopic: item.subtopic_id ? ctx.topics.get(item.subtopic_id)?.name ?? null : null,
    kind: item.parent_item_id ? "followup" : item.type === "coding" ? "coding" : "text",
    difficulty: item.difficulty,
    focus: item.focus,
    prompt: item.prompt,
    rubric: key.rubric ?? "",
    referenceAnswer: key.reference_answer ?? "",
    language: content.language ?? null,
    answer: responseText(item, response),
    context: parent ? { question: parent.prompt, answer: responseText(parent, parseJson(parent.response_json, {})) } : null,
    allowFollowup,
    scope: await graderScope(env, ctx.test, item.topic_id),
  });
}

export async function saveGrade(db: D1Database, itemId: string, g: { score: number; feedback: string; confidence: number }, by: "auto" | "ai" | "human") {
  await db.prepare(
    `UPDATE session_items SET status = 'graded', score = ?, feedback = ?, confidence = ?, graded_by = ?, graded_at = ? WHERE id = ?`,
  ).bind(g.score, g.feedback, g.confidence, by, nowIso(), itemId).run();
}

/** Answer the open item, grade it, maybe ask a follow-up, then open the next item (FR-16, FR-19, FR-22). */
export async function answerItem(env: Env, ctx: SessionCtx, itemId: string, payload: AnswerPayload): Promise<NextResult> {
  const items = await listItems(env.DB, ctx.session.id);
  const item = items.find((i) => i.id === itemId);
  if (!item) fail(404, "Item not found");
  if (item.status !== "presented") fail(409, "This question has already been answered");

  const response = buildResponse(item, payload);
  const at = nowIso();
  const upd = await env.DB.prepare(
    "UPDATE session_items SET status = 'answered', response_json = ?, answered_at = ? WHERE id = ? AND status = 'presented'",
  ).bind(JSON.stringify(response), at, item.id).run();
  if (!upd.meta.changes) fail(409, "This question has already been answered");
  Object.assign(item, { status: "answered", response_json: JSON.stringify(response), answered_at: at });

  let followup: { question: string; rubric: string } | null = null;
  if (AUTO_GRADED.has(item.type) && !item.parent_item_id) {
    const g = autoGrade(item.type, JSON.parse(item.answer_key_json), response);
    await saveGrade(env.DB, item.id, { ...g, confidence: 1 }, "auto");
    Object.assign(item, { status: "graded", score: g.score });
  } else {
    const primaryCount = items.filter((i) => i.parent_item_id === null).length;
    const allow =
      ctx.test.followups_enabled === 1 &&
      followupDepth(item, items) < ctx.test.max_followups &&
      remainingMs(ctx.session) >= FOLLOWUP_MIN_REMAINING_MS &&
      primaryCount < ctx.test.max_questions;
    try {
      const g = await gradeOpenItem(env, ctx, item, items, allow);
      await saveGrade(env.DB, item.id, g, "ai");
      Object.assign(item, { status: "graded", score: g.score });
      followup = g.followup;
    } catch (e) {
      // FR-22: don't block the person; the evaluation workflow grades it later.
      console.error("grading failed during session", e);
    }
  }

  if (remainingMs(ctx.session) <= 0) return { end: "time_up" };

  if (followup) {
    const { item: fu } = await insertItem(env.DB, ctx.session.id, {
      question_id: null,
      parent_item_id: item.id,
      topic_id: item.topic_id,
      subtopic_id: item.subtopic_id,
      type: "text",
      difficulty: item.difficulty,
      focus: "design",
      prompt: followup.question,
      content_json: JSON.stringify({ followup: true }),
      answer_key_json: JSON.stringify({ rubric: followup.rubric, reference_answer: "" }),
    });
    return { item: fu };
  }
  return openNextItem(env, ctx, await listItems(env.DB, ctx.session.id));
}

/** Close an in-progress session and start the evaluation workflow. Idempotent. */
export async function endSession(env: Env, session: SessionRow, reason: EndReason): Promise<boolean> {
  const at = nowIso();
  const [, res] = await env.DB.batch([
    env.DB.prepare("UPDATE session_items SET status = 'skipped' WHERE session_id = ? AND status = 'presented'").bind(session.id),
    env.DB.prepare("UPDATE sessions SET status = 'completed', ended_at = ?, end_reason = ? WHERE id = ? AND status = 'in_progress'")
      .bind(at, reason, session.id),
  ]);
  if (!res!.meta.changes) return false;
  Object.assign(session, { status: "completed", ended_at: at, end_reason: reason });
  try {
    await startEvaluation(env, session.id);
    session.status = "evaluating";
  } catch (e) {
    // The session is already marked failed (an admin can re-evaluate); the taker's request still succeeds.
    console.error("could not start evaluation", e);
    session.status = "failed";
  }
  return true;
}

export async function startEvaluation(env: Env, sessionId: string, regrade = false): Promise<string> {
  const id = `${sessionId}-${Date.now().toString(36)}`;
  await env.DB.prepare("UPDATE sessions SET status = 'evaluating', workflow_id = ?, error = NULL WHERE id = ?").bind(id, sessionId).run();
  try {
    await env.EVALUATION_WORKFLOW.create({ id, params: { sessionId, regrade } });
  } catch (e) {
    // Never leave the session stuck in 'evaluating': mark it failed so an admin can re-evaluate it.
    const msg = `Could not start evaluation: ${e instanceof Error ? e.message : String(e)}`.slice(0, 1000);
    await env.DB.prepare("UPDATE sessions SET status = 'failed', error = ? WHERE id = ? AND workflow_id = ?").bind(msg, sessionId, id).run();
    throw e;
  }
  return id;
}

/** Cron sweep (NFR-5): close sessions whose time ran out while nobody was connected. */
export async function closeExpiredSessions(env: Env): Promise<number> {
  const cutoff = new Date(Date.now() - GRACE_MS).toISOString();
  const { results } = await env.DB.prepare(
    "SELECT * FROM sessions WHERE status = 'in_progress' AND deadline_at < ? LIMIT 100",
  ).bind(cutoff).all<SessionRow>();
  let n = 0;
  for (const s of results) if (await endSession(env, s, "time_up")) n++;
  await env.DB.prepare("UPDATE sessions SET status = 'expired' WHERE status = 'invited' AND invite_expires_at < ?").bind(nowIso()).run();
  return n;
}
