import type { Env } from "../env";
import { calibrate, calibratorRuntime, CALIBRATOR_PROMPT_VERSION, type CalibrationOutcome } from "../agents/calibrator";
import { gradeAnswer } from "../agents/grader";
import { generateQuestionsWithSelfCheck } from "../agents/generator";
import { autoGrade } from "../engine/autograde";
import {
  engineDecision, resolveDecision, servedEnvelope, type CalibratorState, type ResolvedTarget, type Surprise,
} from "../engine/calibrate";
import { present } from "../engine/present";
import { draw, newSeed, rngFor } from "../engine/rng";
import { firstTarget, usableTypes, type AskedItem, type Target, type TopicPlan } from "../engine/select";
import { splitBody } from "../lib/questions";
import { bankScopeFilter, graderScope, liveScope, questionScopeStatements } from "./scope";
import {
  AUTO_GRADED, type EndKind, type EndReason, type ItemRow, type QuestionRow, type QuestionType, type SessionRow, type TestRow,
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

// ---- Exposure-controlled selection (requirements §5.4, architecture §5) -------------------------------------

export type ServedTier = "T1" | "T2" | "T3" | "T4" | "live";

export interface Served {
  question: QuestionRow;
  tier: ServedTier;
  /** Set when the pick had to leave the target type: "type" (another allowed type). */
  widened: "type" | null;
}

interface Candidate extends QuestionRow {
  e_cohort: number;
  e_team: number;
  e_all: number;
}

/** Thrown when the per-person unique exposure index rejects an item (two sessions picked the same question). */
class ExposureConflict extends Error {}

const windowStart = (test: TestRow) => new Date(Date.now() - (test.exposure_window_days ?? 90) * 86_400_000).toISOString();

/**
 * Active bank questions this person has never seen, in the topic, of one type, at one of `difficulties`,
 * with their exposure counts in the test's window for the session's cohort, team and everyone.
 */
/** The scope filter (FR-47) per session context and topic, computed once per request. */
const scopeFilters = new WeakMap<SessionCtx, Map<string, Promise<{ sql: string; binds: unknown[] }>>>();
function scopeFilterFor(env: Env, ctx: SessionCtx, topicId: string) {
  let byTopic = scopeFilters.get(ctx);
  if (!byTopic) scopeFilters.set(ctx, (byTopic = new Map()));
  let f = byTopic.get(topicId);
  if (!f) byTopic.set(topicId, (f = bankScopeFilter(env, ctx.test, topicId)));
  return f;
}

/** How many candidates are ranked in code; the SQL ordering mirrors rankCandidates so the best are inside it. */
const CANDIDATE_LIMIT = 300;

async function candidates(
  env: Env, ctx: SessionCtx, topicId: string, type: QuestionType, difficulties: number[], exclude: Set<string>,
  target: { difficulty: number; subtopicId: string | null }, softCap: number,
) {
  if (!difficulties.length) return [];
  const db = env.DB;
  const s = ctx.session;
  const plan = ctx.plans.find((p) => p.topicId === topicId);
  const where = [
    "q.topic_id = ?", "q.status = 'active'", "q.type = ?", `q.difficulty IN (${difficulties.map(() => "?").join(",")})`,
    "(q.rest_until IS NULL OR q.rest_until <= ?)",
    "NOT EXISTS (SELECT 1 FROM exposures x WHERE x.person_id = ? AND x.question_id = q.id)",
    "q.id NOT IN (SELECT question_id FROM session_items WHERE session_id = ? AND question_id IS NOT NULL)",
  ];
  const binds: unknown[] = [topicId, type, ...difficulties, nowIso(), s.person_id, s.id];
  if (plan?.subtopicIds.length) {
    where.push(`(q.subtopic_id IS NULL OR q.subtopic_id IN (${plan.subtopicIds.map(() => "?").join(",")}))`);
    binds.push(...plan.subtopicIds);
  }
  if (exclude.size) {
    where.push(`q.id NOT IN (${[...exclude].map(() => "?").join(",")})`);
    binds.push(...exclude);
  }
  // FR-47: only questions whose terms fit the session's effective scope.
  const scoped = await scopeFilterFor(env, ctx, topicId);
  where.push(scoped.sql);
  binds.push(...scoped.binds);
  const since = windowStart(ctx.test);
  const cap = Math.max(1, softCap);
  // Order by rankCandidates' tier, then its cost without the jitter, before the limit: a large bank must not
  // hide its least-exposed questions behind the first ids (architecture §5.3).
  const { results } = await db.prepare(
    `SELECT * FROM (
       SELECT q.*,
         (SELECT COUNT(*) FROM exposures e WHERE e.question_id = q.id AND e.exposed_at >= ? AND e.cohort_id = ?) AS e_cohort,
         (SELECT COUNT(*) FROM exposures e WHERE e.question_id = q.id AND e.exposed_at >= ? AND e.team_id = ?) AS e_team,
         (SELECT COUNT(*) FROM exposures e WHERE e.question_id = q.id AND e.exposed_at >= ?) AS e_all
       FROM questions q WHERE ${where.join(" AND ")}
     ) ORDER BY (e_cohort >= ? OR e_team >= ?), (difficulty != ?),
       0.5 * (COALESCE(subtopic_id, '') != COALESCE(?, '')) + MIN(e_cohort, ?) * 1.0 / ? + MIN(e_team, ?) * 1.0 / ?
         + 0.2 * MIN(e_all / 40.0, 1.0),
       id
     LIMIT ${CANDIDATE_LIMIT}`,
  ).bind(since, s.cohort_id, since, s.team_id, since, ...binds, cap, cap, target.difficulty, target.subtopicId, cap, cap, cap, cap).all<Candidate>();
  return results;
}

/**
 * Pick from candidates by tier, then cost (architecture §5.3). Difficulty comes first, then exposure; every
 * exposure term is capped, so exposure never outweighs difficulty. A missing cohort or team counts as 0.
 */
export function rankCandidates<C extends { id: string; difficulty: number; subtopic_id: string | null; e_cohort: number; e_team: number; e_all: number }>(
  list: C[], target: { difficulty: number; subtopicId: string | null }, softCap: number, jitter: (id: string) => number,
): { pick: C; tier: Exclude<ServedTier, "live">; cost: number } | null {
  let best: { pick: C; tier: Exclude<ServedTier, "live">; cost: number; rank: number } | null = null;
  const cap = Math.max(1, softCap);
  for (const q of list) {
    const under = q.e_cohort < cap && q.e_team < cap;
    const exact = q.difficulty === target.difficulty;
    const tier = under ? (exact ? "T1" : "T2") : exact ? "T3" : "T4";
    const rank = Number(tier[1]);
    const cost =
      0.5 * (q.subtopic_id !== target.subtopicId ? 1 : 0) + Math.min(q.e_cohort, cap) / cap + Math.min(q.e_team, cap) / cap +
      0.2 * Math.min(q.e_all / 40, 1) + 0.3 * jitter(q.id);
    if (!best || rank < best.rank || (rank === best.rank && cost < best.cost)) best = { pick: q, tier, cost, rank };
  }
  return best && { pick: best.pick, tier: best.tier, cost: best.cost };
}

async function pickTiered(env: Env, ctx: SessionCtx, target: Target, type: QuestionType, difficulties: number[], exclude: Set<string>, seq: number) {
  const want = { difficulty: target.difficulty, subtopicId: target.subtopicId };
  const softCap = ctx.test.exposure_soft_cap ?? 3;
  const list = await candidates(env, ctx, target.topicId, type, difficulties, exclude, want, softCap);
  const seed = ctx.session.seed ?? ctx.session.id;
  return rankCandidates(list, want, softCap,
    (id) => draw(seed, `exposure:${id}`, seq));
}

/**
 * The served question for a final target. The test never stalls (FR-57): the target type's tiers T1–T4
 * inside the envelope, then the other allowed types, then (hybrid, ai_only) a freshly written question.
 * Nothing outside the envelope is served (REQUIREMENTS §5.4). null means the topic is exhausted.
 */
async function serveTarget(
  env: Env, ctx: SessionCtx, target: Target, envelope: number[], exclude: Set<string>, seq: number, strict = false,
): Promise<Served | null> {
  const mode = ctx.test.source_mode;
  if (strict) {
    // A choice that differs from the engine's (a surprise, or the agent's own) is served as chosen (G7: from the
    // bank, or written fresh where the mode allows) or not at all; the engine's target is tried next.
    const hit = mode === "ai_only" ? null : await pickTiered(env, ctx, target, target.type, envelope, exclude, seq);
    if (hit) return { question: hit.pick, tier: hit.tier, widened: null };
    if (mode === "bank_only") return null;
    const q = await generateLive(env, ctx, target).catch((e) => (console.error("live generation failed", e), null));
    return q && { question: q, tier: "live", widened: null };
  }
  const types = usableTypes(parseJson<QuestionType[]>(ctx.test.question_types_json, []), remainingMs(ctx.session)).filter((t) => t !== target.type);
  if (mode !== "ai_only") {
    const hit = await pickTiered(env, ctx, target, target.type, envelope, exclude, seq);
    if (hit) return { question: hit.pick, tier: hit.tier, widened: null };
    for (const type of types) {
      const other = await pickTiered(env, ctx, target, type, envelope, exclude, seq);
      if (other) return { question: other.pick, tier: other.tier, widened: "type" };
    }
  }
  if (mode !== "bank_only") {
    try {
      const q = await generateLive(env, ctx, target);
      if (q) return { question: q, tier: "live", widened: null };
    } catch (e) {
      console.error("live generation failed", e);
    }
  }
  // No wider search (REQUIREMENTS §5.4): every served item stays inside the guardrail envelope, so the topic is
  // exhausted here.
  return null;
}

type ItemFields = Omit<ItemRow, "id" | "session_id" | "seq" | "status" | "response_json" | "score" | "feedback" | "confidence" | "graded_by" | "presented_at" | "answered_at" | "graded_at" | "scoring_weight">;

/** Open a primary item and record the exposure in one batch; the unique index enforces "never twice per person". */
async function insertPrimary(db: D1Database, ctx: SessionCtx, q: QuestionRow, fields: ItemFields): Promise<{ item: ItemRow; created: boolean }> {
  const id = newId("it");
  const s = ctx.session;
  try {
    await db.batch([
      db.prepare(
        `INSERT INTO session_items (id, session_id, seq, question_id, parent_item_id, topic_id, subtopic_id, type, difficulty, focus,
           prompt, content_json, answer_key_json, status)
         VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM session_items WHERE session_id = ?), ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'presented')`,
      ).bind(id, s.id, s.id, q.id, fields.topic_id, fields.subtopic_id, fields.type, fields.difficulty, fields.focus, fields.prompt,
        fields.content_json, fields.answer_key_json),
      db.prepare(
        "INSERT INTO exposures (question_id, person_id, session_id, item_id, test_id, cohort_id, team_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).bind(q.id, s.person_id, s.id, id, s.test_id, s.cohort_id, s.team_id),
      db.prepare("UPDATE questions SET times_used = times_used + 1 WHERE id = ?").bind(q.id),
    ]);
  } catch (e) {
    // NFR-6: another request already opened an item — return that one.
    const open = await db.prepare("SELECT * FROM session_items WHERE session_id = ? AND status = 'presented'").bind(s.id).first<ItemRow>();
    if (open) return { item: open, created: false };
    if (/exposures/i.test(e instanceof Error ? e.message : String(e))) throw new ExposureConflict(q.id);
    throw e;
  }
  return { item: (await db.prepare("SELECT * FROM session_items WHERE id = ?").bind(id).first<ItemRow>())!, created: true };
}

/** Make sure the session has a seed (sessions started before seeds existed get one now). */
async function ensureSeed(db: D1Database, s: SessionRow): Promise<string> {
  if (s.seed) return s.seed;
  await db.prepare("UPDATE sessions SET seed = ? WHERE id = ? AND seed IS NULL").bind(newSeed(), s.id).run();
  const row = await db.prepare("SELECT seed FROM sessions WHERE id = ?").bind(s.id).first<{ seed: string }>();
  s.seed = row!.seed;
  return s.seed;
}

export type NextResult = { item: ItemRow } | { end: EndReason };

interface PlannedTarget {
  target: ResolvedTarget;
  /** Serve exactly (no widening, no live authoring) because a fallback plan follows. */
  strict?: boolean;
  envelope: number[];
  outcome: CalibrationOutcome | null;
  fallbackReason: string | null;
}

/** Pick and open the next item (FR-16..18, FR-56..63), or report why the session must end. */
export async function openNextItem(env: Env, ctx: SessionCtx, items: ItemRow[]): Promise<NextResult> {
  const open = items.find((i) => i.status === "presented");
  if (open) return { item: open };
  const primary = items.filter((i) => i.parent_item_id === null && i.status !== "skipped");
  if (primary.length >= ctx.test.max_questions) return { end: "max_questions" };

  const seed = await ensureSeed(env.DB, ctx.session);
  const allowed = parseJson<QuestionType[]>(ctx.test.question_types_json, []);
  const exhausted = new Set<string>();
  const asked = asAsked(items);
  const seq = (items.reduce((m, i) => Math.max(m, i.seq), 0)) + 1;
  const { results: past } = await env.DB.prepare("SELECT surprise FROM calibration_decisions WHERE session_id = ? ORDER BY seq")
    .bind(ctx.session.id).all<{ surprise: Surprise | null }>();
  const runtime = calibratorRuntime(env, ctx.test);

  for (let i = 0; i <= ctx.plans.length; i++) {
    const state: CalibratorState = {
      seed, topics: ctx.plans, allowedTypes: allowed, startDifficulty: ctx.test.start_difficulty, asked,
      remainingMs: remainingMs(ctx.session), maxQuestions: ctx.test.max_questions, exhaustedTopics: exhausted,
      surpriseRate: ctx.test.surprise_rate ?? 0.15, pastSurprises: past.map((p) => p.surprise),
    };
    const plans: PlannedTarget[] = [];
    if (!primary.length) {
      const t = firstTarget(state, rngFor(seed, "first", 1));
      if (!t) break;
      plans.push({ target: { ...t, surprise: null }, envelope: servedEnvelope(null, { ...t, surprise: null }), outcome: null, fallbackReason: null });
    } else {
      const outcome = await calibrate(env, state, { runtime, sessionId: ctx.session.id });
      if (!outcome) break;
      const r = outcome.analysis.rec;
      const t = outcome.target;
      const strict = !!t.surprise || t.topicId !== r.topicId || t.subtopicId !== r.subtopicId || t.type !== r.type || t.difficulty !== r.difficulty;
      plans.push({ target: outcome.target, envelope: servedEnvelope(outcome.analysis, outcome.target), outcome, fallbackReason: outcome.fallbackReason, strict });
      // G7: a surprise or agent choice with no question to serve falls back to the engine's recommendation.
      if (strict) {
        const rec = resolveDecision(outcome.analysis, engineDecision(outcome.analysis, "Engine recommendation (nothing to serve for the Calibrator's choice)."));
        plans.push({ target: rec, envelope: servedEnvelope(outcome.analysis, rec), outcome, fallbackReason: "guardrail:G7" });
      }
    }

    for (const plan of plans) {
      const exclude = new Set<string>();
      for (let attempt = 0; attempt < 4; attempt++) {
        const served = await serveTarget(env, ctx, plan.target, plan.envelope, exclude, seq, plan.strict);
        if (!served) break;
        const q = served.question;
        const shown = present(q.type, JSON.parse(q.content_json), JSON.parse(q.answer_key_json), rngFor(seed, "present", seq));
        let res: { item: ItemRow; created: boolean };
        try {
          res = await insertPrimary(env.DB, ctx, q, {
            question_id: q.id, parent_item_id: null, topic_id: q.topic_id, subtopic_id: q.subtopic_id, type: q.type,
            difficulty: q.difficulty, focus: q.focus, prompt: q.prompt,
            content_json: JSON.stringify(shown.content), answer_key_json: JSON.stringify(shown.key),
          });
        } catch (e) {
          if (e instanceof ExposureConflict) {
            exclude.add(q.id); // another session of this person took it: select again without it
            continue;
          }
          throw e;
        }
        if (res.created) await logDecision(env.DB, ctx.session.id, res.item, plan, served, primary.length === 0);
        return { item: res.item };
      }
    }
    exhausted.add(plans[0]!.target.topicId);
  }
  return { end: "exhausted" };
}

/** One calibration_decisions row per primary item (architecture §4.9). */
async function logDecision(db: D1Database, sessionId: string, item: ItemRow, plan: PlannedTarget, served: Served, first: boolean) {
  const o = plan.outcome;
  const a = o?.analysis;
  const t = plan.target;
  const usedAgent = o?.source === "agent" && !plan.fallbackReason;
  const reason = [
    first ? "Random first question." : plan.fallbackReason === "guardrail:G7" ? "Engine recommendation: nothing to serve for the Calibrator's choice." : o?.decision.reason ?? "",
    served.widened === "type" ? `No unseen ${t.type} question at this level; served ${served.question.type}.` : "",
    served.tier === "live" ? "Written for this session." : "",
  ].filter(Boolean).join(" ");
  try {
    await db.prepare(
      `INSERT OR REPLACE INTO calibration_decisions (session_id, seq, item_id, source, state_json, rec_json, envelope_json, agent_json, target_json,
         surprise, reason, fallback_reason, violations_json, rng_json, served_question_id, served_difficulty, served_tier, model, prompt_version, latency_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      sessionId, item.seq, item.id, first ? "random" : usedAgent ? "agent" : "engine",
      JSON.stringify(a ? { n: a.n, slots_left: a.slotsLeft, topics: a.stats } : { n: 1 }),
      a ? JSON.stringify({ ...a.rec, rec_d: a.recD }) : null,
      JSON.stringify({ served: plan.envelope }),
      o?.agent ? JSON.stringify(o.agent) : null,
      JSON.stringify({ topic_id: t.topicId, subtopic_id: t.subtopicId, type: t.type, difficulty: t.difficulty }),
      plan.fallbackReason === "guardrail:G7" ? null : t.surprise,
      reason || null,
      plan.fallbackReason,
      o?.violations.length ? JSON.stringify(o.violations) : null,
      JSON.stringify({ surprise_draw: a?.tokenDraw ?? null, token: a?.token ?? false }),
      served.question.id, served.question.difficulty, served.tier,
      o?.model ?? null, o?.source === "agent" || o?.model ? CALIBRATOR_PROMPT_VERSION : null, o?.latencyMs ?? null,
    ).run();
  } catch (e) {
    console.error("could not log the calibration decision", e);
  }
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
  await recordActivity(env.DB, ctx.session, at);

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

/** A person counts as away at time-up when nothing came from them (answer, heartbeat or event) in the last 2 minutes before the deadline. */
export const ACTIVITY_WINDOW_MS = 2 * 60_000;

/** Note that the person is here (an answer, a heartbeat or an integrity event). */
export async function recordActivity(db: D1Database, session: SessionRow, at = nowIso()) {
  await db.prepare("UPDATE sessions SET last_activity_at = ? WHERE id = ? AND status = 'in_progress'").bind(at, session.id).run();
  session.last_activity_at = at;
}

/** True when the time ran out after the person walked away (closed the page or went idle). */
export function walkedAway(s: Pick<SessionRow, "deadline_at" | "last_activity_at" | "started_at">): boolean {
  if (!s.deadline_at) return false;
  const last = s.last_activity_at ?? s.started_at;
  if (!last) return true;
  return Date.parse(last) < Date.parse(s.deadline_at) - ACTIVITY_WINDOW_MS;
}

/** How a session ends, and who may see its score (DECISIONS "Ending a test early, walking away, retakes"). */
export function endKindFor(reason: EndReason, s: Pick<SessionRow, "deadline_at" | "last_activity_at" | "started_at">) {
  let kind: EndKind;
  if (reason === "finished_early") kind = "ended_early";
  else if (reason === "time_up") kind = walkedAway(s) ? "left_without_finishing" : "time_up";
  else kind = "completed";
  const visibility = kind === "ended_early" ? "none" : kind === "left_without_finishing" ? "staff" : "default";
  return { kind, visibility } as const;
}

/** Whether a session gets a 0–10 score at all: a test ended early with "End test" never does. */
export const isScored = (s: Pick<SessionRow, "end_kind">) => s.end_kind !== "ended_early";

/** Close an in-progress session and start the evaluation workflow. Idempotent. */
export async function endSession(env: Env, session: SessionRow, reason: EndReason): Promise<boolean> {
  const at = nowIso();
  const fresh = await env.DB.prepare("SELECT last_activity_at FROM sessions WHERE id = ?").bind(session.id).first<{ last_activity_at: string | null }>();
  const { kind, visibility } = endKindFor(reason, { ...session, last_activity_at: fresh?.last_activity_at ?? session.last_activity_at });
  const [res] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE sessions SET status = 'completed', ended_at = ?1, end_reason = ?2, end_kind = ?3, score_visibility = ?4,
         ended_item_id = (SELECT id FROM session_items WHERE session_id = ?5 ORDER BY (status = 'presented') DESC, seq DESC LIMIT 1)
       WHERE id = ?5 AND status = 'in_progress'`,
    ).bind(at, reason, kind, visibility, session.id),
    env.DB.prepare("UPDATE session_items SET status = 'skipped' WHERE session_id = ? AND status = 'presented'").bind(session.id),
  ]);
  if (!res!.meta.changes) return false;
  Object.assign(session, { status: "completed", ended_at: at, end_reason: reason, end_kind: kind, score_visibility: visibility });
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
