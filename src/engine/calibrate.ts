/**
 * The code half of the Calibrator (requirements §5.2, architecture §4.5–4.8): the engine's
 * recommendation, the guardrails G1–G6 (G7, supply, is checked by the session service against the bank),
 * the seeded surprise budget and the deterministic code decision that the mock and the "off" runtime use.
 * Pure functions: the same state and seed always give the same answer.
 */
import type { QuestionType } from "../lib/types";
import { estimateAbility } from "./ability";
import { draw, rngFor } from "./rng";
import {
  observationsFor, recommendedDifficulties, selectNext, TYPE_WEIGHTS, usableTypes, type AskedItem, type Target, type TopicPlan,
} from "./select";

export type Surprise = "harder" | "easier";

/** Default seconds per item, by type (architecture §4.5). */
export const MEDIAN_ITEM_SECONDS: Record<QuestionType, number> = {
  mcq_single: 60, mcq_multi: 75, matching: 90, ordering: 90, text: 240, coding: 600,
};

/** Highest surprise rate a test may set; the database also enforces it. */
export const MAX_SURPRISE_RATE = 0.2;
/** First primary item (1-based) that can be a surprise. */
export const FIRST_SURPRISE_ITEM = 5;
/** Largest standard error (θ scale) at which a 2-level surprise is allowed. */
export const TWO_STEP_MAX_SE = 0.6;

export interface CalibratorState {
  seed: string;
  topics: TopicPlan[];
  allowedTypes: QuestionType[];
  startDifficulty: number;
  /** Every non-skipped item so far, in order (follow-ups included). */
  asked: AskedItem[];
  remainingMs: number;
  maxQuestions: number;
  exhaustedTopics: Set<string>;
  /** Per-test rate of seeded surprise tokens (0–0.2). */
  surpriseRate: number;
  /** Surprise kind of each earlier primary item, oldest first (null = none). */
  pastSurprises: (Surprise | null)[];
}

export interface TopicStat {
  topicId: string;
  weight: number;
  asked: number;
  theta: number | null;
  se: number | null;
  recD: number;
  prevD: number;
}

export interface Analysis {
  /** Primary items including the one being chosen. */
  n: number;
  rec: Target;
  recD: Record<string, number>;
  stats: Record<string, TopicStat>;
  slotsLeft: number;
  unassessed: string[];
  token: boolean;
  tokenDraw: number | null;
  surpriseCap: number;
  surprisesUsed: number;
  lastWasSurprise: boolean;
}

/** What the Calibrator (code or agent) proposes: difficulty is relative to rec_d of the chosen topic. */
export interface Decision {
  topicId: string;
  subtopicId: string | null;
  type: QuestionType;
  rel: number;
  surprise: Surprise | null;
  reason: string;
}

export interface ResolvedTarget extends Target {
  surprise: Surprise | null;
}

export const surpriseCap = (n: number) => (n < FIRST_SURPRISE_ITEM ? 0 : Math.max(1, Math.floor(0.2 * n)));

const primaryOf = (asked: AskedItem[]) => asked.filter((a) => !a.isFollowup);

/** min(question cap − asked, floor(seconds left / median item seconds)). */
export function slotsLeft(s: CalibratorState): number {
  const types = s.allowedTypes.length ? s.allowedTypes : (["mcq_single"] as QuestionType[]);
  const wsum = types.reduce((a, t) => a + TYPE_WEIGHTS[t], 0);
  const median = types.reduce((a, t) => a + MEDIAN_ITEM_SECONDS[t] * TYPE_WEIGHTS[t], 0) / wsum;
  return Math.max(0, Math.min(s.maxQuestions - primaryOf(s.asked).length, Math.floor(Math.max(0, s.remainingMs) / 1000 / median)));
}

