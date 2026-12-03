import { Hono } from "hono";
import type { AppEnv } from "../env";
import { generateQuestions } from "../agents/questionGenerator";
import { AgentError } from "../agents/llm";
import { computeAndStoreScores, startEvaluation } from "../services/evaluation";
import type {
  AnswerRow, AssessmentRow, AssessmentSkillRow, AttemptRow, QuestionRow, SkillRow,
} from "../lib/types";
import { addMs, fail, newId, newToken, nowIso, parseJson, safeEqual, sha256Hex } from "../lib/util";
import {
  answerOverride, assessmentCreate, assessmentUpdate, body, generateRequest, inviteRequest,
  questionCreate, questionUpdate, skillCreate, skillUpdate,
} from "../lib/validation";

export const admin = new Hono<AppEnv>();

// ---- Auth: bearer API key (NFR-2) -------------------------------------------------------
admin.use("*", async (c, next) => {
  const expected = c.env.ADMIN_API_KEY;
  if (!expected) fail(403, "Admin API is disabled: ADMIN_API_KEY is not configured");
  const header = c.req.header("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token || !safeEqual(token, expected)) fail(401, "Invalid or missing admin API key");
  await next();
});

// ---- Helpers ------------------------------------------------------------------------------
const DAY = 86_400_000;

async function getAssessment(db: D1Database, id: string): Promise<AssessmentRow> {
  const a = await db.prepare("SELECT * FROM assessments WHERE id = ?").bind(id).first<AssessmentRow>();
  if (!a) fail(404, "Assessment not found");
  return a;
}

function requireDraft(a: AssessmentRow) {
  if (a.status !== "draft") fail(409, `Assessment is ${a.status}; only draft assessments can be changed`);
}

async function assertSkillsExist(db: D1Database, ids: string[]) {
  const unique = [...new Set(ids)];
  if (unique.length !== ids.length) fail(422, "skills: duplicate skill_id");
  const { results } = await db
    .prepare(`SELECT id FROM skills WHERE id IN (${unique.map(() => "?").join(",")})`)
    .bind(...unique)
    .all<{ id: string }>();
  const found = new Set(results.map((r) => r.id));
  const missing = unique.filter((id) => !found.has(id));
  if (missing.length) fail(422, `Unknown skill(s): ${missing.join(", ")}`);
}

export function presentQuestion(q: QuestionRow) {
  return { ...q, options: parseJson<string[] | null>(q.options_json, null), options_json: undefined };
}

async function nextPosition(db: D1Database, assessmentId: string): Promise<number> {
  const r = await db
    .prepare("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM questions WHERE assessment_id = ?")
    .bind(assessmentId)
    .first<{ p: number }>();
  return r?.p ?? 0;
}

function insertQuestion(db: D1Database, assessmentId: string, position: number, source: "manual" | "ai", q: {
  skill_id: string; type: string; difficulty: number; prompt: string; options?: string[] | null;
  correct_option?: number | null; rubric?: string; reference_answer?: string; language?: string | null; points?: number;
}) {
  const id = newId("q");
  const isMcq = q.type === "mcq";
  return {
    id,
    stmt: db
      .prepare(
        `INSERT INTO questions (id, assessment_id, skill_id, type, difficulty, prompt, options_json, correct_option,
           rubric, reference_answer, language, points, position, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id, assessmentId, q.skill_id, q.type, q.difficulty, q.prompt,
        isMcq ? JSON.stringify(q.options) : null, isMcq ? (q.correct_option ?? null) : null,
        q.rubric ?? "", q.reference_answer ?? "", q.type === "coding" ? (q.language ?? null) : null,
        q.points ?? 1, position, source,
      ),
  };
}

// ---- Skills (FR-1, FR-2) ------------------------------------------------------------------
admin.get("/skills", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM skills ORDER BY category, name").all<SkillRow>();
  return c.json({ skills: results });
});

admin.post("/skills", async (c) => {
  const input = await body(c, skillCreate);
  const exists = await c.env.DB.prepare("SELECT id FROM skills WHERE name = ?").bind(input.name).first();
  if (exists) fail(409, `Skill "${input.name}" already exists`);
  const id = newId("sk");
  await c.env.DB.prepare("INSERT INTO skills (id, name, category, description) VALUES (?, ?, ?, ?)")
    .bind(id, input.name, input.category, input.description)
    .run();
  const skill = await c.env.DB.prepare("SELECT * FROM skills WHERE id = ?").bind(id).first<SkillRow>();
  return c.json({ skill }, 201);
});

admin.patch("/skills/:id", async (c) => {
  const input = await body(c, skillUpdate);
  const current = await c.env.DB.prepare("SELECT * FROM skills WHERE id = ?").bind(c.req.param("id")).first<SkillRow>();
  if (!current) fail(404, "Skill not found");
  const next = { ...current, ...input };
  if (input.name && input.name.toLowerCase() !== current.name.toLowerCase()) {
    const clash = await c.env.DB.prepare("SELECT id FROM skills WHERE name = ?").bind(input.name).first();
    if (clash) fail(409, `Skill "${input.name}" already exists`);
  }
  await c.env.DB.prepare("UPDATE skills SET name = ?, category = ?, description = ? WHERE id = ?")
    .bind(next.name, next.category, next.description, current.id)
    .run();
  return c.json({ skill: next });
});

admin.delete("/skills/:id", async (c) => {
  const id = c.req.param("id");
  const used = await c.env.DB.prepare(
    "SELECT 1 FROM assessment_skills WHERE skill_id = ? UNION SELECT 1 FROM questions WHERE skill_id = ? LIMIT 1",
  ).bind(id, id).first();
  if (used) fail(409, "Skill is used by an assessment and cannot be deleted");
  const res = await c.env.DB.prepare("DELETE FROM skills WHERE id = ?").bind(id).run();
  if (!res.meta.changes) fail(404, "Skill not found");
  return c.body(null, 204);
});

// ---- Assessments (FR-3, FR-4, FR-8) -------------------------------------------------------
admin.get("/assessments", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT a.*,
       (SELECT COUNT(*) FROM questions q WHERE q.assessment_id = a.id) AS question_count,
       (SELECT COUNT(*) FROM attempts t WHERE t.assessment_id = a.id) AS attempt_count
     FROM assessments a ORDER BY a.created_at DESC`,
  ).all();
  return c.json({ assessments: results });
});

admin.post("/assessments", async (c) => {
  const input = await body(c, assessmentCreate);
  await assertSkillsExist(c.env.DB, input.skills.map((s) => s.skill_id));
  const id = newId("as");
  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO assessments (id, title, description, role, duration_minutes, pass_score) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(id, input.title, input.description, input.role, input.duration_minutes, input.pass_score),
    ...input.skills.map((s) =>
      c.env.DB.prepare(
        "INSERT INTO assessment_skills (assessment_id, skill_id, weight, target_difficulty) VALUES (?, ?, ?, ?)",
      ).bind(id, s.skill_id, s.weight, s.target_difficulty),
    ),
  ]);
  return c.json({ assessment: await assessmentDetail(c.env.DB, id) }, 201);
});

