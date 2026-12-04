import { z } from "zod";
import type { Env } from "../env";
import { authorBatch, judgeVerdict, vetBatch, type AuthorSlot, type BlindSolve } from "../agents/bankAuthor";
import { questionBody, rowToBody, splitBody, type QuestionBody } from "../lib/questions";
import { FOCUSES, QUESTION_TYPES, type Focus, type QuestionRow, type QuestionType, type TestRow, type TopicRow } from "../lib/types";
import { fail, newId, nowIso, parseJson } from "../lib/util";
import {
  allocateSlots, batchSlots, gapSlots, LEVELS, levelCounts, MAX_BUILD_QUESTIONS, MAX_STEPS, stepsFor, summarisePlan,
  type Deficit, type PlanSlot, type ScopeCell, type Spread,
} from "./bankPlan";
import { DUPLICATE_THRESHOLD, minhash, nearest, shingles } from "./dedup";
import { bankItemScope, checkBankDraft, questionScopeStatements, type CheckedItem } from "./scope";

/**
 * Question bank builds, drafts review and the coverage matrix (WP D; REQUIREMENTS FR-49–53, ARCHITECTURE §7–8).
 * Every build starts through startBankBuild, whether from the UI, an approved staff-agent tool call or an
 * approved Steward fill-gap proposal. Progress lives in D1 (bank_builds, bank_build_items).
 */

export * from "./bankPlan";

// ---- Requests --------------------------------------------------------------------------------------------
const level = z.number().int().min(1).max(5);
const id = z.string().trim().min(1).max(100);

export const spreadSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("range"), min: level, max: level }).refine((s) => s.min <= s.max, { message: "min must not be above max", path: ["min"] }),
  z.object({ mode: z.literal("explicit"), counts: z.array(z.number().int().min(0).max(MAX_BUILD_QUESTIONS)).length(5) })
    .refine((s) => s.counts.some((n) => n > 0), { message: "ask for at least one question", path: ["counts"] }),
  z.object({ mode: z.literal("balanced"), center: level.optional() }),
  z.object({
    mode: z.literal("gaps"),
    cells: z.array(z.object({ topic_id: id, subtopic_id: id.nullish(), difficulty: level.optional(), type: z.enum(QUESTION_TYPES).optional() })).max(200).optional(),
  }),
]);

export const buildRequest = z.object({
  /** What the build covers: a whole test, a topic, a sub-topic, or one question type (within a test or topic). */
  target: z.enum(["test", "topic", "subtopic", "type"]),
  test_id: id.nullish(),
  topic_id: id.nullish(),
  subtopic_id: id.nullish(),
  type: z.enum(QUESTION_TYPES).nullish(),
  /** Types to make (test builds default to the test's types). */
  types: z.array(z.enum(QUESTION_TYPES)).min(1).max(6).optional(),
  /** Questions to make; explicit spreads use their own sum, gap fills default to every gap (both capped at 200). */
  count: z.number().int().min(1).max(MAX_BUILD_QUESTIONS).optional(),
  spread: spreadSchema,
  focus: z.enum(FOCUSES).optional(),
  language: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(2000).optional(),
});
export type BuildRequest = z.infer<typeof buildRequest>;

// ---- Scope resolution ------------------------------------------------------------------------------------
interface Row {
  topic_id: string;
  topic_name: string;
  subtopic_id: string | null;
  subtopic_name: string | null;
  /** Share of the scope (sums to 1 over rows). */
  share: number;
}

export interface ResolvedScope {
  test: TestRow | null;
  rows: Row[];
  types: QuestionType[];
  startDifficulty: number;
  label: string;
}

async function topicById(db: D1Database, topicId: string): Promise<TopicRow> {
  const t = await db.prepare("SELECT * FROM topics WHERE id = ?").bind(topicId).first<TopicRow>();
  if (!t) fail(422, "Unknown topic");
  return t;
}

async function childrenOf(db: D1Database, topicId: string): Promise<TopicRow[]> {
  const { results } = await db.prepare("SELECT * FROM topics WHERE parent_id = ? ORDER BY name").bind(topicId).all<TopicRow>();
  return results;
}

/** Rows (topic → sub-topic) of one topic with a given share; a topic without sub-topics is one row. */
async function topicRows(db: D1Database, topic: TopicRow, share: number, only: string[] = []): Promise<Row[]> {
  let subs = await childrenOf(db, topic.id);
  if (only.length) subs = subs.filter((s) => only.includes(s.id));
  if (!subs.length) return [{ topic_id: topic.id, topic_name: topic.name, subtopic_id: null, subtopic_name: null, share }];
  return subs.map((s) => ({ topic_id: topic.id, topic_name: topic.name, subtopic_id: s.id, subtopic_name: s.name, share: share / subs.length }));
}

async function testRows(db: D1Database, test: TestRow): Promise<Row[]> {
  const { results } = await db.prepare(
    "SELECT tt.topic_id, tt.weight, tt.subtopic_ids_json FROM test_topics tt WHERE tt.test_id = ? ORDER BY tt.position",
  ).bind(test.id).all<{ topic_id: string; weight: number; subtopic_ids_json: string }>();
  const total = results.reduce((a, r) => a + r.weight, 0) || 1;
  const rows: Row[] = [];
  for (const r of results) {
    rows.push(...(await topicRows(db, await topicById(db, r.topic_id), r.weight / total, parseJson<string[]>(r.subtopic_ids_json, []))));
  }
  return rows;
}

export async function loadTest(db: D1Database, testId: string): Promise<TestRow> {
  const t = await db.prepare("SELECT * FROM tests WHERE id = ?").bind(testId).first<TestRow>();
  if (!t) fail(422, "Unknown test");
  return t;
}

const DEFAULT_TYPES: QuestionType[] = ["mcq_single", "mcq_multi", "text"];

