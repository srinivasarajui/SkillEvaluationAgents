import type { McqMultiKey, McqSingleKey, MatchingKey, OrderingKey, QuestionType } from "../lib/types";

export interface AutoGrade {
  score: number;
  feedback: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Deterministic grading for mcq_single, mcq_multi, matching and ordering (FR-24). Keys are in presented form. */
export function autoGrade(type: QuestionType, key: unknown, response: Record<string, unknown>): AutoGrade {
  switch (type) {
    case "mcq_single": {
      const k = key as McqSingleKey;
      const sel = response.selected;
      if (typeof sel !== "number") return { score: 0, feedback: "No option selected." };
      return sel === k.correct ? { score: 1, feedback: "Correct." } : { score: 0, feedback: "Incorrect option." };
    }
    case "mcq_multi": {
      const k = key as McqMultiKey;
      const sel = new Set(Array.isArray(response.selected) ? (response.selected as number[]) : []);
      const correct = new Set(k.correct);
      let hits = 0;
      let wrong = 0;
      for (const s of sel) (correct.has(s) ? hits++ : wrong++);
      const score = correct.size ? Math.max(0, (hits - wrong) / correct.size) : 0;
      return { score: round2(score), feedback: `${hits}/${correct.size} correct options selected, ${wrong} incorrect.` };
    }
    case "matching": {
      const k = key as MatchingKey;
      const m = Array.isArray(response.matches) ? (response.matches as (number | null)[]) : [];
      let ok = 0;
      k.pairs.forEach((p, i) => {
        if (m[i] === p) ok++;
      });
      return { score: round2(k.pairs.length ? ok / k.pairs.length : 0), feedback: `${ok}/${k.pairs.length} pairs matched correctly.` };
    }
    case "ordering": {
      const k = key as OrderingKey;
      const given = Array.isArray(response.order) ? (response.order as number[]) : [];
      const valid = given.length === k.order.length && new Set(given).size === given.length && given.every((g) => k.order.includes(g));
      if (!valid) return { score: 0, feedback: "No complete ordering was given." };
      const rank = new Map(k.order.map((v, i) => [v, i]));
      let concordant = 0;
      let pairs = 0;
      for (let i = 0; i < given.length; i++) {
        for (let j = i + 1; j < given.length; j++) {
          pairs++;
          if (rank.get(given[i]!)! < rank.get(given[j]!)!) concordant++;
        }
      }
      const score = pairs ? concordant / pairs : 0;
      return { score: round2(score), feedback: score === 1 ? "Correct order." : `${concordant}/${pairs} item pairs in the right relative order.` };
    }
    default:
      throw new Error(`${type} is not auto-graded`);
  }
}
