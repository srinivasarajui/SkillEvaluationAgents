import type { Env } from "../env";
import { writeReport, type ReportOutput } from "../agents/reporter";
import { estimateAbility, levelFor, seToScore, thetaToScore } from "../engine/ability";
import { observationsFor } from "../engine/select";
import type { ItemRow, SessionRow, TestRow } from "../lib/types";
import { nowIso, parseJson } from "../lib/util";
import { reportScope } from "./scope";
import { isScored, listItems, loadCtx, type SessionCtx } from "./session";

export interface TopicResult {
  topic_id: string;
  name: string;
  weight: number;
  score: number | null;
  level: string | null;
  theta: number | null;
  std_error: number | null;
  items: number;
}

export interface Results {
  overall: number | null;
  topics: TopicResult[];
  /** True for a test ended early with "End test": no overall score, topic scores, level or report score exist. */
  unscored?: boolean;
}

/** Topic scores 0–10 from the ability estimate, overall = weighted mean (FR-26..28). */
export function computeResults(ctx: SessionCtx, items: ItemRow[]): Results {
  const asked = items
    .filter((i) => i.status === "graded")
    .map((i) => ({ topicId: i.topic_id, subtopicId: i.subtopic_id, type: i.type, difficulty: i.difficulty, isFollowup: i.parent_item_id !== null, score: i.score }));
  const topics: TopicResult[] = ctx.plans.map((p) => {
    const obs = observationsFor(asked, p.topicId);
    const name = ctx.topics.get(p.topicId)?.name ?? p.topicId;
    if (!obs.length) return { topic_id: p.topicId, name, weight: p.weight, score: null, level: null, theta: null, std_error: null, items: 0 };
    const est = estimateAbility(obs, ctx.test.start_difficulty);
    const score = thetaToScore(est.theta);
    return { topic_id: p.topicId, name, weight: p.weight, score, level: levelFor(score), theta: est.theta, std_error: seToScore(est.stdError), items: obs.length };
  });
  const scored = topics.filter((t) => t.score !== null);
  const wsum = scored.reduce((a, t) => a + t.weight, 0);
  const overall = wsum ? Math.round((scored.reduce((a, t) => a + t.weight * t.score!, 0) / wsum) * 10) / 10 : null;
  return { overall, topics };
}

