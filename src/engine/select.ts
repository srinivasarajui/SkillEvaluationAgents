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