/** The engine's recommendation and everything the guardrails need, from the true current state. */
export function analyse(s: CalibratorState): Analysis | null {
  const primary = primaryOf(s.asked);
  const n = primary.length + 1;
  const recD = recommendedDifficulties(s.topics, s.asked, s.startDifficulty);
  const stats: Record<string, TopicStat> = {};
  for (const t of s.topics) {
    const obs = observationsFor(s.asked, t.topicId);
    const est = obs.length ? estimateAbility(obs, s.startDifficulty) : null;
    const mine = primary.filter((a) => a.topicId === t.topicId);
    stats[t.topicId] = {
      topicId: t.topicId,
      weight: t.weight,
      asked: mine.length,
      theta: est?.theta ?? null,
      se: est?.stdError ?? null,
      recD: recD[t.topicId]!,
      prevD: mine.length ? mine[mine.length - 1]!.difficulty : s.startDifficulty,
    };
  }
  const slots = slotsLeft(s);
  const open = s.topics.filter((t) => !s.exhaustedTopics.has(t.topicId));
  const unassessed = open.filter((t) => stats[t.topicId]!.asked === 0).map((t) => t.topicId);
  const base = { topics: s.topics, allowedTypes: s.allowedTypes, startDifficulty: s.startDifficulty, asked: s.asked, remainingMs: s.remainingMs };
  let rec = selectNext({ ...base, exhaustedTopics: s.exhaustedTopics, random: rngFor(s.seed, "select", n) });
  if (!rec) return null;
  // G1's last rule: when the slots left only just cover the unassessed topics, the engine must choose one of them.
  if (unassessed.length && slots <= unassessed.length && !unassessed.includes(rec.topicId)) {
    const others = new Set(s.topics.map((t) => t.topicId).filter((id) => !unassessed.includes(id)));
    rec = selectNext({ ...base, exhaustedTopics: others, random: rngFor(s.seed, "select", n) }) ?? rec;
  }
  const used = s.pastSurprises.filter(Boolean).length;
  const tokenDraw = n >= FIRST_SURPRISE_ITEM ? draw(s.seed, "surprise", n) : null;
  return {
    n,
    rec,
    recD,
    stats,
    slotsLeft: slots,
    unassessed,
    token: tokenDraw !== null && tokenDraw < s.surpriseRate,
    tokenDraw,
    surpriseCap: surpriseCap(n),
    surprisesUsed: used,
    lastWasSurprise: !!s.pastSurprises[s.pastSurprises.length - 1],
  };
}

export const resolveDecision = (a: Analysis, d: Decision): ResolvedTarget => ({
  topicId: d.topicId,
  subtopicId: d.subtopicId,
  type: d.type,
  difficulty: (a.recD[d.topicId] ?? a.rec.difficulty) + d.rel,
  surprise: d.surprise,
});

/** G5 for one difficulty: distance from the chosen topic's rec_d, by surprise kind. */
function g5ok(a: Analysis, topicId: string, d: number, surprise: Surprise | null): boolean {
  const st = a.stats[topicId];
  if (!st) return false;
  const diff = d - st.recD;
  if (Math.abs(diff) === 2 && !(st.se !== null && st.se <= TWO_STEP_MAX_SE)) return false;
  if (surprise === "harder") return diff === 1 || diff === 2;
  if (surprise === "easier") return diff === -1 || diff === -2;
  return Math.abs(diff) <= 1;
}

