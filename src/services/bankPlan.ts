import { TYPE_WEIGHTS } from "../engine/select";
import type { QuestionType } from "../lib/types";

/**
 * Pure planning for question bank builds (ARCHITECTURE §8.2): how many questions of which level, type,
 * topic and sub-topic one build makes, and how they are grouped into batches. No I/O here.
 */

export const MAX_BUILD_QUESTIONS = 200;
export const MAX_BATCH = 5;
/** Workflows allow 1,024 steps; a build takes 2 + 3 per batch and stays at or below this. */
export const MAX_STEPS = 1000;
export const LEVELS = [1, 2, 3, 4, 5] as const;

export type Spread =
  | { mode: "range"; min: number; max: number }
  | { mode: "explicit"; counts: number[] }
  | { mode: "balanced"; center?: number }
  | { mode: "gaps"; cells?: GapFilter[] };

export interface GapFilter {
  topic_id: string;
  subtopic_id?: string | null;
  difficulty?: number;
  type?: QuestionType;
}

/** One place in the bank: a topic, optionally a sub-topic, and its share of the build. */
export interface ScopeCell {
  topic_id: string;
  subtopic_id: string | null;
  weight: number;
}

export interface PlanSlot {
  topic_id: string;
  subtopic_id: string | null;
  type: QuestionType;
  difficulty: number;
}

/**
 * Largest-remainder apportionment of `total` over `weights`. Ties go to the earlier index, so the result
 * is deterministic. Zero or negative weights get nothing.
 */
export function largestRemainder(weights: number[], total: number): number[] {
  const sum = weights.reduce((a, w) => a + Math.max(0, w), 0);
  if (total <= 0 || sum <= 0) return weights.map(() => 0);
  const quotas = weights.map((w) => (Math.max(0, w) / sum) * total);
  const out = quotas.map((q) => Math.floor(q));
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = quotas
    .map((q, i) => ({ i, r: q - Math.floor(q), w: weights[i]! }))
    .filter((x) => x.w > 0)
    .sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; left > 0 && order.length; k++, left--) out[order[k % order.length]!.i]! += 1;
  return out;
}

/** Counts per level 1–5 for a spread (gaps mode has no level counts of its own). */
export function levelCounts(spread: Spread, total: number, startDifficulty = 3): number[] {
  switch (spread.mode) {
    case "explicit":
      return LEVELS.map((_, i) => Math.max(0, Math.floor(spread.counts[i] ?? 0)));
    case "range": {
      const lo = Math.min(spread.min, spread.max);
      const hi = Math.max(spread.min, spread.max);
      return largestRemainder(LEVELS.map((l) => (l >= lo && l <= hi ? 1 : 0)), total);
    }
    case "balanced": {
      // Discretised normal around the start level, sigma 1 (10 at level 3 → 1/2/4/2/1).
      const c = spread.center ?? startDifficulty;
      return largestRemainder(LEVELS.map((l) => Math.exp(-((l - c) ** 2) / 2)), total);
    }
    case "gaps":
      return [0, 0, 0, 0, 0];
  }
}

export const typeWeight = (t: QuestionType) => TYPE_WEIGHTS[t] ?? 1;

/**
 * Spread level counts over scope cells × types. Each combination gets its share (cell weight × type weight)
 * by sequential apportionment, so small builds still reach every combination first (one each when the total
 * allows) and every combination gets a mix of levels.
 */
