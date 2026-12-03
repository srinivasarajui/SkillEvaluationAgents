import type { Env } from "../env";
import { evaluateAnswer } from "../agents/evaluator";
import { writeReport } from "../agents/reporter";
import { computeScores, type ScoreSummary } from "../lib/scoring";
import type { AnswerRow, AssessmentRow, AttemptRow, QuestionRow } from "../lib/types";
import { nowIso } from "../lib/util";

type QuestionWithSkill = QuestionRow & { skill_name: string };

async function loadAttempt(db: D1Database, attemptId: string) {
  const attempt = await db.prepare("SELECT * FROM attempts WHERE id = ?").bind(attemptId).first<AttemptRow>();
  if (!attempt) throw new Error(`Attempt ${attemptId} not found`);
  const assessment = await db
    .prepare("SELECT * FROM assessments WHERE id = ?")
    .bind(attempt.assessment_id)
    .first<AssessmentRow>();
  if (!assessment) throw new Error(`Assessment ${attempt.assessment_id} not found`);
  return { attempt, assessment };
}

async function loadQuestions(db: D1Database, assessmentId: string): Promise<QuestionWithSkill[]> {
  const { results } = await db
    .prepare(
      `SELECT q.*, s.name AS skill_name FROM questions q JOIN skills s ON s.id = q.skill_id
       WHERE q.assessment_id = ? ORDER BY q.position, q.created_at`,
    )
    .bind(assessmentId)
    .all<QuestionWithSkill>();
  return results;
}

async function loadAnswers(db: D1Database, attemptId: string): Promise<Map<string, AnswerRow>> {
  const { results } = await db.prepare("SELECT * FROM answers WHERE attempt_id = ?").bind(attemptId).all<AnswerRow>();
  return new Map(results.map((a) => [a.question_id, a]));
}

export async function setStatus(db: D1Database, attemptId: string, status: AttemptRow["status"], error: string | null = null) {
  await db.prepare("UPDATE attempts SET status = ?, error = ? WHERE id = ?").bind(status, error, attemptId).run();
}

/** Optionally clears previous AI grades so they are produced again (admin re-evaluation). */
export async function resetAiGrades(db: D1Database, attemptId: string) {
  await db
    .prepare(
      `UPDATE answers SET score = NULL, feedback = NULL, confidence = NULL, evaluated_by = NULL, evaluated_at = NULL
       WHERE attempt_id = ? AND evaluated_by = 'ai'`,
    )
    .bind(attemptId)
    .run();
}

/** Step 1: deterministic grading of multiple-choice answers. */
export async function gradeObjective(db: D1Database, attemptId: string): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE answers SET
         score = CASE WHEN answers.selected_option IS NOT NULL AND answers.selected_option =
                   (SELECT correct_option FROM questions q WHERE q.id = answers.question_id) THEN 1 ELSE 0 END,
         feedback = CASE WHEN answers.selected_option IS NULL THEN 'No option selected.'
                    WHEN answers.selected_option = (SELECT correct_option FROM questions q WHERE q.id = answers.question_id)
                    THEN 'Correct.' ELSE 'Incorrect option.' END,
         confidence = 1, evaluated_by = 'auto', evaluated_at = ?
       WHERE attempt_id = ? AND (evaluated_by IS NULL OR evaluated_by = 'auto')
         AND question_id IN (SELECT id FROM questions WHERE type = 'mcq')`,
    )
    .bind(nowIso(), attemptId)
    .run();
  return res.meta.changes ?? 0;
}

/** Answers to open questions that still need an AI grade (human overrides are never touched). */
export async function listUngradedOpenAnswers(db: D1Database, attemptId: string): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT a.id FROM answers a JOIN questions q ON q.id = a.question_id
       WHERE a.attempt_id = ? AND q.type != 'mcq' AND a.evaluated_by IS NULL ORDER BY q.position`,
    )
    .bind(attemptId)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