/** Guardrails G1–G6 for a resolved target; returns the codes of the rules it breaks (empty = valid). */
export function checkGuardrails(s: CalibratorState, a: Analysis, t: ResolvedTarget): string[] {
  const v: string[] = [];
  const plan = s.topics.find((p) => p.topicId === t.topicId);
  const st = a.stats[t.topicId];
  const primary = primaryOf(s.asked);
  // G1 – topic
  if (!plan || !st || s.exhaustedTopics.has(t.topicId)) v.push("G1");
  else {
    const wsum = s.topics.reduce((x, p) => x + p.weight, 0);
    const share = (plan.weight / wsum) * a.n;
    if (st.asked + 1 > Math.floor(share) + 1) v.push("G1");
    else if (a.unassessed.length && a.slotsLeft <= a.unassessed.length && !a.unassessed.includes(t.topicId)) v.push("G1");
  }
  // G2 – sub-topic
  if (plan) {
    if (plan.subtopicIds.length) {
      if (!t.subtopicId || !plan.subtopicIds.includes(t.subtopicId)) v.push("G2");
      else {
        const counts = plan.subtopicIds.map((id) => primary.filter((x) => x.subtopicId === id).length);
        const mine = primary.filter((x) => x.subtopicId === t.subtopicId).length;
        if (mine > Math.min(...counts) + 1) v.push("G2");
      }
    } else if (t.subtopicId) v.push("G2");
  }
  // G3 – type
  const types = usableTypes(s.allowedTypes, s.remainingMs);
  if (!types.includes(t.type)) v.push("G3");
  else {
    const wsum = types.reduce((x, k) => x + TYPE_WEIGHTS[k], 0);
    const target = (TYPE_WEIGHTS[t.type] / wsum) * a.n;
    if (primary.filter((x) => x.type === t.type).length + 1 > Math.floor(target) + 1) v.push("G3");
  }
  // G4 – difficulty step
  if (!Number.isInteger(t.difficulty) || t.difficulty < 1 || t.difficulty > 5 || (st && Math.abs(t.difficulty - st.prevD) > 2)) v.push("G4");
  // G5 – distance from the recommendation
  if (!g5ok(a, t.topicId, t.difficulty, t.surprise)) v.push("G5");
  // G6 – surprise budget
  if (t.surprise && (!a.token || a.lastWasSurprise || a.surprisesUsed + 1 > a.surpriseCap)) v.push("G6");
  return v;
}

/** Difficulties the served question may have for a target (architecture §5.2); the exact target first. */
export function servedEnvelope(a: Analysis | null, t: ResolvedTarget): number[] {
  const out: number[] = [];
  for (const d of [t.difficulty, t.difficulty - 1, t.difficulty + 1]) {
    if (d < 1 || d > 5) continue;
    if (a) {
      const st = a.stats[t.topicId];
      if (!st || Math.abs(d - st.prevD) > 2 || !g5ok(a, t.topicId, d, t.surprise)) continue;
    }
    out.push(d);
  }
  return out;
}

/** The engine's own target as a decision (rel 0, no surprise). */
export const engineDecision = (a: Analysis, reason = "Engine recommendation."): Decision => ({
  topicId: a.rec.topicId,
  subtopicId: a.rec.subtopicId,
  type: a.rec.type,
  rel: a.rec.difficulty - (a.recD[a.rec.topicId] ?? a.rec.difficulty),
  surprise: null,
  reason,
});

/**
 * The deterministic code Calibrator, also the mock agent's answer: the engine's target, plus a seeded
 * surprise when a token is granted and one passes the guardrails.
 */
export function codeDecision(s: CalibratorState, a: Analysis): Decision {
  const base = engineDecision(a);
  if (!a.token || a.lastWasSurprise || a.surprisesUsed + 1 > a.surpriseCap) return base;
  const kind: Surprise = draw(s.seed, "surprise-kind", a.n) < 0.5 ? "easier" : "harder";
  const other: Surprise = kind === "easier" ? "harder" : "easier";
  const big = draw(s.seed, "surprise-size", a.n) < 0.5;
  const tries: [Surprise, number][] = big ? [[kind, 2], [kind, 1], [other, 1]] : [[kind, 1], [other, 1]];
  for (const [k, size] of tries) {
    const d: Decision = { ...base, rel: base.rel + (k === "harder" ? size : -size), surprise: k, reason: `Seeded surprise: ${k} by ${size}.` };
    if (!checkGuardrails(s, a, resolveDecision(a, d)).length) return d;
  }
  return base;
}
