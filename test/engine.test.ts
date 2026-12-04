import { describe, expect, it } from "vitest";
import { estimateAbility, levelFor, thetaToScore } from "../src/engine/ability";
import { autoGrade } from "../src/engine/autograde";
import { present } from "../src/engine/present";
import { CODING_MIN_REMAINING_MS, selectNext, type AskedItem } from "../src/engine/select";

describe("autoGrade", () => {
  it("grades single-answer MCQ", () => {
    expect(autoGrade("mcq_single", { correct: 2 }, { selected: 2 }).score).toBe(1);
    expect(autoGrade("mcq_single", { correct: 2 }, { selected: 1 }).score).toBe(0);
    expect(autoGrade("mcq_single", { correct: 2 }, { selected: null }).score).toBe(0);
  });
  it("gives partial credit on multi-answer MCQ and penalises wrong picks", () => {
    expect(autoGrade("mcq_multi", { correct: [0, 1] }, { selected: [0, 1] }).score).toBe(1);
    expect(autoGrade("mcq_multi", { correct: [0, 1] }, { selected: [0] }).score).toBe(0.5);
    expect(autoGrade("mcq_multi", { correct: [0, 1] }, { selected: [0, 2] }).score).toBe(0);
    expect(autoGrade("mcq_multi", { correct: [0, 1] }, { selected: [0, 1, 2, 3, 4] }).score).toBe(0);
  });
  it("grades matching by fraction of correct pairs", () => {
    expect(autoGrade("matching", { pairs: [2, 0, 1] }, { matches: [2, 0, 1] }).score).toBe(1);
    expect(autoGrade("matching", { pairs: [2, 0, 1] }, { matches: [2, 1, 0] }).score).toBe(0.33);
  });
  it("grades ordering by pair concordance", () => {
    expect(autoGrade("ordering", { order: [2, 0, 1] }, { order: [2, 0, 1] }).score).toBe(1);
    expect(autoGrade("ordering", { order: [0, 1, 2, 3] }, { order: [3, 2, 1, 0] }).score).toBe(0);
    expect(autoGrade("ordering", { order: [0, 1, 2, 3] }, { order: [1, 0, 2, 3] }).score).toBe(0.83);
    expect(autoGrade("ordering", { order: [0, 1, 2] }, { order: [] }).score).toBe(0);
  });
});

describe("present (per-session shuffling)", () => {
  const seq = (vals: number[]) => {
    let i = 0;
    return () => vals[i++ % vals.length]!;
  };
  it("keeps the MCQ key pointing at the same option text", () => {
    const options = ["right", "a", "b", "c"];
    for (const r of [[0.1, 0.9, 0.5], [0.99, 0.01, 0.4], [0.3, 0.3, 0.3]]) {
      const p = present("mcq_single", { options }, { correct: 0 }, seq(r));
      const shown = p.content.options as string[];
      expect(shown[(p.key as { correct: number }).correct]).toBe("right");
      expect([...shown].sort()).toEqual([...options].sort());
    }
  });
  it("rewrites matching and ordering keys for the shuffled order", () => {
    const m = present("matching", { left: ["L1", "L2", "L3"], right: ["R1", "R2", "R3", "X"] }, {}, seq([0.7, 0.2, 0.9, 0.4]));
    const right = m.content.right as string[];
    (m.key.pairs as number[]).forEach((p, i) => expect(right[p]).toBe(`R${i + 1}`));

    const o = present("ordering", { items: ["s1", "s2", "s3", "s4"] }, {}, seq([0.6, 0.1, 0.8]));
    const items = o.content.items as string[];
    expect((o.key.order as number[]).map((i) => items[i])).toEqual(["s1", "s2", "s3", "s4"]);
    expect(items).not.toEqual(["s1", "s2", "s3", "s4"]);
  });
});

