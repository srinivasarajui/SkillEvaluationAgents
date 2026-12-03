import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import { startEvaluation } from "../services/evaluation";
import type { AnswerRow, AssessmentRow, AttemptRow, QuestionRow } from "../lib/types";
import { addMs, fail, newId, nowIso, parseJson, sha256Hex } from "../lib/util";
import { body, candidateAnswer, candidateEvents } from "../lib/validation";

export const candidate = new Hono<AppEnv>();

export const GRACE_MS = 30_000;
const MAX_EVENTS = 500;

interface Ctx {
  attempt: AttemptRow;
  assessment: AssessmentRow;
}

/** Look up the attempt for a token and apply time-based transitions (expiry, auto-submit). */
async function resolve(env: Env, token: string): Promise<Ctx> {
  if (!token || token.length < 20 || token.length > 100) fail(404, "Invitation not found");
  const attempt = await env.DB.prepare("SELECT * FROM attempts WHERE token_hash = ?")
    .bind(await sha256Hex(token))
    .first<AttemptRow>();
  if (!attempt) fail(404, "Invitation not found");
  const assessment = await env.DB.prepare("SELECT * FROM assessments WHERE id = ?")
    .bind(attempt.assessment_id)
    .first<AssessmentRow>();
  if (!assessment) fail(404, "Invitation not found");

  const now = Date.now();
  if (attempt.status === "invited" && Date.parse(attempt.invite_expires_at) < now) {
    await env.DB.prepare("UPDATE attempts SET status = 'expired' WHERE id = ? AND status = 'invited'").bind(attempt.id).run();
    attempt.status = "expired";
  }
  if (attempt.status === "in_progress" && attempt.deadline_at && Date.parse(attempt.deadline_at) + GRACE_MS < now) {
    await submitAttempt(env, attempt); // FR-16: auto-submit once time is up
  }
  return { attempt, assessment };
}

/** Moves an in-progress attempt to submitted and starts the evaluation workflow. Idempotent. */
export async function submitAttempt(env: Env, attempt: AttemptRow): Promise<boolean> {
  const at = nowIso();
  const [, update] = await env.DB.batch([
    // Every question gets an answer row so unanswered items are graded (0) and can be overridden.
    env.DB.prepare(
      `INSERT INTO answers (id, attempt_id, question_id, response)
       SELECT 'an_' || lower(hex(randomblob(10))), ?, q.id, '' FROM questions q
       WHERE q.assessment_id = ? AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.attempt_id = ? AND a.question_id = q.id)`,
    ).bind(attempt.id, attempt.assessment_id, attempt.id),
    env.DB.prepare("UPDATE attempts SET status = 'submitted', submitted_at = ? WHERE id = ? AND status = 'in_progress'")
      .bind(at, attempt.id),
  ]);
  if (!update.meta.changes) return false;
  attempt.status = "submitted";
  attempt.submitted_at = at;
  await startEvaluation(env, attempt.id);
  attempt.status = "evaluating";
  return true;
}

function requireInProgress(attempt: AttemptRow) {
  if (attempt.status === "in_progress") return;
  if (attempt.status === "invited") fail(409, "The assessment has not been started yet");
  if (attempt.status === "revoked" || attempt.status === "expired") fail(410, `This invitation has ${attempt.status === "revoked" ? "been revoked" : "expired"}`);
  fail(409, "This assessment has already been submitted");
}

/** Questions as the candidate sees them: never includes answers, rubrics or reference solutions (FR-14). */
async function candidateQuestions(db: D1Database, attempt: AttemptRow) {
  const [{ results: qs }, { results: ans }] = await Promise.all([
    db.prepare(
      `SELECT q.id, q.type, q.prompt, q.options_json, q.language, q.points, s.name AS skill_name
       FROM questions q JOIN skills s ON s.id = q.skill_id WHERE q.assessment_id = ? ORDER BY q.position, q.created_at`,
    ).bind(attempt.assessment_id).all<Pick<QuestionRow, "id" | "type" | "prompt" | "options_json" | "language" | "points"> & { skill_name: string }>(),
    db.prepare("SELECT question_id, response, selected_option, updated_at FROM answers WHERE attempt_id = ?")
      .bind(attempt.id).all<Pick<AnswerRow, "question_id" | "response" | "selected_option" | "updated_at">>(),
  ]);
  const byQ = new Map(ans.map((a) => [a.question_id, a]));
  return qs.map((q) => ({
    id: q.id,
    type: q.type,
    skill: q.skill_name,
    prompt: q.prompt,
    options: parseJson<string[] | null>(q.options_json, null),
    language: q.language,
    points: q.points,
    answer: byQ.has(q.id)
      ? { response: byQ.get(q.id)!.response, selected_option: byQ.get(q.id)!.selected_option, saved_at: byQ.get(q.id)!.updated_at }
      : null,
  }));
}

