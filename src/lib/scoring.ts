import type { Level } from "./types";

export function levelFor(score: number): Level {
  if (score >= 90) return "expert";
  if (score >= 75) return "advanced";
  if (score >= 60) return "proficient";
  if (score >= 40) return "developing";
  return "beginner";
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export interface ScoredItem {
  skill_id: string;
  points: number;
  /** 0..1; null/undefined counts as 0 */
  score: number | null | undefined;
}

export interface SkillWeight {
  skill_id: string;
  weight: number;
}

export interface ScoreSummary {
  skills: { skill_id: string; score: number; level: Level }[];
  overall: number;
}

/**
 * Skill score = Σ(score × points) / Σ(points) × 100 (FR-24).
 * Overall = weighted mean of skill scores by assessment skill weight (FR-25).
 * Skills with no questions are excluded from the overall.
 */
export function computeScores(items: ScoredItem[], weights: SkillWeight[]): ScoreSummary {
  const bySkill = new Map<string, { earned: number; possible: number }>();
  for (const it of items) {
    const s = bySkill.get(it.skill_id) ?? { earned: 0, possible: 0 };
    const clamped = Math.min(1, Math.max(0, it.score ?? 0));
    s.earned += clamped * it.points;
    s.possible += it.points;
    bySkill.set(it.skill_id, s);
  }

  const skills = [...bySkill.entries()].map(([skill_id, s]) => {
    const score = s.possible > 0 ? round1((s.earned / s.possible) * 100) : 0;
    return { skill_id, score, level: levelFor(score) };
  });

  let wsum = 0;
  let total = 0;
  for (const sk of skills) {
    const w = weights.find((x) => x.skill_id === sk.skill_id)?.weight ?? 1;
    wsum += w;
    total += w * sk.score;
  }
  return { skills, overall: wsum > 0 ? round1(total / wsum) : 0 };
}