/** What a build request covers: rows (topic/sub-topic with shares), types and the start level. */
export async function resolveScope(db: D1Database, req: BuildRequest): Promise<ResolvedScope> {
  const test = req.test_id ? await loadTest(db, req.test_id) : null;
  const testTypes = test ? parseJson<QuestionType[]>(test.question_types_json, []) : [];
  let rows: Row[];
  let label: string;
  switch (req.target) {
    case "test": {
      if (!test) fail(422, "Choose a test");
      rows = await testRows(db, test);
      label = test.title;
      break;
    }
    case "topic": {
      if (!req.topic_id) fail(422, "Choose a topic");
      const topic = await topicById(db, req.topic_id);
      if (topic.parent_id) fail(422, "topic_id must be a top-level topic; use a sub-topic build for sub-topics");
      rows = await topicRows(db, topic, 1);
      label = topic.name;
      break;
    }
    case "subtopic": {
      if (!req.subtopic_id) fail(422, "Choose a sub-topic");
      const sub = await topicById(db, req.subtopic_id);
      if (!sub.parent_id) fail(422, "subtopic_id must be a sub-topic");
      const parent = await topicById(db, sub.parent_id);
      rows = [{ topic_id: parent.id, topic_name: parent.name, subtopic_id: sub.id, subtopic_name: sub.name, share: 1 }];
      label = `${parent.name} / ${sub.name}`;
      break;
    }
    case "type": {
      if (!req.type) fail(422, "Choose a question type");
      if (test) {
        rows = await testRows(db, test);
        label = test.title;
      } else if (req.topic_id) {
        const topic = await topicById(db, req.topic_id);
        if (topic.parent_id) fail(422, "topic_id must be a top-level topic");
        rows = await topicRows(db, topic, 1);
        label = topic.name;
      } else fail(422, "Choose a test or a topic for a question-type build");
      break;
    }
  }
  let types: QuestionType[];
  if (req.target === "type") types = [req.type!];
  else if (req.types?.length) types = [...new Set(req.types)];
  else types = testTypes.length ? testTypes : DEFAULT_TYPES;
  if (!rows.length) fail(422, "There is nothing to build for: the test has no topics");
  return { test, rows, types, startDifficulty: test?.start_difficulty ?? 3, label };
}

// ---- Coverage matrix (FR-53) -----------------------------------------------------------------------------
export const MIN_PER_CELL = 3;

export interface CoverageCell {
  topic_id: string;
  subtopic_id: string | null;
  type: QuestionType;
  difficulty: number;
  active: number;
  draft: number;
  resting: number;
  target: number;
  gap: number;
  exposures_90d: number;
  flagged: number;
  scope_fail: number;
  proposals: number;
}

/** Normal-ish share of draws per level around the start level (the "balanced" spread). */
const levelShare = (start: number) => {
  const w = LEVELS.map((l) => Math.exp(-((l - start) ** 2) / 2));
  const s = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / s);
};

/** Largest number of sessions any one cohort takes this test in 90 days (observed or expected). */
async function maxCohortSessions(db: D1Database, test: TestRow): Promise<number> {
  const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
  const r = await db.prepare(
    `SELECT MAX(n) AS n FROM (SELECT COUNT(*) AS n FROM sessions WHERE test_id = ? AND created_at >= ? GROUP BY COALESCE(cohort_id, ''))`,
  ).bind(test.id, since).first<{ n: number | null }>();
  const expected = (test as TestRow & { expected_sessions_90d?: number | null }).expected_sessions_90d ?? 0;
  return Math.max(r?.n ?? 0, expected ?? 0);
}

/**
 * Coverage of a test or a topic: rows (topic → sub-topic) × level 1–5 × type, with active and draft counts,
 * target and gap. Target per cell = max(3, ceil(largest per-cohort expected draws in 90 days / soft cap)).
 */
export async function coverage(db: D1Database, opts: { testId?: string | null; topicId?: string | null; types?: QuestionType[] }) {
  let scope: ResolvedScope;
  if (opts.testId) scope = await resolveScope(db, { target: "test", test_id: opts.testId, spread: { mode: "gaps" } });
  else if (opts.topicId) scope = await resolveScope(db, { target: "topic", topic_id: opts.topicId, types: opts.types ?? [...QUESTION_TYPES], spread: { mode: "gaps" } });
  else fail(422, "Choose a test or a topic");
  const types = opts.types?.length && opts.testId ? scope.types.filter((t) => opts.types!.includes(t)) : scope.types;
  const topicIds = [...new Set(scope.rows.map((r) => r.topic_id))];
  const now = nowIso();
  const since = new Date(Date.now() - 90 * 86_400_000).toISOString();

  const { results: counts } = await db.prepare(
    `SELECT topic_id, subtopic_id, type, difficulty,
       SUM(status = 'active' AND (rest_until IS NULL OR rest_until <= ?2)) AS active,
       SUM(status = 'draft') AS draft,
       SUM(status = 'active' AND rest_until > ?2) AS resting,
       SUM(status != 'retired' AND flags_json != '[]') AS flagged,
       SUM(status != 'retired' AND scope_check = 'fail') AS scope_fail
     FROM questions WHERE topic_id IN (SELECT value FROM json_each(?1)) GROUP BY topic_id, subtopic_id, type, difficulty`,
  ).bind(JSON.stringify(topicIds), now).all<{ topic_id: string; subtopic_id: string | null; type: QuestionType; difficulty: number; active: number; draft: number; resting: number; flagged: number; scope_fail: number }>();
  const { results: exposure } = await db.prepare(
    `SELECT q.topic_id, q.subtopic_id, q.type, q.difficulty, COUNT(*) AS n FROM exposures e JOIN questions q ON q.id = e.question_id
     WHERE q.topic_id IN (SELECT value FROM json_each(?1)) AND e.exposed_at >= ?2 GROUP BY q.topic_id, q.subtopic_id, q.type, q.difficulty`,
  ).bind(JSON.stringify(topicIds), since).all<{ topic_id: string; subtopic_id: string | null; type: QuestionType; difficulty: number; n: number }>();
  const { results: proposals } = await db.prepare(
    `SELECT q.topic_id, q.subtopic_id, q.type, q.difficulty, COUNT(*) AS n FROM steward_proposals p JOIN questions q ON q.id = p.question_id
     WHERE p.status = 'pending' AND q.topic_id IN (SELECT value FROM json_each(?1)) GROUP BY q.topic_id, q.subtopic_id, q.type, q.difficulty`,
  ).bind(JSON.stringify(topicIds)).all<{ topic_id: string; subtopic_id: string | null; type: QuestionType; difficulty: number; n: number }>();

  const key = (t: string, s: string | null, ty: string, d: number) => `${t}|${s ?? ""}|${ty}|${d}`;
  const countMap = new Map(counts.map((c) => [key(c.topic_id, c.subtopic_id, c.type, c.difficulty), c]));
  const expMap = new Map(exposure.map((c) => [key(c.topic_id, c.subtopic_id, c.type, c.difficulty), c.n]));
  const propMap = new Map(proposals.map((c) => [key(c.topic_id, c.subtopic_id, c.type, c.difficulty), c.n]));

  // Expected per-cohort draws per cell (tests only): sessions × questions per session × shares.
  let draws = 0;
  let softCap = 3;
  if (scope.test) {
    draws = (await maxCohortSessions(db, scope.test)) * scope.test.max_questions;
    softCap = Math.max(1, (scope.test as TestRow & { exposure_soft_cap?: number }).exposure_soft_cap ?? 3);
  }
  const tw = types.reduce((a, t) => a + (TYPE_SHARE[t] ?? 1), 0) || 1;
  const ls = levelShare(scope.startDifficulty);

  const cells: CoverageCell[] = [];
  for (const r of scope.rows) {
    for (const t of types) {
      for (const d of LEVELS) {
        const k = key(r.topic_id, r.subtopic_id, t, d);
        const c = countMap.get(k);
        const expected = draws * r.share * ((TYPE_SHARE[t] ?? 1) / tw) * ls[d - 1]!;
        const target = Math.max(MIN_PER_CELL, Math.ceil(expected / softCap - 1e-9));
        const active = c?.active ?? 0;
        const draft = c?.draft ?? 0;
        cells.push({
          topic_id: r.topic_id, subtopic_id: r.subtopic_id, type: t, difficulty: d, active, draft, resting: c?.resting ?? 0,
          target, gap: Math.max(0, target - active - draft), exposures_90d: expMap.get(k) ?? 0,
          flagged: c?.flagged ?? 0, scope_fail: c?.scope_fail ?? 0, proposals: propMap.get(k) ?? 0,
        });
      }
    }
  }
  const totals = cells.reduce((a, c) => ({ active: a.active + c.active, draft: a.draft + c.draft, target: a.target + c.target, gap: a.gap + c.gap }), { active: 0, draft: 0, target: 0, gap: 0 });
  return {
    test_id: scope.test?.id ?? null,
    topic_id: opts.testId ? null : (opts.topicId ?? null),
    label: scope.label,
    types,
    rows: scope.rows.map(({ share: _s, ...r }) => r),
    cells,
    totals,
  };
}