export async function storeResults(db: D1Database, sessionId: string, r: Results) {
  await db.batch([
    db.prepare("DELETE FROM topic_results WHERE session_id = ?").bind(sessionId),
    ...r.topics.map((t) =>
      db.prepare("INSERT INTO topic_results (session_id, topic_id, score, level, theta, std_error, items) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(sessionId, t.topic_id, t.score, t.level, t.theta, t.std_error, t.items),
    ),
    db.prepare("UPDATE sessions SET overall_score = ? WHERE id = ?").bind(r.overall, sessionId),
  ]);
}

export async function recomputeAndStore(db: D1Database, sessionId: string): Promise<Results> {
  const session = await db.prepare("SELECT * FROM sessions WHERE id = ?").bind(sessionId).first<SessionRow>();
  if (!session) throw new Error(`Session ${sessionId} not found`);
  if (!isScored(session)) {
    // Ending early gives no score at all (DECISIONS); the answers stay for staff.
    const none: Results = { overall: null, topics: [], unscored: true };
    await storeResults(db, sessionId, none);
    await db.prepare("DELETE FROM reports WHERE session_id = ?").bind(sessionId).run();
    return none;
  }
  const ctx = await loadCtx(db, session);
  const r = computeResults(ctx, await listItems(db, sessionId));
  await storeResults(db, sessionId, r);
  return r;
}

/** "What the test covered" — computed, not AI-written (FR-32.1). */
export function buildCoverage(ctx: SessionCtx, items: ItemRow[]) {
  const answered = items.filter((i) => i.status !== "skipped");
  const types = parseJson<string[]>(ctx.test.question_types_json, []);
  return {
    test_title: ctx.test.title,
    purpose: ctx.test.purpose,
    duration_minutes: ctx.test.duration_minutes,
    question_types_allowed: types,
    questions_asked: answered.filter((i) => !i.parent_item_id).length,
    followups_asked: answered.filter((i) => i.parent_item_id).length,
    end_reason: ctx.session.end_reason,
    end_kind: ctx.session.end_kind,
    time_used_minutes:
      ctx.session.started_at && ctx.session.ended_at
        ? Math.round(((Date.parse(ctx.session.ended_at) - Date.parse(ctx.session.started_at)) / 60000) * 10) / 10
        : null,
    topics: ctx.plans.map((p) => {
      const its = answered.filter((i) => i.topic_id === p.topicId);
      const diffs = its.map((i) => i.difficulty);
      return {
        topic: ctx.topics.get(p.topicId)?.name ?? p.topicId,
        weight: p.weight,
        subtopics_in_scope: p.subtopicIds.map((id) => ctx.topics.get(id)?.name ?? id),
        subtopics_covered: [...new Set(its.map((i) => i.subtopic_id).filter(Boolean))].map((id) => ctx.topics.get(id!)?.name ?? id),
        questions: its.filter((i) => !i.parent_item_id).length,
        types_used: [...new Set(its.map((i) => (i.parent_item_id ? "followup" : i.type)))],
        difficulty_range: diffs.length ? [Math.min(...diffs), Math.max(...diffs)] : null,
      };
    }),
  };
}

export async function generateAndStoreReport(env: Env, sessionId: string): Promise<ReportOutput> {
  const session = await env.DB.prepare("SELECT * FROM sessions WHERE id = ?").bind(sessionId).first<SessionRow>();
  if (!session) throw new Error(`Session ${sessionId} not found`);
  const ctx = await loadCtx(env.DB, session);
  const items = await listItems(env.DB, sessionId);
  const results = computeResults(ctx, items);
  const coverage = buildCoverage(ctx, items);

  const report = await writeReport(env, {
    testTitle: ctx.test.title,
    purpose: ctx.test.purpose,
    overall: results.overall,
    topics: results.topics.map((t) => ({
      name: t.name,
      score: t.score,
      level: t.level,
      stdError: t.std_error,
      subtopics: ctx.plans.find((p) => p.topicId === t.topic_id)!.subtopicIds.map((id) => ctx.topics.get(id)?.name ?? id),
      items: items
        .filter((i) => i.topic_id === t.topic_id && i.status === "graded")
        .map((i) => ({
          subtopic: i.subtopic_id ? ctx.topics.get(i.subtopic_id)?.name ?? null : null,
          type: i.type,
          focus: i.focus,
          difficulty: i.difficulty,
          score: i.score ?? 0,
          feedback: i.feedback ?? "",
          followup: i.parent_item_id !== null,
        })),
    })),
    scope: await reportScope(env, ctx.test),
  });

  await env.DB.prepare(
    `INSERT INTO reports (session_id, coverage_json, summary, topics_json, recommendation, learning_plan_json, generated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET coverage_json = excluded.coverage_json, summary = excluded.summary,
       topics_json = excluded.topics_json, recommendation = excluded.recommendation,
       learning_plan_json = excluded.learning_plan_json, generated_at = excluded.generated_at`,
  ).bind(sessionId, JSON.stringify(coverage), report.summary, JSON.stringify(report.topics), report.recommendation,
    JSON.stringify(report.learning_plan), nowIso()).run();
  return report;
}

/** Report as stored, plus scores — shared by the admin and the taker views. */
export async function loadReport(db: D1Database, session: SessionRow, test: TestRow) {
  const [report, topics] = await Promise.all([
    db.prepare("SELECT * FROM reports WHERE session_id = ?").bind(session.id).first<{
      coverage_json: string; summary: string; topics_json: string; recommendation: string | null; learning_plan_json: string; generated_at: string;
    }>(),
    db.prepare(
      `SELECT r.topic_id, t.name, r.score, r.level, r.std_error, r.items, tt.weight FROM topic_results r
       JOIN topics t ON t.id = r.topic_id LEFT JOIN test_topics tt ON tt.test_id = ? AND tt.topic_id = r.topic_id
       WHERE r.session_id = ? ORDER BY tt.position`,
    ).bind(test.id, session.id).all(),
  ]);
  return {
    overall_score: session.overall_score,
    overall_level: session.overall_score === null ? null : levelFor(session.overall_score),
    topic_scores: topics.results,
    report: report
      ? {
          coverage: parseJson(report.coverage_json, {}),
          summary: report.summary,
          topics: parseJson(report.topics_json, []),
          recommendation: report.recommendation,
          learning_plan: parseJson<string[]>(report.learning_plan_json, []),
          generated_at: report.generated_at,
        }
      : null,
  };
}

/** The test taker's own view of their results, as the test's report_visibility allows (FR-33). */
export async function takerReport(db: D1Database, session: SessionRow, test: TestRow) {
  const r = await loadReport(db, session, test);
  const full = test.report_visibility === "candidate_full";
  return {
    overall_score: r.overall_score,
    overall_level: r.overall_level,
    topic_scores: r.topic_scores,
    report: r.report && {
      coverage: r.report.coverage,
      summary: r.report.summary,
      ...(full ? { topics: r.report.topics, learning_plan: r.report.learning_plan } : {}),
    },
  };
}
