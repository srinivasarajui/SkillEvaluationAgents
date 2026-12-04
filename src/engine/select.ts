import type { QuestionType } from "../lib/types";
import { estimateAbility, type Observation } from "./ability";

export const TYPE_WEIGHTS: Record<QuestionType, number> = {
  mcq_single: 3,
  text: 3,
  mcq_multi: 2,
  coding: 1.5,
  matching: 1,
  ordering: 1,
};

export const CODING_MIN_REMAINING_MS = 8 * 60_000;

export interface TopicPlan {
  topicId: string;
  weight: number;
  /** Allowed sub-topic ids (empty = topic has none). */
  subtopicIds: string[];
}

export interface AskedItem {
  topicId: string;
  subtopicId: string | null;
  type: QuestionType;
  difficulty: number;
  isFollowup: boolean;
  /** null while ungraded — ungraded items count for coverage but not for ability. */
  score: number | null;
}

export interface Target {
  topicId: string;
  subtopicId: string | null;
  difficulty: number;
  type: QuestionType;
}

export interface SelectInput {
  topics: TopicPlan[];
  allowedTypes: QuestionType[];
  startDifficulty: number;
  asked: AskedItem[];
  remainingMs: number;
  /** Topic ids that cannot supply more questions. */
  exhaustedTopics?: Set<string>;
  random?: () => number;
}

export function observationsFor(asked: AskedItem[], topicId: string): Observation[] {
  return asked
    .filter((a) => a.topicId === topicId && a.score !== null)
    .map((a) => ({ difficulty: a.difficulty, score: a.score!, weight: a.isFollowup ? 0.5 : 1 }));
}

/** Choose topic, sub-topic, difficulty and type for the next item (requirements §5.1). */
export function selectNext(input: SelectInput): Target | null {
  const rnd = input.random ?? Math.random;
  const primary = input.asked.filter((a) => !a.isFollowup);
  const candidates = input.topics.filter((t) => !input.exhaustedTopics?.has(t.topicId));
  if (!candidates.length) return null;

  // 1. Topic: lowest (asked + 1) / weight; ties keep configured order.
  let topic = candidates[0]!;
  let best = Infinity;
  for (const t of candidates) {
    const v = (primary.filter((a) => a.topicId === t.topicId).length + 1) / t.weight;
    if (v < best - 1e-9) {
      best = v;
      topic = t;
    }
  }

  // 2. Sub-topic: least covered, random tie-break.
  let subtopicId: string | null = null;
  if (topic.subtopicIds.length) {
    const counts = topic.subtopicIds.map((id) => ({ id, n: primary.filter((a) => a.subtopicId === id).length }));
    const min = Math.min(...counts.map((c) => c.n));
    const pool = counts.filter((c) => c.n === min);
    subtopicId = pool[Math.floor(rnd() * pool.length)]!.id;
  }

  // 3. Difficulty: start level, then just above the current estimate.
  const obs = observationsFor(input.asked, topic.topicId);
  const difficulty = obs.length
    ? Math.min(5, Math.max(1, Math.round(estimateAbility(obs, input.startDifficulty).theta + 0.3)))
    : input.startDifficulty;

  // 4. Type: lowest uses / weight among allowed types (coding needs enough time left).
  let types = input.allowedTypes.filter((t) => t !== "coding" || input.remainingMs >= CODING_MIN_REMAINING_MS);
  if (!types.length) types = input.allowedTypes.filter((t) => t !== "coding");
  if (!types.length) return null;
  let type = types[0]!;
  let bestT = Infinity;
  for (const t of types) {
    const v = primary.filter((a) => a.type === t).length / TYPE_WEIGHTS[t];
    if (v < bestT - 1e-9) {
      bestT = v;
      type = t;
    }
  }

  return { topicId: topic.topicId, subtopicId, difficulty, type };
}

// ---- v0.3 engine: per-topic recommendation and the random first item (architecture §4.1, §4.2) -------------

export const clampDifficulty = (d: number) => Math.min(5, Math.max(1, Math.round(d)));

/** Coding needs at least 8 minutes left; if nothing else is allowed, coding is dropped rather than served. */
export function usableTypes(allowed: QuestionType[], remaining: number): QuestionType[] {
  const types = allowed.filter((t) => t !== "coding" || remaining >= CODING_MIN_REMAINING_MS);
  return types.length ? types : allowed.filter((t) => t !== "coding");
}

/** rec_d for every topic: the start difficulty before any scored item, then round(θ + 0.3), clamped to 1–5. */
export function recommendedDifficulties(topics: TopicPlan[], asked: AskedItem[], start: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of topics) {
    const obs = observationsFor(asked, t.topicId);
    out[t.topicId] = obs.length ? clampDifficulty(estimateAbility(obs, start).theta + 0.3) : start;
  }
  return out;
}

/** Weighted pick; items with weight ≤ 0 are never chosen unless every weight is 0. */
export function weightedPick<T>(items: T[], weight: (x: T) => number, rnd: () => number): T {
  const total = items.reduce((a, x) => a + Math.max(0, weight(x)), 0);
  if (total <= 0) return items[Math.floor(rnd() * items.length)]!;
  let r = rnd() * total;
  for (const x of items) {
    r -= Math.max(0, weight(x));
    if (r < 0) return x;
  }
  return items[items.length - 1]!;
}

/** The random first item (FR-59): weighted topic, uniform sub-topic, weighted type, start + δ with δ ∈ {−1, 0, +1} at {0.25, 0.5, 0.25}. */
export function firstTarget(input: Omit<SelectInput, "asked" | "random">, rnd: () => number): Target | null {
  const candidates = input.topics.filter((t) => !input.exhaustedTopics?.has(t.topicId));
  if (!candidates.length) return null;
  const types = usableTypes(input.allowedTypes, input.remainingMs);
  if (!types.length) return null;
  const topic = weightedPick(candidates, (t) => t.weight, rnd);
  const subtopicId = topic.subtopicIds.length ? topic.subtopicIds[Math.floor(rnd() * topic.subtopicIds.length)]! : null;
  const type = weightedPick(types, (t) => TYPE_WEIGHTS[t], rnd);
  const r = rnd();
  const delta = r < 0.25 ? -1 : r < 0.75 ? 0 : 1;
  return { topicId: topic.topicId, subtopicId, type, difficulty: clampDifficulty(input.startDifficulty + delta) };
}
