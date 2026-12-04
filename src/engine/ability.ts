/**
 * Ability estimation (requirements §5.2): partial-credit Rasch model with a normal
 * prior, MAP estimate on a grid. Stateless: recomputed from items every time.
 */
export const SLOPE = 1.5;
export const PRIOR_SD = 1.25;
export const THETA_MIN = 0.5;
export const THETA_MAX = 5.5;

export interface Observation {
  difficulty: number;
  /** 0..1 */
  score: number;
  /** 1 for normal items, 0.5 for follow-ups */
  weight: number;
}

export interface AbilityEstimate {
  theta: number;
  stdError: number;
  n: number;
}

const p = (theta: number, d: number) => 1 / (1 + Math.exp(-SLOPE * (theta - d)));

export function estimateAbility(obs: Observation[], priorMean: number): AbilityEstimate {
  let best = priorMean;
  let bestLp = -Infinity;
  for (let i = 0; i <= 500; i++) {
    const theta = THETA_MIN + (i * (THETA_MAX - THETA_MIN)) / 500;
    let lp = -((theta - priorMean) ** 2) / (2 * PRIOR_SD ** 2);
    for (const o of obs) {
      const pr = Math.min(1 - 1e-9, Math.max(1e-9, p(theta, o.difficulty)));
      const s = Math.min(1, Math.max(0, o.score));
      lp += o.weight * (s * Math.log(pr) + (1 - s) * Math.log(1 - pr));
    }
    if (lp > bestLp) {
      bestLp = lp;
      best = theta;
    }
  }
  let info = 1 / PRIOR_SD ** 2;
  for (const o of obs) {
    const pr = p(best, o.difficulty);
    info += o.weight * SLOPE ** 2 * pr * (1 - pr);
  }
  return { theta: Math.round(best * 100) / 100, stdError: Math.round((1 / Math.sqrt(info)) * 100) / 100, n: obs.length };
}

/** θ (0.5–5.5) → 0–10, one decimal (FR-26). */
export function thetaToScore(theta: number): number {
  const s = ((theta - THETA_MIN) / (THETA_MAX - THETA_MIN)) * 10;
  return Math.round(Math.min(10, Math.max(0, s)) * 10) / 10;
}

/** Standard error on the θ scale → on the 0–10 scale. */
export const seToScore = (se: number) => Math.round(((se * 10) / (THETA_MAX - THETA_MIN)) * 10) / 10;

export type Level = "Novice" | "Beginner" | "Intermediate" | "Advanced" | "Expert";

export function levelFor(score: number): Level {
  if (score >= 8) return "Expert";
  if (score >= 6) return "Advanced";
  if (score >= 4) return "Intermediate";
  if (score >= 2) return "Beginner";
  return "Novice";
}