async function assessmentDetail(db: D1Database, id: string) {
  const a = await getAssessment(db, id);
  const [{ results: skills }, { results: questions }] = await Promise.all([
    db.prepare(
      `SELECT s.id AS skill_id, s.name, s.category, x.weight, x.target_difficulty
       FROM assessment_skills x JOIN skills s ON s.id = x.skill_id WHERE x.assessment_id = ? ORDER BY s.name`,
    ).bind(id).all(),
    db.prepare("SELECT * FROM questions WHERE assessment_id = ? ORDER BY position, created_at").bind(id).all<QuestionRow>(),
  ]);
  return { ...a, skills, questions: questions.map(presentQuestion) };
}

admin.get("/assessments/:id", async (c) => c.json({ assessment: await assessmentDetail(c.env.DB, c.req.param("id")) }));

admin.patch("/assessments/:id", async (c) => {
  const a = await getAssessment(c.env.DB, c.req.param("id"));
  requireDraft(a);
  const input = await body(c, assessmentUpdate);
  const n = { ...a, ...input };
  const stmts = [
    c.env.DB.prepare(
      `UPDATE assessments SET title = ?, description = ?, role = ?, duration_minutes = ?, pass_score = ?, updated_at = ?
       WHERE id = ?`,
    ).bind(n.title, n.description, n.role, n.duration_minutes, n.pass_score, nowIso(), a.id),
  ];
  if (input.skills) {
    await assertSkillsExist(c.env.DB, input.skills.map((s) => s.skill_id));
    const keep = new Set(input.skills.map((s) => s.skill_id));
    const orphan = await c.env.DB.prepare(
      `SELECT COUNT(*) AS n FROM questions WHERE assessment_id = ? AND skill_id NOT IN (${[...keep].map(() => "?").join(",")})`,
    ).bind(a.id, ...keep).first<{ n: number }>();
    if (orphan && orphan.n > 0) fail(409, "Remove questions for a skill before removing the skill from the assessment");
    stmts.push(
      c.env.DB.prepare("DELETE FROM assessment_skills WHERE assessment_id = ?").bind(a.id),
      ...input.skills.map((s) =>
        c.env.DB.prepare(
          "INSERT INTO assessment_skills (assessment_id, skill_id, weight, target_difficulty) VALUES (?, ?, ?, ?)",
        ).bind(a.id, s.skill_id, s.weight, s.target_difficulty),
      ),
    );
  }
  await c.env.DB.batch(stmts);
  return c.json({ assessment: await assessmentDetail(c.env.DB, a.id) });
});