/** Engine type weights, re-stated so coverage does not depend on the selection module's internals. */
const TYPE_SHARE: Record<QuestionType, number> = { mcq_single: 3, text: 3, mcq_multi: 2, coding: 1.5, matching: 1, ordering: 1 };

// ---- Planning --------------------------------------------------------------------------------------------
export interface BuildPlan {
  scope: ResolvedScope;
  slots: PlanSlot[];
  batches: PlanSlot[][];
}

/** Expand a request into planned questions and batches. Enforces the 200-question cap and the step budget. */
export async function planBuild(db: D1Database, req: BuildRequest): Promise<BuildPlan> {
  const scope = await resolveScope(db, req);
  let slots: PlanSlot[];
  const spread = req.spread as Spread;
  if (spread.mode === "gaps") {
    const cov = await coverage(db, { testId: scope.test?.id ?? null, topicId: scope.test ? null : scope.rows[0]!.topic_id, types: scope.types });
    const inScope = new Set(scope.rows.map((r) => `${r.topic_id}|${r.subtopic_id ?? ""}`));
    let deficits: Deficit[] = cov.cells
      .filter((c) => c.gap > 0 && inScope.has(`${c.topic_id}|${c.subtopic_id ?? ""}`) && scope.types.includes(c.type))
      .map((c) => ({ topic_id: c.topic_id, subtopic_id: c.subtopic_id, type: c.type, difficulty: c.difficulty, gap: c.gap }));
    if (spread.cells?.length) {
      deficits = deficits.filter((d) => spread.cells!.some((f) =>
        f.topic_id === d.topic_id && (f.subtopic_id === undefined || (f.subtopic_id ?? null) === d.subtopic_id)
        && (f.difficulty === undefined || f.difficulty === d.difficulty) && (f.type === undefined || f.type === d.type)));
    }
    const wanted = deficits.reduce((a, d) => a + d.gap, 0);
    if (req.count && req.count > MAX_BUILD_QUESTIONS) fail(422, `A build makes at most ${MAX_BUILD_QUESTIONS} questions`);
    slots = gapSlots(deficits, Math.min(req.count ?? wanted, MAX_BUILD_QUESTIONS));
  } else {
    const total = spread.mode === "explicit" ? spread.counts.reduce((a, b) => a + b, 0) : req.count ?? 10;
    if (total > MAX_BUILD_QUESTIONS) fail(422, `A build makes at most ${MAX_BUILD_QUESTIONS} questions; this plan asks for ${total}`);
    const counts = levelCounts(spread, total, scope.startDifficulty);
    const cells: ScopeCell[] = scope.rows.map((r) => ({ topic_id: r.topic_id, subtopic_id: r.subtopic_id, weight: r.share }));
    slots = allocateSlots(cells, scope.types, counts);
  }
  const batches = batchSlots(slots);
  if (stepsFor(batches.length) > MAX_STEPS) fail(422, "This plan needs too many steps for one build; make it smaller");
  return { scope, slots, batches };
}

/** Plan preview for the build form (nothing is stored). */
export async function previewBuild(db: D1Database, req: BuildRequest) {
  const plan = await planBuild(db, req);
  return {
    label: plan.scope.label,
    types: plan.scope.types,
    rows: plan.scope.rows.map(({ share: _s, ...r }) => r),
    batches: plan.batches.length,
    llm_calls: plan.batches.length * 2,
    ...summarisePlan(plan.slots),
  };
}

// ---- Builds ----------------------------------------------------------------------------------------------
export interface BankBuildRow {
  id: string;
  requested_by: string;
  thread_id: string | null;
  test_id: string | null;
  target_kind: "test" | "topic" | "subtopic" | "type";
  scope_json: string;
  spread_json: string;
  plan_json: string;
  status: "queued" | "running" | "completed" | "cancelled" | "failed";
  total: number;
  batches: number;
  batches_done: number;
  made: number;
  flagged: number;
  rejected: number;
  rejected_json: string;
  summary_json: string | null;
  error: string | null;
  parent_build_id: string | null;
  workflow_id: string | null;
  created_at: string;
  updated_at: string | null;
  finished_at: string | null;
}

export interface BuildItemRow {
  id: string;
  build_id: string;
  batch_no: number;
  topic_id: string;
  subtopic_id: string | null;
  type: QuestionType;
  difficulty: number;
  status: "planned" | "made" | "flagged" | "rejected";
  question_id: string | null;
  reason: string | null;
}

/** Build settings the workflow needs besides the planned items. */
export interface BuildScopeJson {
  label: string;
  target: BuildRequest["target"];
  topic_id?: string | null;
  subtopic_id?: string | null;
  type?: QuestionType | null;
  types: QuestionType[];
  focus?: Focus;
  language?: string;
  notes?: string;
  /** Scope as the staff assistant collected it; exclusions are enforced by the scope check for this build. */
  scope?: { technologies: string[]; concepts: string[]; exclusions: string[] };
}

/**
 * The one entry point for starting a build (UI, staff agent, Steward). Re-validates the request, stores the
 * plan and its items, and starts BankBuildWorkflow. Returns the stored build.
 */
