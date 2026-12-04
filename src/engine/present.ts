import type {
  CodingContent, McqContent, MatchingContent, OpenKey, OrderingContent, QuestionType,
} from "../lib/types";

export type Rng = () => number;

/** Fisher–Yates; returns the permutation `perm` where shown[i] = original[perm[i]]. */
export function permutation(n: number, rnd: Rng): number[] {
  const perm = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [perm[i], perm[j]] = [perm[j]!, perm[i]!];
  }
  return perm;
}

export interface Presented {
  content: Record<string, unknown>;
  key: Record<string, unknown>;
}

/**
 * Bank form → per-session presented form (FR-21): shuffles options/items and
 * rewrites the answer key against the shuffled order.
 */
export function present(type: QuestionType, content: unknown, key: unknown, rnd: Rng = Math.random): Presented {
  switch (type) {
    case "mcq_single":
    case "mcq_multi": {
      const c = content as McqContent;
      const perm = permutation(c.options.length, rnd);
      const inv = new Map(perm.map((orig, shown) => [orig, shown]));
      const options = perm.map((i) => c.options[i]!);
      if (type === "mcq_single") {
        return { content: { options }, key: { correct: inv.get((key as { correct: number }).correct)! } };
      }
      return {
        content: { options },
        key: { correct: (key as { correct: number[] }).correct.map((i) => inv.get(i)!).sort((a, b) => a - b) },
      };
    }
    case "matching": {
      const c = content as MatchingContent;
      const perm = permutation(c.right.length, rnd);
      const inv = new Map(perm.map((orig, shown) => [orig, shown]));
      return {
        content: { left: c.left, right: perm.map((i) => c.right[i]!) },
        key: { pairs: c.left.map((_, i) => inv.get(i)!) },
      };
    }
    case "ordering": {
      const c = content as OrderingContent;
      let perm = permutation(c.items.length, rnd);
      if (perm.every((v, i) => v === i) && perm.length > 1) perm = [...perm.slice(1), perm[0]!]; // never show it solved
      const inv = new Map(perm.map((orig, shown) => [orig, shown]));
      return {
        content: { items: perm.map((i) => c.items[i]!) },
        key: { order: c.items.map((_, i) => inv.get(i)!) },
      };
    }
    case "coding": {
      const c = content as CodingContent;
      return { content: { language: c.language, starter_code: c.starter_code ?? "" }, key: key as OpenKey as unknown as Record<string, unknown> };
    }
    case "text":
      return { content: {}, key: key as Record<string, unknown> };
  }
}