admin.post("/assessments/:id/publish", async (c) => {
  const a = await getAssessment(c.env.DB, c.req.param("id"));
  requireDraft(a);
  const { results } = await c.env.DB.prepare(
    `SELECT s.name, (SELECT COUNT(*) FROM questions q WHERE q.assessment_id = x.assessment_id AND q.skill_id = x.skill_id) AS n
     FROM assessment_skills x JOIN skills s ON s.id = x.skill_id WHERE x.assessment_id = ?`,
  ).bind(a.id).all<{ name: string; n: number }>();
  const empty = results.filter((r) => r.n === 0).map((r) => r.name);
  if (results.length === 0 || empty.length) {
    fail(409, `Cannot publish: every target skill needs at least one question (missing: ${empty.join(", ") || "all"})`);
  }
  await c.env.DB.prepare("UPDATE assessments SET status = 'published', updated_at = ? WHERE id = ?").bind(nowIso(), a.id).run();
  return c.json({ assessment: await assessmentDetail(c.env.DB, a.id) });
});

admin.post("/assessments/:id/archive", async (c) => {
  const a = await getAssessment(c.env.DB, c.req.param("id"));
  await c.env.DB.prepare("UPDATE assessments SET status = 'archived', updated_at = ? WHERE id = ?").bind(nowIso(), a.id).run();
  return c.json({ assessment: { ...a, status: "archived" } });
});

admin.delete("/assessments/:id", async (c) => {
  const a = await getAssessment(c.env.DB, c.req.param("id"));
  requireDraft(a);
  await c.env.DB.prepare("DELETE FROM assessments WHERE id = ?").bind(a.id).run();
  return c.body(null, 204);
});