export function allocateSlots(cells: ScopeCell[], types: QuestionType[], counts: number[]): PlanSlot[] {
  const combos = cells.flatMap((c) => types.map((t) => ({ cell: c, type: t, w: Math.max(0, c.weight) * typeWeight(t) })));
  const total = counts.reduce((a, b) => a + b, 0);
  if (!combos.length || total <= 0) return [];
  const wsum = combos.reduce((a, c) => a + c.w, 0) || 1;
  const quota = combos.map((c) => (c.w / wsum) * total);
  const assigned = combos.map(() => 0);
  const perLevel = combos.map(() => [0, 0, 0, 0, 0]);
  // Interleave levels (round-robin) so early slots already cover the whole spread.
  const remaining = [...counts];
  const sequence: number[] = [];
  while (remaining.some((n) => n > 0)) {
    for (let l = 0; l < 5; l++) if (remaining[l]! > 0) { sequence.push(l + 1); remaining[l]! -= 1; }
  }
  const positive = combos.filter((c) => c.w > 0).length;
  const better = (a: number[], b: number[]) => {
    for (let k = 0; k < a.length; k++) {
      if (Math.abs(a[k]! - b[k]!) > 1e-9) return a[k]! > b[k]!;
    }
    return false;
  };
  const slots: PlanSlot[] = [];
  for (const level of sequence) {
    const empty = assigned.filter((a, i) => a === 0 && combos[i]!.w > 0).length;
    const force = total >= positive && empty > 0;
    let best = -1;
    let bestKey: number[] = [];
    for (let i = 0; i < combos.length; i++) {
      if (combos[i]!.w <= 0) continue;
      // Priority: reach every combination once (when the total allows), then the largest unmet share,
      // then the combination with the fewest of this level, then the earlier combination.
      const key = [force && assigned[i] === 0 ? 1 : 0, quota[i]! - assigned[i]!, -perLevel[i]![level - 1]!, -i];
      if (best < 0 || better(key, bestKey)) {
        best = i;
        bestKey = key;
      }
    }
    assigned[best]! += 1;
    perLevel[best]![level - 1]! += 1;
    slots.push({ topic_id: combos[best]!.cell.topic_id, subtopic_id: combos[best]!.cell.subtopic_id, type: combos[best]!.type, difficulty: level });
  }
  return slots;
}

/** A coverage deficit: how many more questions one cell needs. */
export interface Deficit extends PlanSlot {
  gap: number;
}

/** Slots for "fill gaps": round-robin over the deficits (largest first), up to `limit`. */
export function gapSlots(deficits: Deficit[], limit: number): PlanSlot[] {
  const queue = deficits.filter((d) => d.gap > 0).map((d) => ({ ...d })).sort((a, b) => b.gap - a.gap);
  const out: PlanSlot[] = [];
  while (out.length < limit && queue.some((d) => d.gap > 0)) {
    for (const d of queue) {
      if (out.length >= limit) break;
      if (d.gap <= 0) continue;
      out.push({ topic_id: d.topic_id, subtopic_id: d.subtopic_id, type: d.type, difficulty: d.difficulty });
      d.gap -= 1;
    }
  }
  return out;
}

/** Batches of at most 5 slots of one topic and one type; sub-topics and levels mix inside a batch. */
export function batchSlots(slots: PlanSlot[], size = MAX_BATCH): PlanSlot[][] {
  const groups = new Map<string, PlanSlot[]>();
  for (const s of slots) {
    const k = `${s.topic_id}|${s.type}`;
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push(s);
  }
  const batches: PlanSlot[][] = [];
  for (const g of groups.values()) {
    for (let i = 0; i < g.length; i += size) batches.push(g.slice(i, i + size));
  }
  return batches;
}

export const stepsFor = (batches: number) => 2 + 3 * batches;

/** Summary of a plan for the UI: counts by level, type, and scope cell. */
export function summarisePlan(slots: PlanSlot[]) {
  const byLevel = [0, 0, 0, 0, 0];
  const byType: Record<string, number> = {};
  const byCell: Record<string, number> = {};
  for (const s of slots) {
    byLevel[s.difficulty - 1]! += 1;
    byType[s.type] = (byType[s.type] ?? 0) + 1;
    const k = `${s.topic_id}|${s.subtopic_id ?? ""}`;
    byCell[k] = (byCell[k] ?? 0) + 1;
  }
  return { total: slots.length, by_level: byLevel, by_type: byType, by_cell: byCell };
}