function publicState({ attempt, assessment }: Ctx, questionCount?: number) {
  return {
    status: attempt.status === "evaluating" || attempt.status === "evaluated" || attempt.status === "failed" ? "submitted" : attempt.status,
    assessment: {
      title: assessment.title,
      description: assessment.description,
      role: assessment.role,
      duration_minutes: assessment.duration_minutes,
      question_count: questionCount,
    },
    started_at: attempt.started_at,
    deadline_at: attempt.deadline_at,
    submitted_at: attempt.submitted_at,
    server_time: nowIso(),
  };
}

candidate.get("/:token", async (c) => {
  const ctx = await resolve(c.env, c.req.param("token"));
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM questions WHERE assessment_id = ?")
    .bind(ctx.assessment.id).first<{ n: number }>();
  const cand = await c.env.DB.prepare("SELECT name FROM candidates WHERE id = ?").bind(ctx.attempt.candidate_id).first<{ name: string }>();
  return c.json({ ...publicState(ctx, n?.n ?? 0), candidate_name: cand?.name ?? "" });
});

candidate.post("/:token/start", async (c) => {
  const ctx = await resolve(c.env, c.req.param("token"));
  const { attempt, assessment } = ctx;
  if (attempt.status === "invited") {
    if (assessment.status !== "published") fail(409, "This assessment is no longer available");
    const started = nowIso();
    const deadline = addMs(started, assessment.duration_minutes * 60_000);
    const res = await c.env.DB.prepare(
      "UPDATE attempts SET status = 'in_progress', started_at = ?, deadline_at = ? WHERE id = ? AND status = 'invited'",
    ).bind(started, deadline, attempt.id).run();
    if (res.meta.changes) Object.assign(attempt, { status: "in_progress", started_at: started, deadline_at: deadline });
    else Object.assign(attempt, await c.env.DB.prepare("SELECT * FROM attempts WHERE id = ?").bind(attempt.id).first<AttemptRow>());
  }
  requireInProgress(attempt);
  const questions = await candidateQuestions(c.env.DB, attempt);
  return c.json({ ...publicState(ctx, questions.length), questions });
});

candidate.get("/:token/questions", async (c) => {
  const ctx = await resolve(c.env, c.req.param("token"));
  requireInProgress(ctx.attempt);
  const questions = await candidateQuestions(c.env.DB, ctx.attempt);
  return c.json({ ...publicState(ctx, questions.length), questions });
});

candidate.put("/:token/answers/:questionId", async (c) => {
  const { attempt } = await resolve(c.env, c.req.param("token"));
  requireInProgress(attempt);
  const input = await body(c, candidateAnswer);
  const q = await c.env.DB.prepare("SELECT id, type, options_json FROM questions WHERE id = ? AND assessment_id = ?")
    .bind(c.req.param("questionId"), attempt.assessment_id)
    .first<Pick<QuestionRow, "id" | "type" | "options_json">>();
  if (!q) fail(404, "Question not found");

  let selected: number | null = null;
  if (q.type === "mcq") {
    const opts = parseJson<string[]>(q.options_json, []);
    if (input.selected_option != null && input.selected_option >= opts.length) fail(422, "selected_option is out of range");
    selected = input.selected_option ?? null;
  }
  const at = nowIso();
  await c.env.DB.prepare(
    `INSERT INTO answers (id, attempt_id, question_id, response, selected_option, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(attempt_id, question_id) DO UPDATE SET response = excluded.response,
       selected_option = excluded.selected_option, updated_at = excluded.updated_at`,
  ).bind(newId("an"), attempt.id, q.id, q.type === "mcq" ? "" : input.response, selected, at).run();
  return c.json({ question_id: q.id, saved_at: at });
});

candidate.post("/:token/events", async (c) => {
  const { attempt } = await resolve(c.env, c.req.param("token"));
  requireInProgress(attempt);
  const input = await body(c, candidateEvents);
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM attempt_events WHERE attempt_id = ?")
    .bind(attempt.id).first<{ n: number }>();
  const room = Math.max(0, MAX_EVENTS - (count?.n ?? 0));
  const events = input.events.slice(0, room);
  if (events.length) {
    await c.env.DB.batch(
      events.map((e) =>
        c.env.DB.prepare("INSERT INTO attempt_events (attempt_id, type, detail) VALUES (?, ?, ?)").bind(attempt.id, e.type, e.detail),
      ),
    );
  }
  return c.json({ recorded: events.length });
});

candidate.post("/:token/submit", async (c) => {
  const ctx = await resolve(c.env, c.req.param("token"));
  if (ctx.attempt.status === "in_progress") await submitAttempt(c.env, ctx.attempt);
  else requireInProgress(ctx.attempt);
  return c.json(publicState(ctx));
});