// ---- Questions (FR-5, FR-6, FR-7) ---------------------------------------------------------
admin.post("/assessments/:id/questions", async (c) => {
  const a = await getAssessment(c.env.DB, c.req.param("id"));
  requireDraft(a);
  const q = await body(c, questionCreate);
  const linked = await c.env.DB.prepare("SELECT 1 FROM assessment_skills WHERE assessment_id = ? AND skill_id = ?")
    .bind(a.id, q.skill_id).first();
  if (!linked) fail(422, "skill_id is not a target skill of this assessment");
  const { id, stmt } = insertQuestion(c.env.DB, a.id, await nextPosition(c.env.DB, a.id), "manual", q);
  await stmt.run();
  const row = await c.env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(id).first<QuestionRow>();
  return c.json({ question: presentQuestion(row!) }, 201);
});

admin.post("/assessments/:id/generate-questions", async (c) => {
  const a = await getAssessment(c.env.DB, c.req.param("id"));
  requireDraft(a);
  const req = await body(c, generateRequest);
  const link = await c.env.DB.prepare(
    `SELECT x.target_difficulty, s.name, s.category, s.description FROM assessment_skills x
     JOIN skills s ON s.id = x.skill_id WHERE x.assessment_id = ? AND x.skill_id = ?`,
  ).bind(a.id, req.skill_id).first<AssessmentSkillRow & { name: string; category: string; description: string }>();
  if (!link) fail(422, "skill_id is not a target skill of this assessment");

  const { results: existing } = await c.env.DB.prepare("SELECT prompt FROM questions WHERE assessment_id = ? AND skill_id = ?")
    .bind(a.id, req.skill_id).all<{ prompt: string }>();
  const difficulty = req.difficulty ?? link.target_difficulty;

  let generated;
  try {
    generated = await generateQuestions(c.env, {
      skill: { name: link.name, category: link.category, description: link.description },
      type: req.type,
      difficulty,
      count: req.count,
      role: a.role,
      language: req.language,
      avoid: existing.map((e) => e.prompt),
    });
  } catch (e) {
    if (e instanceof AgentError) fail(502, e.message);
    throw e;
  }

  let pos = await nextPosition(c.env.DB, a.id);
  const inserts = generated.map((g) =>
    insertQuestion(c.env.DB, a.id, pos++, "ai", { ...g, skill_id: req.skill_id, type: req.type, difficulty, points: req.points ?? (req.type === "mcq" ? 1 : 2) }),
  );
  await c.env.DB.batch(inserts.map((i) => i.stmt));
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM questions WHERE id IN (${inserts.map(() => "?").join(",")}) ORDER BY position`,
  ).bind(...inserts.map((i) => i.id)).all<QuestionRow>();
  return c.json({ questions: results.map(presentQuestion) }, 201);
});

async function getDraftQuestion(db: D1Database, id: string) {
  const q = await db.prepare("SELECT * FROM questions WHERE id = ?").bind(id).first<QuestionRow>();
  if (!q) fail(404, "Question not found");
  requireDraft(await getAssessment(db, q.assessment_id));
  return q;
}

admin.patch("/questions/:id", async (c) => {
  const q = await getDraftQuestion(c.env.DB, c.req.param("id"));
  const input = await body(c, questionUpdate);
  const options = input.options !== undefined ? input.options : parseJson<string[] | null>(q.options_json, null);
  const correct = input.correct_option !== undefined ? input.correct_option : q.correct_option;
  if (q.type === "mcq" && (!options || correct == null || correct >= options.length)) {
    fail(422, "correct_option must index one of the options");
  }
  const n = { ...q, ...input };
  await c.env.DB.prepare(
    `UPDATE questions SET difficulty = ?, prompt = ?, options_json = ?, correct_option = ?, rubric = ?,
       reference_answer = ?, language = ?, points = ?, position = ? WHERE id = ?`,
  ).bind(
    n.difficulty, n.prompt, q.type === "mcq" ? JSON.stringify(options) : null, q.type === "mcq" ? correct : null,
    n.rubric, n.reference_answer, q.type === "coding" ? (n.language ?? null) : null, n.points, n.position, q.id,
  ).run();
  const row = await c.env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(q.id).first<QuestionRow>();
  return c.json({ question: presentQuestion(row!) });
});

admin.delete("/questions/:id", async (c) => {
  const q = await getDraftQuestion(c.env.DB, c.req.param("id"));
  await c.env.DB.prepare("DELETE FROM questions WHERE id = ?").bind(q.id).run();
  return c.body(null, 204);
});

// ---- Invitations & attempts (FR-9 .. FR-11) ---------------------------------------------
admin.post("/assessments/:id/invitations", async (c) => {
  const a = await getAssessment(c.env.DB, c.req.param("id"));
  if (a.status !== "published") fail(409, "Only published assessments can receive invitations");
  const input = await body(c, inviteRequest);

  await c.env.DB.prepare(
    `INSERT INTO candidates (id, name, email) VALUES (?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET name = excluded.name`,
  ).bind(newId("cd"), input.name, input.email).run();
  const candidate = await c.env.DB.prepare("SELECT id, name, email FROM candidates WHERE email = ?")
    .bind(input.email).first<{ id: string; name: string; email: string }>();

  const token = newToken();
  const attemptId = newId("at");
  const ttlDays = input.expires_in_days ?? (Number(c.env.INVITE_TTL_DAYS) || 7);
  const expires = addMs(nowIso(), ttlDays * DAY);
  await c.env.DB.prepare(
    "INSERT INTO attempts (id, assessment_id, candidate_id, token_hash, invite_expires_at) VALUES (?, ?, ?, ?, ?)",
  ).bind(attemptId, a.id, candidate!.id, await sha256Hex(token), expires).run();

  const origin = new URL(c.req.url).origin;
  return c.json(
    {
      attempt_id: attemptId,
      candidate,
      invite_expires_at: expires,
      // The raw token is only ever returned here; only its hash is stored (FR-10).
      token,
      url: `${origin}/take.html#${token}`,
    },
    201,
  );
});