describe("ability estimate and 0–10 score", () => {
  it("rises with correct answers at high difficulty and falls with failures", () => {
    const strong = estimateAbility([4, 5, 5, 5].map((d) => ({ difficulty: d, score: 1, weight: 1 })), 3);
    const weak = estimateAbility([3, 2, 1, 1].map((d) => ({ difficulty: d, score: 0, weight: 1 })), 3);
    expect(thetaToScore(strong.theta)).toBeGreaterThan(8);
    expect(thetaToScore(weak.theta)).toBeLessThan(2.5);
    expect(levelFor(thetaToScore(strong.theta))).toBe("Expert");
  });
  it("shrinks the standard error as evidence accumulates", () => {
    const few = estimateAbility([{ difficulty: 3, score: 0.5, weight: 1 }], 3);
    const many = estimateAbility(Array.from({ length: 10 }, () => ({ difficulty: 3, score: 0.5, weight: 1 })), 3);
    expect(many.stdError).toBeLessThan(few.stdError);
    expect(many.theta).toBeCloseTo(3, 1);
  });
  it("maps the θ range onto 0–10", () => {
    expect(thetaToScore(0.5)).toBe(0);
    expect(thetaToScore(3)).toBe(5);
    expect(thetaToScore(5.5)).toBe(10);
    expect(levelFor(5)).toBe("Intermediate");
  });
});

describe("selectNext", () => {
  const topics = [
    { topicId: "A", weight: 2, subtopicIds: ["a1", "a2"] },
    { topicId: "B", weight: 1, subtopicIds: [] },
  ];
  const base = { topics, allowedTypes: ["mcq_single", "text", "coding"] as const, startDifficulty: 3, remainingMs: 30 * 60_000, random: () => 0 };
  const item = (o: Partial<AskedItem>): AskedItem => ({ topicId: "A", subtopicId: "a1", type: "mcq_single", difficulty: 3, isFollowup: false, score: 1, ...o });

  it("starts at the start difficulty on the heaviest topic", () => {
    const t = selectNext({ ...base, allowedTypes: [...base.allowedTypes], asked: [] })!;
    expect(t).toMatchObject({ topicId: "A", difficulty: 3, type: "mcq_single" });
  });
  it("balances topics by weight and sub-topics by coverage", () => {
    const t = selectNext({ ...base, allowedTypes: [...base.allowedTypes], asked: [item({}), item({ topicId: "B", subtopicId: null })] })!;
    expect(t.topicId).toBe("A");
    expect(t.subtopicId).toBe("a2");
  });
  it("raises difficulty after success and lowers it after failure", () => {
    const up = selectNext({ ...base, allowedTypes: [...base.allowedTypes], topics: [topics[0]!], asked: [item({ difficulty: 3 }), item({ difficulty: 4, subtopicId: "a2" })] })!;
    const down = selectNext({ ...base, allowedTypes: [...base.allowedTypes], topics: [topics[0]!], asked: [item({ score: 0 }), item({ score: 0, difficulty: 2 })] })!;
    expect(up.difficulty).toBeGreaterThan(3);
    expect(down.difficulty).toBeLessThan(3);
  });
  it("rotates types and skips coding when little time is left", () => {
    const t = selectNext({ ...base, allowedTypes: [...base.allowedTypes], asked: [item({}), item({ type: "text", subtopicId: "a2" })] })!;
    expect(t.type).toBe("coding");
    const late = selectNext({ ...base, allowedTypes: ["coding", "text"], remainingMs: CODING_MIN_REMAINING_MS - 1, asked: [] })!;
    expect(late.type).toBe("text");
  });
  it("ignores ungraded items for ability and returns null when everything is exhausted", () => {
    const t = selectNext({ ...base, allowedTypes: [...base.allowedTypes], topics: [topics[0]!], asked: [item({ score: null, difficulty: 5 })] })!;
    expect(t.difficulty).toBe(3);
    expect(selectNext({ ...base, allowedTypes: [...base.allowedTypes], asked: [], exhaustedTopics: new Set(["A", "B"]) })).toBeNull();
  });
});
