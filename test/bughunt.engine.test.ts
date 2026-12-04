/**
 * Bug-hunting suite for the adaptive engine: property checks over many random inputs.
 * Every property follows from requirements §5; a failure is a bug to triage.
 */
import { describe, expect, it } from "vitest";
import { estimateAbility, levelFor, seToScore, thetaToScore, THETA_MAX, THETA_MIN } from "../src/engine/ability";
import { autoGrade } from "../src/engine/autograde";
import { permutation, present } from "../src/engine/present";
import { CODING_MIN_REMAINING_MS, selectNext, type AskedItem, type TopicPlan } from "../src/engine/select";
import { QUESTION_TYPES, type QuestionType } from "../src/lib/types";

/** Small seeded PRNG so failures reproduce. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));

describe("present + autoGrade round trip", () => {
  it("the correct answer, mapped through the shuffle, always scores 1 (1,000 random cases)", () => {
    const r = rng(1);
    for (let i = 0; i < 1000; i++) {
      const n = int(r, 3, 8);
      const labels = Array.from({ length: n }, (_, k) => `opt${k}`);
      // mcq_single
      const correct = int(r, 0, n - 1);
      let p = present("mcq_single", { options: labels }, { correct }, r);
      expect(autoGrade("mcq_single", p.key, { selected: (p.content.options as string[]).indexOf(labels[correct]!) }).score).toBe(1);
      // mcq_multi
      const multi = labels.map((_, k) => k).filter(() => r() < 0.5).slice(0, n - 1);
      if (multi.length) {
        p = present("mcq_multi", { options: labels }, { correct: multi }, r);
        const sel = multi.map((k) => (p.content.options as string[]).indexOf(labels[k]!));
        expect(autoGrade("mcq_multi", p.key, { selected: sel }).score).toBe(1);
      }
      // matching (right may have distractors)
      const left = labels.slice(0, Math.max(3, n - 2));
      const right = [...left.map((l) => `R-${l}`), ...Array.from({ length: n - left.length }, (_, k) => `D${k}`)];
      p = present("matching", { left, right }, {}, r);
      const shownRight = p.content.right as string[];
      expect(autoGrade("matching", p.key, { matches: left.map((l) => shownRight.indexOf(`R-${l}`)) }).score).toBe(1);
      // ordering
      p = present("ordering", { items: labels }, {}, r);
      const shown = p.content.items as string[];
      expect(shown).not.toEqual(labels);
      expect(autoGrade("ordering", p.key, { order: labels.map((l) => shown.indexOf(l)) }).score).toBe(1);
    }
  });

  it("permutation is always a permutation", () => {
    const r = rng(2);
    for (let i = 0; i < 500; i++) {
      const n = int(r, 0, 12);
      expect(permutation(n, r).sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, k) => k));
    }
  });

  it("random answers never score outside 0..1 and never throw", () => {
    const r = rng(3);
    for (let i = 0; i < 1000; i++) {
      const n = int(r, 3, 8);
      const rand = () => Array.from({ length: int(r, 0, n + 2) }, () => (r() < 0.1 ? null : int(r, -2, n + 2)));
      const scores = [
        autoGrade("mcq_single", { correct: int(r, 0, n - 1) }, { selected: r() < 0.2 ? "x" : int(r, -1, n) }).score,
        autoGrade("mcq_multi", { correct: [0, 1] }, { selected: rand() }).score,
        autoGrade("matching", { pairs: Array.from({ length: n }, (_, k) => k) }, { matches: rand() }).score,
        autoGrade("ordering", { order: Array.from({ length: n }, (_, k) => k) }, { order: rand() }).score,
      ];
      for (const s of scores) {
        expect(s).toBeGreaterThanOrEqual(0);
        expect(s).toBeLessThanOrEqual(1);
        expect(Number.isFinite(s)).toBe(true);
      }
    }
  });

  it("ordering: a nearly right answer scores more than a reversed one", () => {
    const key = { order: [0, 1, 2, 3, 4] };
    expect(autoGrade("ordering", key, { order: [1, 0, 2, 3, 4] }).score).toBeGreaterThan(autoGrade("ordering", key, { order: [4, 3, 2, 1, 0] }).score);
  });
});

describe("ability estimate", () => {
  it("stays within the scale and is finite for any input (2,000 random cases)", () => {
    const r = rng(4);
    for (let i = 0; i < 2000; i++) {
      const obs = Array.from({ length: int(r, 0, 40) }, () => ({ difficulty: int(r, 1, 5), score: r(), weight: r() < 0.2 ? 0.5 : 1 }));
      const e = estimateAbility(obs, int(r, 1, 5));
      expect(e.theta).toBeGreaterThanOrEqual(THETA_MIN);
      expect(e.theta).toBeLessThanOrEqual(THETA_MAX);
      expect(Number.isFinite(e.stdError)).toBe(true);
      const s = thetaToScore(e.theta);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(10);
    }
  });

  it("is monotonic: raising any one score never lowers the estimate", () => {
    const r = rng(5);
    for (let i = 0; i < 500; i++) {
      const obs = Array.from({ length: int(r, 1, 15) }, () => ({ difficulty: int(r, 1, 5), score: r(), weight: 1 }));
      const k = int(r, 0, obs.length - 1);
      const better = obs.map((o, j) => (j === k ? { ...o, score: Math.min(1, o.score + 0.3) } : o));
      expect(estimateAbility(better, 3).theta).toBeGreaterThanOrEqual(estimateAbility(obs, 3).theta);
    }
  });

  it("succeeding on harder questions earns more than succeeding on easier ones", () => {
    const hard = Array.from({ length: 6 }, () => ({ difficulty: 5, score: 1, weight: 1 }));
    const easy = Array.from({ length: 6 }, () => ({ difficulty: 1, score: 1, weight: 1 }));
    expect(estimateAbility(hard, 3).theta).toBeGreaterThan(estimateAbility(easy, 3).theta);
  });

  it("the error shrinks as more questions are answered", () => {
    const few = estimateAbility(Array.from({ length: 2 }, () => ({ difficulty: 3, score: 0.5, weight: 1 })), 3);
    const many = estimateAbility(Array.from({ length: 20 }, () => ({ difficulty: 3, score: 0.5, weight: 1 })), 3);
    expect(many.stdError).toBeLessThan(few.stdError);
  });

  it("a realistic 15-question test can reach both ends of the scale", () => {
    // An expert who answers everything right as difficulty rises, and a novice who gets everything wrong.
    let obs: { difficulty: number; score: number; weight: number }[] = [];
    let d = 3;
    for (let i = 0; i < 15; i++) {
      obs.push({ difficulty: d, score: 1, weight: 1 });
      d = Math.min(5, Math.max(1, Math.round(estimateAbility(obs, 3).theta + 0.3)));
    }
    const top = thetaToScore(estimateAbility(obs, 3).theta);
    obs = [];
    d = 3;
    for (let i = 0; i < 15; i++) {
      obs.push({ difficulty: d, score: 0, weight: 1 });
      d = Math.min(5, Math.max(1, Math.round(estimateAbility(obs, 3).theta + 0.3)));
    }
    const bottom = thetaToScore(estimateAbility(obs, 3).theta);
    expect(levelFor(top)).toBe("Expert");
    expect(levelFor(bottom)).toBe("Novice");
  });

  it("the start difficulty does not decide the final score after a full test", () => {
    const obs = Array.from({ length: 20 }, (_, i) => ({ difficulty: (i % 5) + 1, score: i % 5 < 3 ? 1 : 0, weight: 1 }));
    const a = thetaToScore(estimateAbility(obs, 1).theta);
    const b = thetaToScore(estimateAbility(obs, 5).theta);
    expect(Math.abs(a - b)).toBeLessThan(1.5);
  });

  it("score, error and level band agree at the boundaries", () => {
    expect(thetaToScore(THETA_MIN)).toBe(0);
    expect(thetaToScore(THETA_MAX)).toBe(10);
    expect(levelFor(1.99)).toBe("Novice");
    expect(levelFor(2)).toBe("Beginner");
    expect(levelFor(7.99)).toBe("Advanced");
    expect(levelFor(8)).toBe("Expert");
    expect(seToScore(0)).toBe(0);
  });
});

describe("question selection", () => {
  const plans = (n: number, weights?: number[]): TopicPlan[] =>
    Array.from({ length: n }, (_, i) => ({ topicId: `t${i}`, weight: weights?.[i] ?? 1, subtopicIds: [`t${i}-a`, `t${i}-b`, `t${i}-c`] }));

  function simulate(topics: TopicPlan[], allowed: QuestionType[], count: number, seed: number, remainingMs = 3600_000) {
    const r = rng(seed);
    const asked: AskedItem[] = [];
    for (let i = 0; i < count; i++) {
      const t = selectNext({ topics, allowedTypes: allowed, startDifficulty: 3, asked, remainingMs, random: r });
      if (!t) break;
      asked.push({ topicId: t.topicId, subtopicId: t.subtopicId, type: t.type, difficulty: t.difficulty, isFollowup: false, score: r() < 0.6 ? 1 : 0 });
    }
    return asked;
  }

  it("always returns a valid target: allowed type, in-scope sub-topic, difficulty 1..5 (random tests)", () => {
    const r = rng(6);
    for (let i = 0; i < 300; i++) {
      const topics = plans(int(r, 1, 4), Array.from({ length: 4 }, () => int(r, 1, 5)));
      const allowed = QUESTION_TYPES.filter(() => r() < 0.6);
      if (!allowed.length) continue;
      for (const a of simulate(topics, allowed, 25, i)) {
        expect(allowed).toContain(a.type);
        expect(a.difficulty).toBeGreaterThanOrEqual(1);
        expect(a.difficulty).toBeLessThanOrEqual(5);
        expect(topics.find((t) => t.topicId === a.topicId)!.subtopicIds).toContain(a.subtopicId);
      }
    }
  });

  it("splits questions between topics in proportion to their weights", () => {
    const asked = simulate(plans(2, [3, 1]), ["mcq_single"], 40, 7);
    const t0 = asked.filter((a) => a.topicId === "t0").length;
    expect(t0).toBeGreaterThanOrEqual(29);
    expect(t0).toBeLessThanOrEqual(31);
  });

  it("covers every sub-topic before repeating one", () => {
    const asked = simulate(plans(1), ["mcq_single"], 3, 8);
    expect(new Set(asked.map((a) => a.subtopicId)).size).toBe(3);
  });

  it("mixes question types rather than repeating one", () => {
    const asked = simulate(plans(1), ["mcq_single", "text", "matching"], 8, 9);
    expect(new Set(asked.map((a) => a.type)).size).toBe(3);
  });

  it("never picks coding with less than 8 minutes left", () => {
    const asked = simulate(plans(1), ["coding", "text"], 10, 10, CODING_MIN_REMAINING_MS - 1);
    expect(asked.some((a) => a.type === "coding")).toBe(false);
  });

  it("a coding-only test with little time left does not hand out coding questions", () => {
    const t = selectNext({ topics: plans(1), allowedTypes: ["coding"], startDifficulty: 3, asked: [], remainingMs: 60_000 });
    expect(t).toBeNull();
  });

  it("raises difficulty after correct answers and lowers it after wrong ones", () => {
    const base = { topics: plans(1), allowedTypes: ["mcq_single"] as QuestionType[], startDifficulty: 3, remainingMs: 3600_000 };
    const right = Array.from({ length: 3 }, () => ({ topicId: "t0", subtopicId: null, type: "mcq_single" as const, difficulty: 3, isFollowup: false, score: 1 }));
    const wrong = right.map((a) => ({ ...a, score: 0 }));
    expect(selectNext({ ...base, asked: right })!.difficulty).toBeGreaterThan(3);
    expect(selectNext({ ...base, asked: wrong })!.difficulty).toBeLessThan(3);
  });

  it("ungraded answers do not move the difficulty", () => {
    const base = { topics: plans(1), allowedTypes: ["text"] as QuestionType[], startDifficulty: 3, remainingMs: 3600_000 };
    const pending = Array.from({ length: 3 }, () => ({ topicId: "t0", subtopicId: null, type: "text" as const, difficulty: 3, isFollowup: false, score: null }));
    expect(selectNext({ ...base, asked: pending })!.difficulty).toBe(3);
  });

  it("skips exhausted topics and returns null when every topic is exhausted", () => {
    const base = { topics: plans(2), allowedTypes: ["text"] as QuestionType[], startDifficulty: 3, asked: [], remainingMs: 3600_000 };
    expect(selectNext({ ...base, exhaustedTopics: new Set(["t0"]) })!.topicId).toBe("t1");
    expect(selectNext({ ...base, exhaustedTopics: new Set(["t0", "t1"]) })).toBeNull();
  });
});