admin.get("/assessments/:id/attempts", async (c) => {
  const a = await getAssessment(c.env.DB, c.req.param("id"));
  const { results } = await c.env.DB.prepare(
    `SELECT t.id, t.status, t.invite_expires_at, t.started_at, t.submitted_at, t.evaluated_at, t.overall_score, t.passed,
       t.error, t.created_at, c.name AS candidate_name, c.email AS candidate_email, r.recommendation
     FROM attempts t JOIN candidates c ON c.id = t.candidate_id LEFT JOIN reports r ON r.attempt_id = t.id
     WHERE t.assessment_id = ? ORDER BY t.created_at DESC`,
  ).bind(a.id).all();
  return c.json({ attempts: results });
});

async function getAttempt(db: D1Database, id: string): Promise<AttemptRow> {
  const t = await db.prepare("SELECT * FROM attempts WHERE id = ?").bind(id).first<AttemptRow>();
  if (!t) fail(404, "Attempt not found");
  return t;
}

admin.get("/attempts/:id", async (c) => {
  const db = c.env.DB;
  const t = await getAttempt(db, c.req.param("id"));
  const [candidate, assessment, skills, questions, answers, events, report] = await Promise.all([
    db.prepare("SELECT id, name, email FROM candidates WHERE id = ?").bind(t.candidate_id).first(),
    getAssessment(db, t.assessment_id),
    db.prepare(
      `SELECT r.skill_id, s.name, r.score, r.level, x.weight FROM skill_results r JOIN skills s ON s.id = r.skill_id
       LEFT JOIN assessment_skills x ON x.assessment_id = ? AND x.skill_id = r.skill_id
       WHERE r.attempt_id = ? ORDER BY s.name`,
    ).bind(t.assessment_id, t.id).all(),
    db.prepare(
      `SELECT q.*, s.name AS skill_name FROM questions q JOIN skills s ON s.id = q.skill_id
       WHERE q.assessment_id = ? ORDER BY q.position, q.created_at`,
    ).bind(t.assessment_id).all<QuestionRow & { skill_name: string }>(),
    db.prepare("SELECT * FROM answers WHERE attempt_id = ?").bind(t.id).all<AnswerRow>(),
    db.prepare("SELECT type, detail, occurred_at FROM attempt_events WHERE attempt_id = ? ORDER BY id").bind(t.id).all(),
    db.prepare("SELECT * FROM reports WHERE attempt_id = ?").bind(t.id).first<{
      summary: string; strengths_json: string; gaps_json: string; recommendation: string; generated_at: string;
    }>(),
  ]);
  const byQ = new Map(answers.results.map((a) => [a.question_id, a]));
  const { token_hash: _omit, ...attempt } = t;
  return c.json({
    attempt,
    candidate,
    assessment: { id: assessment.id, title: assessment.title, role: assessment.role, pass_score: assessment.pass_score },
    skills: skills.results,
    items: questions.results.map((q) => ({ question: presentQuestion(q), answer: byQ.get(q.id) ?? null })),
    events: events.results,
    report: report
      ? {
          summary: report.summary,
          strengths: parseJson<string[]>(report.strengths_json, []),
          gaps: parseJson<string[]>(report.gaps_json, []),
          recommendation: report.recommendation,
          generated_at: report.generated_at,
        }
      : null,
  });
});