/** The staff assistant's scope as one line for the Author's notes. */
export function staffScopeText(s: NonNullable<BuildScopeJson["scope"]>): string {
  const parts = [
    s.technologies.length ? `technologies: ${s.technologies.join(", ")}` : "",
    s.concepts.length ? `concepts: ${s.concepts.join(", ")}` : "",
    s.exclusions.length ? `leave out: ${s.exclusions.join(", ")}` : "",
  ].filter(Boolean);
  return parts.length ? `Scope from staff: ${parts.join("; ")}.` : "";
}

export interface StartBuildOptions {
  threadId?: string;
  parentBuildId?: string;
  /** Scope the staff assistant collected (stored with the build; its exclusions are enforced). */
  scope?: BuildScopeJson["scope"];
  /**
   * Explicit planned questions (the staff assistant's agreed table). They must fall inside the request's
   * topic/sub-topics and types; they replace the spread's own allocation.
   */
  slots?: PlanSlot[];
}

export async function startBankBuild(env: Env, input: unknown, requestedBy: string, opts: StartBuildOptions = {}) {
  const parsed = buildRequest.safeParse(input);
  if (!parsed.success) fail(422, parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  const req = parsed.data;
  const plan = await planBuild(env.DB, req);
  if (opts.slots) {
    // A slot with no sub-topic is fine for any topic in the build ("the whole topic").
    const rows = new Set(plan.scope.rows.flatMap((r) => [`${r.topic_id}|${r.subtopic_id ?? ""}`, `${r.topic_id}|`]));
    const bad = opts.slots.find((s) => !rows.has(`${s.topic_id}|${s.subtopic_id ?? ""}`) || !plan.scope.types.includes(s.type));
    if (bad) fail(422, "The planned questions do not match the build's topic, sub-topics or types");
    if (opts.slots.length > MAX_BUILD_QUESTIONS) fail(422, `A build makes at most ${MAX_BUILD_QUESTIONS} questions`);
    plan.slots = opts.slots;
    plan.batches = batchSlots(opts.slots);
    if (stepsFor(plan.batches.length) > MAX_STEPS) fail(422, "This plan needs too many steps for one build; make it smaller");
  }
  if (!plan.slots.length) fail(422, req.spread.mode === "gaps" ? "There are no gaps to fill here" : "This plan has no questions");
  const id = newId("build");
  const scopeJson: BuildScopeJson = {
    label: plan.scope.label, target: req.target, topic_id: req.topic_id ?? null, subtopic_id: req.subtopic_id ?? null, type: req.type ?? null,
    types: plan.scope.types, focus: req.focus, language: req.language, notes: req.notes,
    ...(opts.scope ? { scope: opts.scope } : {}),
  };
  const db = env.DB;
  const stmts: D1PreparedStatement[] = [
    db.prepare(
      `INSERT INTO bank_builds (id, requested_by, thread_id, test_id, target_kind, scope_json, spread_json, plan_json, status, total, batches, parent_build_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
    ).bind(id, requestedBy, opts.threadId ?? null, plan.scope.test?.id ?? null, req.target, JSON.stringify(scopeJson), JSON.stringify(req.spread),
      JSON.stringify(summarisePlan(plan.slots)), plan.slots.length, plan.batches.length, opts.parentBuildId ?? null, nowIso()),
  ];
  plan.batches.forEach((batch, b) => {
    for (const s of batch) {
      stmts.push(db.prepare(
        "INSERT INTO bank_build_items (id, build_id, batch_no, topic_id, subtopic_id, type, difficulty) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).bind(newId("bbi"), id, b + 1, s.topic_id, s.subtopic_id, s.type, s.difficulty));
    }
  });
  await db.batch(stmts);
  try {
    const instance = await env.BANK_BUILD_WORKFLOW.create({ id, params: { buildId: id } });
    await db.prepare("UPDATE bank_builds SET workflow_id = ? WHERE id = ?").bind(instance.id, id).run();
  } catch (e) {
    const at = nowIso();
    await db.prepare("UPDATE bank_builds SET status = 'failed', error = ?, updated_at = ?, finished_at = ? WHERE id = ?")
      .bind(`The build could not start: ${e instanceof Error ? e.message : String(e)}`, at, at, id).run();
  }
  return (await getBuild(db, id))!;
}

export function presentBuild(b: BankBuildRow) {
  const { scope_json, spread_json, plan_json, rejected_json, summary_json, ...rest } = b;
  return {
    ...rest,
    scope: parseJson<BuildScopeJson>(scope_json, { label: "", target: "topic", types: [] }),
    spread: parseJson<Spread>(spread_json, { mode: "range", min: 1, max: 5 }),
    plan: parseJson<ReturnType<typeof summarisePlan> | null>(plan_json, null),
    rejected_by_reason: parseJson<Record<string, number>>(rejected_json, {}),
    summary: parseJson<Record<string, unknown> | null>(summary_json, null),
  };
}

export async function getBuild(db: D1Database, buildId: string) {
  const b = await db.prepare("SELECT * FROM bank_builds WHERE id = ?").bind(buildId).first<BankBuildRow>();
  return b ? presentBuild(b) : null;
}

export async function listBuilds(db: D1Database, limit = 50) {
  const { results } = await db.prepare("SELECT * FROM bank_builds ORDER BY created_at DESC LIMIT ?").bind(Math.min(200, Math.max(1, limit))).all<BankBuildRow>();
  return results.map(presentBuild);
}

/** Cancel a queued or running build: drafts already stored stay. Returns false when it had already finished. */
export async function cancelBuild(env: Env, buildId: string): Promise<boolean> {
  const at = nowIso();
  const res = await env.DB.prepare(
    "UPDATE bank_builds SET status = 'cancelled', updated_at = ?, finished_at = ? WHERE id = ? AND status IN ('queued','running')",
  ).bind(at, at, buildId).run();
  if (!res.meta.changes) return false;
  const row = await env.DB.prepare("SELECT workflow_id FROM bank_builds WHERE id = ?").bind(buildId).first<{ workflow_id: string | null }>();
  if (row?.workflow_id) {
    try {
      await (await env.BANK_BUILD_WORKFLOW.get(row.workflow_id)).terminate();
    } catch {
      // The workflow checks the build's status before each batch, so it stops on its own.
    }
  }
  return true;
}

// ---- Code checks: validation, scope hook, near-duplicates ------------------------------------------------
export interface ScopeCheckContext {
  testId: string | null;
  /** Extra names to leave out for this build (from the staff assistant's "exclude" list). */
  exclude?: string[];
  topic: { id: string; name: string; description: string };
  subtopic: { id: string; name: string; description: string } | null;
}

export interface ScopeCheckResult {
  /** false rejects the draft (out of scope). */
  ok: boolean;
  status: "pending" | "pass" | "fail";
  reason?: string;
  terms?: string[];
  /** The scope model's full result, stored as question_terms with the draft. */
  checked?: CheckedItem;
  /** Scope version the check ran against. */
  version?: number;
}

export type ScopeChecker = (env: Env, ctx: ScopeCheckContext, item: QuestionBody) => Promise<ScopeCheckResult>;

/**
 * The scope model's check (FR-46): the test's (or topic's) effective scope, the code check, then the Scope Judge.
 * A violation rejects the draft; a judge that could not run leaves it "pending" for a later re-check.
 */
export const scopeModelChecker: ScopeChecker = async (env, ctx, item) => {
  const { checked, version } = await checkBankDraft(env, { testId: ctx.testId, topicId: ctx.topic.id, subtopicId: ctx.subtopic?.id ?? null, exclude: ctx.exclude }, item);
  const status = checked.report.status;
  return {
    ok: status !== "fail",
    status,
    reason: status === "fail" ? checked.report.violations.map((v) => `${v.term}: ${v.reason}`).join("; ") || "outside the scope" : undefined,
    terms: checked.report.uses,
    checked,
    version,
  };
};

const defaultScopeChecker: ScopeChecker = scopeModelChecker;
let scopeChecker: ScopeChecker = defaultScopeChecker;

/** Scope check hook (FR-46). Defaults to the scope model; tests can swap it with setScopeChecker(...). */
export function checkScope(env: Env, ctx: ScopeCheckContext, item: QuestionBody): Promise<ScopeCheckResult> {
  return scopeChecker(env, ctx, item);
}

/** Replace the scope checker (pass null to restore the default). Used by tests and by the scope model. */
export function setScopeChecker(fn: ScopeChecker | null) {
  scopeChecker = fn ?? defaultScopeChecker;
}

const BANNED_OPTIONS = /^(all|none|both) of the above\.?$/i;

/** Extra structural checks on top of the schema: options and keys a fair question needs. */
export function structuralProblems(body: QuestionBody): string[] {
  const out: string[] = [];
  if (body.type === "mcq_single" || body.type === "mcq_multi") {
    if (body.options.length < 3) out.push("needs at least 3 options");
    if (body.options.some((o) => BANNED_OPTIONS.test(o.trim()))) out.push("uses 'all/none of the above'");
  }
  if (body.type === "mcq_multi" && body.correct.length < 2) out.push("a multiple-answer question needs at least 2 correct options");
  if (body.type === "matching" && body.left.length < 3) out.push("needs at least 3 pairs");
  if (body.type === "ordering" && body.items.length < 3) out.push("needs at least 3 steps");
  return out;
}

/** Validate a raw body against the schema and the structural checks. */
export function validateBody(raw: unknown): { ok: true; body: QuestionBody } | { ok: false; reason: string } {
  const p = questionBody.safeParse(raw);
  if (!p.success) return { ok: false, reason: p.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") };
  const problems = structuralProblems(p.data);
  if (problems.length) return { ok: false, reason: problems.join("; ") };
  return { ok: true, body: p.data };
}

/** Prompts in the bank to compare against: drafts and active questions of the topic (most recent first). */
async function dedupPool(db: D1Database, topicId: string, excludeId?: string) {
  const { results } = await db.prepare(
    "SELECT id, prompt FROM questions WHERE topic_id = ? AND status IN ('draft','active') AND id != ? ORDER BY created_at DESC LIMIT 3000",
  ).bind(topicId, excludeId ?? "").all<{ id: string; prompt: string }>();
  return results;
}

/** A borderline match is kept but flagged. */
export const SIMILAR_THRESHOLD = 0.6;

// ---- Workflow pieces -------------------------------------------------------------------------------------
export interface DraftedItem {
  item_id: string;
  slot: number;
  body: QuestionBody;
  scope: ScopeCheckResult;
  minhash: number[];
  nearest: { id: string; similarity: number } | null;
}

export interface DraftedBatch {
  batch_no: number;
  accepted: DraftedItem[];
  rejected: { item_id: string; reason: string }[];
}

export async function buildItems(db: D1Database, buildId: string, batchNo: number): Promise<BuildItemRow[]> {
  const { results } = await db.prepare("SELECT * FROM bank_build_items WHERE build_id = ? AND batch_no = ? ORDER BY id").bind(buildId, batchNo).all<BuildItemRow>();
  return results;
}

export async function buildStatus(db: D1Database, buildId: string) {
  return (await db.prepare("SELECT status FROM bank_builds WHERE id = ?").bind(buildId).first<{ status: BankBuildRow["status"] }>())?.status ?? null;
}

/**
 * Code checks on one batch's generated bodies: schema and structure, scope hook, near-duplicates against
 * the bank (drafts and active questions of the topic) and against earlier items of this batch.
 */
export async function checkBatch(env: Env, build: { test_id: string | null; scope_json?: string }, items: BuildItemRow[], generated: Map<string, QuestionBody | { error: string }>): Promise<Omit<DraftedBatch, "batch_no">> {
  const accepted: DraftedItem[] = [];
  const rejected: { item_id: string; reason: string }[] = [];
  if (!items.length) return { accepted, rejected };
  const topic = await topicById(env.DB, items[0]!.topic_id);
  const subs = new Map<string, TopicRow>();
  const pool = [...(await dedupPool(env.DB, topic.id))];
  for (const [n, it] of items.entries()) {
    const g = generated.get(it.id);
    if (!g || "error" in g) {
      rejected.push({ item_id: it.id, reason: `invalid: ${g && "error" in g ? g.error : "no question was written"}` });
      continue;
    }
    const v = validateBody({ ...g, difficulty: it.difficulty });
    if (!v.ok) {
      rejected.push({ item_id: it.id, reason: `invalid: ${v.reason}` });
      continue;
    }
    let sub: TopicRow | null = null;
    if (it.subtopic_id) {
      sub = subs.get(it.subtopic_id) ?? null;
      if (!sub) {
        sub = await topicById(env.DB, it.subtopic_id);
        subs.set(sub.id, sub);
      }
    }
    const scope = await checkScope(env, {
      testId: build.test_id,
      exclude: parseJson<BuildScopeJson | null>(build.scope_json, null)?.scope?.exclusions,
      topic: { id: topic.id, name: topic.name, description: topic.description },
      subtopic: sub ? { id: sub.id, name: sub.name, description: sub.description } : null,
    }, v.body);
    if (!scope.ok) {
      rejected.push({ item_id: it.id, reason: `out_of_scope: ${scope.reason ?? "uses something outside the scope"}` });
      continue;
    }
    const near = nearest(v.body.prompt, pool);
    if (near && near.similarity >= DUPLICATE_THRESHOLD) {
      rejected.push({ item_id: it.id, reason: `duplicate: ${Math.round(near.similarity * 100)}% similar to ${near.id}` });
      continue;
    }
    accepted.push({ item_id: it.id, slot: n + 1, body: v.body, scope, minhash: minhash(shingles(v.body.prompt)), nearest: near });
    pool.push({ id: questionIdFor(it.id), prompt: v.body.prompt });
  }
  return { accepted, rejected };
}

/** Deterministic question id for a planned item, so a retried persist step never inserts twice. */
export const questionIdFor = (itemId: string) => `q_${itemId.replace(/^bbi_/, "")}`;

/** Step "draft-<b>": one Author call for the batch, then the code checks. */
export async function draftBatch(env: Env, buildId: string, batchNo: number): Promise<DraftedBatch> {
  const build = await env.DB.prepare("SELECT * FROM bank_builds WHERE id = ?").bind(buildId).first<BankBuildRow>();
  if (!build) throw new Error("build not found");
  const items = (await buildItems(env.DB, buildId, batchNo)).filter((i) => i.status === "planned");
  if (!items.length) return { batch_no: batchNo, accepted: [], rejected: [] };
  const scope = parseJson<BuildScopeJson>(build.scope_json, { label: "", target: "topic", types: [] });
  const topic = await topicById(env.DB, items[0]!.topic_id);
  const slots: AuthorSlot[] = [];
  for (const [n, it] of items.entries()) {
    const sub = it.subtopic_id ? await topicById(env.DB, it.subtopic_id) : null;
    slots.push({ slot: n + 1, tag: it.id.slice(-8), difficulty: it.difficulty, subtopic: sub ? { name: sub.name, description: sub.description } : null });
  }
  const { results: recent } = await env.DB.prepare(
    "SELECT prompt FROM questions WHERE topic_id = ? AND type = ? AND status != 'retired' ORDER BY created_at DESC LIMIT 25",
  ).bind(topic.id, items[0]!.type).all<{ prompt: string }>();
  // The SCOPE block for the prompt: the test's scope when the build is for a test, else the topic's.
  const scoped = await bankItemScope(env, { testId: build.test_id, topicId: topic.id, subtopicId: items.length === 1 ? items[0]!.subtopic_id : null })
    .catch((e) => (console.error("scope for bank build failed", e), null));
  const results = await authorBatch(env, {
    scope: scoped?.block,
    topic: { name: topic.name, description: topic.description },
    type: items[0]!.type,
    slots,
    focus: scope.focus,
    language: scope.language,
    notes: [scope.notes, scope.scope ? staffScopeText(scope.scope) : ""].filter(Boolean).join("\n") || undefined,
    avoid: recent.map((r) => r.prompt),
  });
  const generated = new Map<string, QuestionBody | { error: string }>();
  for (const r of results) {
    const it = items[r.slot - 1];
    if (it) generated.set(it.id, "body" in r ? r.body : { error: r.error });
  }
  return { batch_no: batchNo, ...(await checkBatch(env, build, items, generated)) };
}

export interface VetSignals {
  blind_solve: BlindSolve;
  est_difficulty: number | null;
  flags: string[];
}

/** Step "vet-<b>": blind solve and difficulty estimate for the survivors (one LLM call). */
export async function vetDrafted(env: Env, drafted: DraftedBatch): Promise<Record<string, VetSignals>> {
  const out: Record<string, VetSignals> = {};
  if (!drafted.accepted.length) return out;
  const verdicts = await vetBatch(env, drafted.accepted.map((a) => ({ slot: a.slot, body: a.body })));
  const bySlot = new Map(verdicts.map((v) => [v.slot, v]));
  for (const a of drafted.accepted) out[a.item_id] = judgeVerdict(a.body, bySlot.get(a.slot));
  return out;
}

/** Flags from the code checks (added to the vet flags). */
export function codeFlags(item: Pick<DraftedItem, "nearest" | "scope">): string[] {
  const f: string[] = [];
  if (item.nearest && item.nearest.similarity >= SIMILAR_THRESHOLD) f.push("near_duplicate");
  if (item.scope.status === "fail") f.push("scope_fail");
  return f;
}

/** Step "persist-<b>": insert drafts and item outcomes, then refresh the build's counters (one D1 batch). */
export async function persistBatch(env: Env, buildId: string, drafted: DraftedBatch, vet: Record<string, VetSignals>, batchesDone: number) {
  const db = env.DB;
  const at = nowIso();
  const items = new Map((await buildItems(db, buildId, drafted.batch_no)).map((i) => [i.id, i]));
  const stmts: D1PreparedStatement[] = [];
  for (const a of drafted.accepted) {
    const it = items.get(a.item_id);
    if (!it || it.status !== "planned") continue;
    const v = vet[a.item_id] ?? { blind_solve: "skipped" as const, est_difficulty: null, flags: [] };
    const flags = [...new Set([...v.flags, ...codeFlags(a)])];
    const { content, key } = splitBody(a.body);
    const qid = questionIdFor(a.item_id);
    stmts.push(db.prepare(
      `INSERT OR IGNORE INTO questions (id, topic_id, subtopic_id, type, difficulty, focus, prompt, content_json, answer_key_json, status, source,
         build_id, scope_check, scope_report_json, blind_solve, est_difficulty, minhash, flags_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'ai', ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(qid, it.topic_id, it.subtopic_id, a.body.type, a.body.difficulty, a.body.focus, a.body.prompt, JSON.stringify(content), JSON.stringify(key),
      buildId, a.scope.status, a.scope.reason || a.scope.terms ? JSON.stringify({ reason: a.scope.reason ?? null, terms: a.scope.terms ?? [] }) : null,
      v.blind_solve, v.est_difficulty, JSON.stringify(a.minhash), JSON.stringify(flags)));
    const note = [flags.length ? flags.join(", ") : "", a.nearest && a.nearest.similarity >= SIMILAR_THRESHOLD ? `closest existing question ${Math.round(a.nearest.similarity * 100)}% similar (${a.nearest.id})` : ""]
      .filter(Boolean).join("; ");
    if (a.scope.checked) stmts.push(...questionScopeStatements(db, qid, a.scope.checked, a.scope.version ?? 1));
    stmts.push(db.prepare("UPDATE bank_build_items SET status = ?, question_id = ?, reason = ?, updated_at = ? WHERE id = ? AND status = 'planned'")
      .bind(flags.length ? "flagged" : "made", qid, note || null, at, a.item_id));
  }
  for (const r of drafted.rejected) {
    stmts.push(db.prepare("UPDATE bank_build_items SET status = 'rejected', reason = ?, updated_at = ? WHERE id = ? AND status = 'planned'").bind(r.reason.slice(0, 500), at, r.item_id));
  }
  stmts.push(...counterStatements(db, buildId, batchesDone, at));
  await db.batch(stmts);
  await refreshRejectedJson(db, buildId);
}

function counterStatements(db: D1Database, buildId: string, batchesDone: number, at: string) {
  return [db.prepare(
    `UPDATE bank_builds SET
       made = (SELECT COUNT(*) FROM bank_build_items WHERE build_id = ?1 AND status IN ('made','flagged')),
       flagged = (SELECT COUNT(*) FROM bank_build_items WHERE build_id = ?1 AND status = 'flagged'),
       rejected = (SELECT COUNT(*) FROM bank_build_items WHERE build_id = ?1 AND status = 'rejected'),
       batches_done = MAX(batches_done, ?2), updated_at = ?3
     WHERE id = ?1`,
  ).bind(buildId, batchesDone, at)];
}

/** Rejections grouped by reason code (the text before the first colon). */
async function refreshRejectedJson(db: D1Database, buildId: string) {
  const { results } = await db.prepare("SELECT reason FROM bank_build_items WHERE build_id = ? AND status = 'rejected'").bind(buildId).all<{ reason: string | null }>();
  const by: Record<string, number> = {};
  for (const r of results) {
    const code = (r.reason ?? "other").split(":")[0]!.trim() || "other";
    by[code] = (by[code] ?? 0) + 1;
  }
  await db.prepare("UPDATE bank_builds SET rejected_json = ? WHERE id = ?").bind(JSON.stringify(by), buildId).run();
}

/** A batch whose generation failed after retries: its items are rejected, the build goes on. */
export async function failBatch(env: Env, buildId: string, batchNo: number, message: string, batchesDone: number) {
  const at = nowIso();
  await env.DB.batch([
    env.DB.prepare("UPDATE bank_build_items SET status = 'rejected', reason = ?, updated_at = ? WHERE build_id = ? AND batch_no = ? AND status = 'planned'")
      .bind(`generation_failed: ${message.slice(0, 300)}`, at, buildId, batchNo),
    ...counterStatements(env.DB, buildId, batchesDone, at),
  ]);
  await refreshRejectedJson(env.DB, buildId);
}

/** Step "finalize": summary and final status (a cancelled build stays cancelled). */
export async function finalizeBuild(env: Env, buildId: string) {
  const at = nowIso();
  const b = await env.DB.prepare("SELECT * FROM bank_builds WHERE id = ?").bind(buildId).first<BankBuildRow>();
  if (!b) return;
  const summary = { made: b.made, flagged: b.flagged, rejected: b.rejected, rejected_by_reason: parseJson<Record<string, number>>(b.rejected_json, {}), batches: b.batches, batches_done: b.batches_done };
  await env.DB.prepare(
    `UPDATE bank_builds SET summary_json = ?, updated_at = ?,
       status = CASE WHEN status IN ('queued','running') THEN ? ELSE status END,
       error = CASE WHEN status IN ('queued','running') THEN ? ELSE error END,
       finished_at = COALESCE(finished_at, ?)
     WHERE id = ?`,
  ).bind(JSON.stringify(summary), at, b.made === 0 && b.total > 0 ? "failed" : "completed",
    b.made === 0 && b.total > 0 ? "No questions passed the checks. See the reasons per question." : null, at, buildId).run();
}

// ---- Drafts and bulk review (FR-52) ----------------------------------------------------------------------
export const draftsQuery = z.object({
  build_id: z.string().optional(),
  topic_id: z.string().optional(),
  subtopic_id: z.string().optional(),
  type: z.enum(QUESTION_TYPES).optional(),
  difficulty: z.coerce.number().int().min(1).max(5).optional(),
  status: z.enum(["draft", "active", "retired", "any"]).optional(),
  signal: z.enum(["passing", "flagged", "level_mismatch", "blind_solve", "near_duplicate", "scope"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export type DraftsQuery = z.infer<typeof draftsQuery>;

type BankQuestionRow = QuestionRow & {
  build_id: string | null; scope_check: string; blind_solve: BlindSolve | null; est_difficulty: number | null; flags_json: string;
  rest_until: string | null; retired_reason: string | null; reviewed_by: string | null; reviewed_at: string | null; difficulty_version: number;
  build_note?: string | null;
};

/** Same shape as the admin question list (so the question editor works), plus review signals. */
export function presentBankQuestion(q: BankQuestionRow) {
  return {
    id: q.id, topic_id: q.topic_id, subtopic_id: q.subtopic_id, status: q.status, source: q.source, times_used: q.times_used,
    created_at: q.created_at, updated_at: q.updated_at, ...rowToBody(q),
    build_id: q.build_id, scope_check: q.scope_check, blind_solve: q.blind_solve, est_difficulty: q.est_difficulty,
    flags: parseJson<string[]>(q.flags_json, []), rest_until: q.rest_until, retired_reason: q.retired_reason,
    reviewed_by: q.reviewed_by, reviewed_at: q.reviewed_at, difficulty_version: q.difficulty_version, note: q.build_note ?? null,
  };
}

/** SQL condition for drafts that pass every check ("approve all passing"). */
const PASSING = "(q.flags_json = '[]' AND q.scope_check != 'fail' AND COALESCE(q.blind_solve, 'skipped') IN ('pass','skipped'))";

export async function listDrafts(db: D1Database, f: DraftsQuery) {
  const where: string[] = [];
  const binds: unknown[] = [];
  const status = f.status ?? "draft";
  if (status !== "any") { where.push("q.status = ?"); binds.push(status); }
  for (const [col, val] of [["q.build_id", f.build_id], ["q.topic_id", f.topic_id], ["q.subtopic_id", f.subtopic_id], ["q.type", f.type], ["q.difficulty", f.difficulty]] as const) {
    if (val !== undefined && val !== "") { where.push(`${col} = ?`); binds.push(val); }
  }
  switch (f.signal) {
    case "passing": where.push(PASSING); break;
    case "flagged": where.push("q.flags_json != '[]'"); break;
    case "level_mismatch": where.push("q.flags_json LIKE '%level_mismatch%'"); break;
    case "blind_solve": where.push("q.blind_solve IN ('fail','disputed')"); break;
    case "near_duplicate": where.push("q.flags_json LIKE '%duplicate%'"); break;
    case "scope": where.push("q.scope_check = 'fail'"); break;
  }
  const { results } = await db.prepare(
    `SELECT q.*, (SELECT reason FROM bank_build_items bi WHERE bi.question_id = q.id LIMIT 1) AS build_note
     FROM questions q ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY q.created_at DESC, q.id LIMIT ${f.limit ?? 200}`,
  ).bind(...binds).all<BankQuestionRow>();
  return results.map(presentBankQuestion);
}

export const bulkRequest = z.object({
  action: z.enum(["approve", "approve_passing", "reject", "retire", "to_draft", "accept_level", "set_level"]),
  ids: z.array(z.string().min(1)).max(500).default([]),
  /** approve_passing: limit to one build. */
  build_id: z.string().min(1).optional(),
  /** set_level: the new level. */
  difficulty: level.optional(),
});
export type BulkRequest = z.infer<typeof bulkRequest>;

/** Actions that need questions.review (the rest are bank management and need questions.manage). */
export const REVIEW_ACTIONS: ReadonlySet<BulkRequest["action"]> = new Set(["approve", "approve_passing", "reject"]);

/** Apply a bulk review action. Returns how many questions changed. */
export async function bulkReview(db: D1Database, req: BulkRequest, actor: string): Promise<{ changed: number; ids: string[] }> {
  const at = nowIso();
  let ids = [...new Set(req.ids)];
  if (req.action === "approve_passing") {
    const { results } = await db.prepare(
      `SELECT q.id FROM questions q WHERE q.status = 'draft' AND ${PASSING} ${req.build_id ? "AND q.build_id = ?" : ""} LIMIT 500`,
    ).bind(...(req.build_id ? [req.build_id] : [])).all<{ id: string }>();
    ids = results.map((r) => r.id);
  } else if (!ids.length) fail(422, "Select at least one question");
  if (!ids.length) return { changed: 0, ids: [] };
  const list = JSON.stringify(ids);
  const inList = "id IN (SELECT value FROM json_each(?))";
  let stmt: D1PreparedStatement;
  switch (req.action) {
    case "approve":
    case "approve_passing":
      stmt = db.prepare(
        `UPDATE questions SET status = 'active', reviewed_by = ?, reviewed_at = ?, updated_at = ?,
           scope_check = CASE WHEN scope_check = 'fail' THEN 'overridden' ELSE scope_check END,
           retired_reason = NULL
         WHERE ${inList} AND status IN ('draft','retired')`,
      ).bind(actor, at, at, list);
      break;
    case "reject":
      stmt = db.prepare(`UPDATE questions SET status = 'retired', retired_reason = 'rejected_draft', reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE ${inList} AND status = 'draft'`)
        .bind(actor, at, at, list);
      break;
    case "retire":
      stmt = db.prepare(`UPDATE questions SET status = 'retired', retired_reason = 'retired_by_staff', reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE ${inList} AND status != 'retired'`)
        .bind(actor, at, at, list);
      break;
    case "to_draft":
      stmt = db.prepare(`UPDATE questions SET status = 'draft', retired_reason = NULL, updated_at = ? WHERE ${inList} AND status != 'draft'`).bind(at, list);
      break;
    case "accept_level":
      stmt = db.prepare(
        `UPDATE questions SET difficulty = est_difficulty, updated_at = ?,
           flags_json = COALESCE((SELECT json_group_array(value) FROM json_each(questions.flags_json) WHERE value != 'level_mismatch'), '[]')
         WHERE ${inList} AND status = 'draft' AND est_difficulty IS NOT NULL AND est_difficulty != difficulty`,
      ).bind(at, list);
      break;
    case "set_level":
      if (!req.difficulty) fail(422, "difficulty: choose a level from 1 to 5");
      stmt = db.prepare(
        `UPDATE questions SET difficulty = ?, updated_at = ?,
           flags_json = CASE WHEN est_difficulty IS NOT NULL AND ABS(est_difficulty - ?) < 2
             THEN COALESCE((SELECT json_group_array(value) FROM json_each(questions.flags_json) WHERE value != 'level_mismatch'), '[]')
             ELSE flags_json END
         WHERE ${inList} AND status = 'draft'`,
      ).bind(req.difficulty, at, req.difficulty, list);
      break;
  }
  const res = await stmt.run();
  return { changed: res.meta.changes ?? 0, ids };
}

/**
 * Re-run the code checks on a question after an edit (FR-52): schema and structure, scope hook, and the
 * near-duplicate check against the rest of the bank. Updates its signature, scope status and flags.
 */
export async function recheckQuestion(env: Env, questionId: string) {
  const row = await env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(questionId).first<BankQuestionRow>();
  if (!row) fail(404, "Question not found");
  const v = validateBody(rowToBody(row));
  const flags = new Set(parseJson<string[]>(row.flags_json, []));
  for (const f of ["invalid", "near_duplicate", "duplicate", "scope_fail"]) flags.delete(f);
  let scopeStatus = row.scope_check;
  let sig: number[] | null = null;
  let problem: string | null = null;
  if (!v.ok) {
    flags.add("invalid");
    problem = v.reason;
  } else {
    const topic = await topicById(env.DB, row.topic_id);
    const sub = row.subtopic_id ? await topicById(env.DB, row.subtopic_id) : null;
    const scope = await checkScope(env, {
      testId: null,
      topic: { id: topic.id, name: topic.name, description: topic.description },
      subtopic: sub ? { id: sub.id, name: sub.name, description: sub.description } : null,
    }, v.body);
    if (row.scope_check !== "overridden") {
      scopeStatus = scope.status;
      // Keep the report and question_terms in step with the edited text (the status is written below).
      if (scope.checked) await env.DB.batch(questionScopeStatements(env.DB, row.id, scope.checked, scope.version ?? 1));
    }
    if (scope.status === "fail" && row.scope_check !== "overridden") flags.add("scope_fail");
    const near = nearest(v.body.prompt, await dedupPool(env.DB, row.topic_id, row.id));
    if (near && near.similarity >= DUPLICATE_THRESHOLD) flags.add("duplicate");
    else if (near && near.similarity >= SIMILAR_THRESHOLD) flags.add("near_duplicate");
    if (row.est_difficulty !== null && Math.abs(row.est_difficulty - row.difficulty) < 2) flags.delete("level_mismatch");
    sig = minhash(shingles(v.body.prompt));
  }
  await env.DB.prepare("UPDATE questions SET flags_json = ?, scope_check = ?, minhash = COALESCE(?, minhash), updated_at = ? WHERE id = ?")
    .bind(JSON.stringify([...flags]), scopeStatus, sig ? JSON.stringify(sig) : null, nowIso(), row.id).run();
  const fresh = await env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(row.id).first<BankQuestionRow>();
  return { question: presentBankQuestion(fresh!), problem };
}