/** Step 2: one Answer Evaluator agent call for one open answer. */
export async function gradeOpenAnswer(env: Env, answerId: string): Promise<{ score: number }> {
  const row = await env.DB.prepare(
    `SELECT a.response, a.evaluated_by, q.type, q.difficulty, q.prompt, q.rubric, q.reference_answer, q.language,
            s.name AS skill_name
     FROM answers a JOIN questions q ON q.id = a.question_id JOIN skills s ON s.id = q.skill_id
     WHERE a.id = ?`,
  )
    .bind(answerId)
    .first<{
      response: string; evaluated_by: string | null; type: "short_answer" | "coding"; difficulty: number;
      prompt: string; rubric: string; reference_answer: string; language: string | null; skill_name: string;
    }>();
  if (!row) throw new Error(`Answer ${answerId} not found`);
  if (row.evaluated_by === "human") return { score: -1 };

  const result = await evaluateAnswer(env, {
    skillName: row.skill_name,
    type: row.type,
    difficulty: row.difficulty,
    prompt: row.prompt,
    rubric: row.rubric,
    referenceAnswer: row.reference_answer,
    language: row.language,
    response: row.response,
  });
  await env.DB.prepare(
    `UPDATE answers SET score = ?, feedback = ?, confidence = ?, evaluated_by = 'ai', evaluated_at = ?
     WHERE id = ? AND (evaluated_by IS NULL OR evaluated_by = 'ai')`,
  )
    .bind(result.score, result.feedback, result.confidence, nowIso(), answerId)
    .run();
  return { score: result.score };
}

/** Step 3: per-skill and overall scores (also used after a human override). */
export async function computeAndStoreScores(db: D1Database, attemptId: string): Promise<ScoreSummary> {
  const { attempt, assessment } = await loadAttempt(db, attemptId);
  const questions = await loadQuestions(db, assessment.id);
  const answers = await loadAnswers(db, attemptId);
  const { results: weights } = await db
    .prepare("SELECT skill_id, weight FROM assessment_skills WHERE assessment_id = ?")
    .bind(assessment.id)
    .all<{ skill_id: string; weight: number }>();

  const summary = computeScores(
    questions.map((q) => ({ skill_id: q.skill_id, points: q.points, score: answers.get(q.id)?.score ?? 0 })),
    weights,
  );

  await db.batch([
    db.prepare("DELETE FROM skill_results WHERE attempt_id = ?").bind(attempt.id),
    ...summary.skills.map((s) =>
      db
        .prepare("INSERT INTO skill_results (attempt_id, skill_id, score, level) VALUES (?, ?, ?, ?)")
        .bind(attempt.id, s.skill_id, s.score, s.level),
    ),
    db
      .prepare("UPDATE attempts SET overall_score = ?, passed = ? WHERE id = ?")
      .bind(summary.overall, summary.overall >= assessment.pass_score ? 1 : 0, attempt.id),
  ]);
  return summary;
}

/** Step 4: Report Writer agent. */
export async function generateAndStoreReport(env: Env, attemptId: string, summary: ScoreSummary) {
  const { assessment } = await loadAttempt(env.DB, attemptId);
  const questions = await loadQuestions(env.DB, assessment.id);
  const answers = await loadAnswers(env.DB, attemptId);
  const names = new Map(questions.map((q) => [q.skill_id, q.skill_name]));

  const report = await writeReport(env, {
    assessmentTitle: assessment.title,
    role: assessment.role,
    passScore: assessment.pass_score,
    overall: summary.overall,
    skills: summary.skills.map((s) => ({ name: names.get(s.skill_id) ?? s.skill_id, score: s.score, level: s.level })),
    items: questions.map((q) => {
      const a = answers.get(q.id);
      return {
        skill: q.skill_name,
        type: q.type,
        difficulty: q.difficulty,
        score: a?.score ?? 0,
        feedback: a?.feedback ?? "No answer was given.",
      };
    }),
  });

  await env.DB.prepare(
    `INSERT INTO reports (attempt_id, summary, strengths_json, gaps_json, recommendation, generated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(attempt_id) DO UPDATE SET summary = excluded.summary, strengths_json = excluded.strengths_json,
       gaps_json = excluded.gaps_json, recommendation = excluded.recommendation, generated_at = excluded.generated_at`,
  )
    .bind(attemptId, report.summary, JSON.stringify(report.strengths), JSON.stringify(report.gaps), report.recommendation, nowIso())
    .run();
  return report;
}

export async function finalize(db: D1Database, attemptId: string) {
  await db
    .prepare("UPDATE attempts SET status = 'evaluated', evaluated_at = ?, error = NULL WHERE id = ?")
    .bind(nowIso(), attemptId)
    .run();
}

/** Start the durable evaluation pipeline for an attempt. */
export async function startEvaluation(env: Env, attemptId: string, regrade = false): Promise<string> {
  const id = `${attemptId}-${Date.now().toString(36)}`;
  await env.DB.prepare("UPDATE attempts SET status = 'evaluating', workflow_id = ?, error = NULL WHERE id = ?")
    .bind(id, attemptId)
    .run();
  await env.EVALUATION_WORKFLOW.create({ id, params: { attemptId, regrade } });
  return id;
}