admin.post("/attempts/:id/revoke", async (c) => {
  const t = await getAttempt(c.env.DB, c.req.param("id"));
  if (t.status !== "invited") fail(409, `Only unstarted invitations can be revoked (status: ${t.status})`);
  await c.env.DB.prepare("UPDATE attempts SET status = 'revoked' WHERE id = ?").bind(t.id).run();
  return c.json({ attempt_id: t.id, status: "revoked" });
});

admin.post("/attempts/:id/reevaluate", async (c) => {
  const t = await getAttempt(c.env.DB, c.req.param("id"));
  if (!["submitted", "evaluated", "failed"].includes(t.status)) {
    fail(409, `Attempt cannot be re-evaluated in status ${t.status}`);
  }
  const regrade = c.req.query("regrade") === "true";
  const workflowId = await startEvaluation(c.env, t.id, regrade);
  return c.json({ attempt_id: t.id, status: "evaluating", workflow_id: workflowId }, 202);
});

admin.get("/attempts/:id/workflow", async (c) => {
  const t = await getAttempt(c.env.DB, c.req.param("id"));
  if (!t.workflow_id) fail(404, "No evaluation has been started for this attempt");
  const instance = await c.env.EVALUATION_WORKFLOW.get(t.workflow_id);
  return c.json({ workflow_id: t.workflow_id, ...(await instance.status()) });
});

// ---- Human override (FR-23) -----------------------------------------------------------------
admin.patch("/answers/:id", async (c) => {
  const input = await body(c, answerOverride);
  const ans = await c.env.DB.prepare("SELECT * FROM answers WHERE id = ?").bind(c.req.param("id")).first<AnswerRow>();
  if (!ans) fail(404, "Answer not found");
  const t = await getAttempt(c.env.DB, ans.attempt_id);
  if (!["evaluated", "failed", "submitted"].includes(t.status)) fail(409, `Cannot override while attempt is ${t.status}`);
  await c.env.DB.prepare(
    `UPDATE answers SET score = ?, feedback = ?, confidence = 1, evaluated_by = 'human', evaluated_at = ? WHERE id = ?`,
  ).bind(input.score, input.feedback ?? ans.feedback ?? "Score set by reviewer.", nowIso(), ans.id).run();
  const summary = await computeAndStoreScores(c.env.DB, t.id);
  return c.json({ answer_id: ans.id, overall_score: summary.overall, skills: summary.skills });
});
