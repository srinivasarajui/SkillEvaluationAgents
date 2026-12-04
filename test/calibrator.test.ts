import { describe, expect, it } from "vitest";
import {
  analyse, checkGuardrails, codeDecision, engineDecision, resolveDecision, servedEnvelope, surpriseCap, type CalibratorState, type Surprise,
} from "../src/engine/calibrate";
import { draw, newSeed, rngFor } from "../src/engine/rng";
import { firstTarget, type AskedItem, type TopicPlan } from "../src/engine/select";
import { rankCandidates } from "../src/services/session";
import type { QuestionType } from "../src/lib/types";

const topics: TopicPlan[] = [
  { topicId: "a", weight: 2, subtopicIds: ["a1", "a2"] },
  { topicId: "b", weight: 1, subtopicIds: [] },
];
const types: QuestionType[] = ["mcq_single", "mcq_multi", "text"];

function baseState(over: Partial<CalibratorState> = {}): CalibratorState {
  return {
    seed: "fixed-seed", topics, allowedTypes: types, startDifficulty: 3, asked: [], remainingMs: 60 * 60_000, maxQuestions: 30,
    exhaustedTopics: new Set(), surpriseRate: 0.15, pastSurprises: [], ...over,
  };
}

/** Simulate a whole session with the code Calibrator; `answer` decides each score. */
function simulate(seed: string, rate: number, answer: (d: number, i: number) => number, n = 30) {
  const asked: AskedItem[] = [];
  const surprises: (Surprise | null)[] = [];
  const decisions = [];
  for (let i = 0; i < n; i++) {
    const s = baseState({ seed, surpriseRate: rate, asked: [...asked], pastSurprises: [...surprises], remainingMs: (n - i) * 5 * 60_000 });
    const a = analyse(s)!;
    const d = codeDecision(s, a);
    const t = resolveDecision(a, d);
    decisions.push({ s, a, d, t, violations: checkGuardrails(s, a, t) });
    asked.push({ topicId: t.topicId, subtopicId: t.subtopicId, type: t.type, difficulty: t.difficulty, isFollowup: false, score: answer(t.difficulty, i) });
    surprises.push(t.surprise);
  }
  return { decisions, surprises };
}

describe("seeded random numbers", () => {
  it("are the same for the same seed, purpose and step, and differ otherwise", () => {
    expect(draw("s", "first", 1)).toBe(draw("s", "first", 1));
    expect(draw("s", "first", 1)).not.toBe(draw("s", "first", 2));
    expect(draw("s", "first", 1)).not.toBe(draw("s", "surprise", 1));
    expect(draw("s", "first", 1)).not.toBe(draw("t", "first", 1));
  });

  it("are spread evenly over 0..1", () => {
    const r = rngFor("spread", "x", 1);
    const buckets = new Array(10).fill(0);
    for (let i = 0; i < 10_000; i++) buckets[Math.floor(r() * 10)]++;
    for (const b of buckets) expect(b).toBeGreaterThan(850);
  });

  it("new seeds are 128-bit and unique", () => {
    const a = newSeed();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(newSeed()).not.toBe(a);
  });
});

describe("random first question (FR-59)", () => {
  it("is reproducible from the seed and stays within start ± 1", () => {
    const input = { topics, allowedTypes: types, startDifficulty: 3, remainingMs: 3_600_000 };
    const counts = { 2: 0, 3: 0, 4: 0 } as Record<number, number>;
    const topicCount = { a: 0, b: 0 } as Record<string, number>;
    for (let i = 0; i < 2000; i++) {
      const seed = `seed-${i}`;
      const t = firstTarget(input, rngFor(seed, "first", 1))!;
      expect(firstTarget(input, rngFor(seed, "first", 1))).toEqual(t);
      counts[t.difficulty]!++;
      topicCount[t.topicId]!++;
      if (t.topicId === "a") expect(["a1", "a2"]).toContain(t.subtopicId);
      else expect(t.subtopicId).toBeNull();
    }
    expect(counts[2]! + counts[3]! + counts[4]!).toBe(2000);
    expect(counts[3]! / 2000).toBeGreaterThan(0.42); // about half at the start level
    expect(counts[2]! / 2000).toBeGreaterThan(0.18);
    expect(counts[4]! / 2000).toBeGreaterThan(0.18);
    expect(topicCount.a! / 2000).toBeGreaterThan(0.58); // weight 2 of 3
  });

  it("clamps to 1–5 and skips coding when time is short", () => {
    for (let i = 0; i < 200; i++) {
      const t = firstTarget({ topics, allowedTypes: ["coding", "text"], startDifficulty: 5, remainingMs: 60_000 }, rngFor(`c${i}`, "first", 1))!;
      expect(t.difficulty).toBeLessThanOrEqual(5);
      expect(t.type).toBe("text");
    }
  });

  it("skips exhausted topics and returns null when none are left", () => {
    const input = { topics, allowedTypes: types, startDifficulty: 3, remainingMs: 3_600_000 };
    for (let i = 0; i < 50; i++) expect(firstTarget({ ...input, exhaustedTopics: new Set(["a"]) }, rngFor(`e${i}`, "first", 1))!.topicId).toBe("b");
    expect(firstTarget({ ...input, exhaustedTopics: new Set(["a", "b"]) }, rngFor("x", "first", 1))).toBeNull();
  });
});

describe("Calibrator guardrails and surprises (FR-60..63)", () => {
  it("is deterministic: the same seed and answers give the same targets", () => {
    const answer = (_d: number, i: number) => (i % 3 === 0 ? 0 : 1);
    const one = simulate("det-seed", 0.2, answer).decisions.map((x) => x.t);
    const two = simulate("det-seed", 0.2, answer).decisions.map((x) => x.t);
    expect(two).toEqual(one);
  });

  it("every code decision passes G1–G6, over many seeds and answer patterns", () => {
    for (let k = 0; k < 60; k++) {
      const pattern = k % 3;
      const { decisions } = simulate(`g-${k}`, 0.2, (d, i) => (pattern === 0 ? 1 : pattern === 1 ? 0 : (i * 7 + k) % 2));
      for (const x of decisions) expect(x.violations, `seed g-${k} item ${x.a.n}`).toEqual([]);
    }
  }, 60_000);

  it("surprises: none before the 5th item, never two in a row, never above max(1, floor(0.2·n))", () => {
    let total = 0;
    let eligible = 0;
    for (let k = 0; k < 80; k++) {
      const { surprises } = simulate(`s-${k}`, 0.2, (_d, i) => ((i + k) % 2 ? 1 : 0.5));
      surprises.slice(0, 4).forEach((x) => expect(x).toBeNull());
      for (let i = 1; i < surprises.length; i++) expect(!!surprises[i] && !!surprises[i - 1]).toBe(false);
      let used = 0;
      surprises.forEach((x, i) => {
        if (x) used++;
        expect(used).toBeLessThanOrEqual(surpriseCap(i + 1));
      });
      total += used;
      eligible += surprises.length - 4;
    }
    // With rate 0.2 the share is noticeably above zero but kept well under 20% of eligible items.
    expect(total / eligible).toBeGreaterThan(0.08);
    expect(total / eligible).toBeLessThanOrEqual(0.2);
  }, 60_000);

  it("a rate of 0 means no surprises at all", () => {
    for (let k = 0; k < 30; k++) expect(simulate(`z-${k}`, 0, () => 1).surprises.every((x) => x === null)).toBe(true);
  });

  it("follows the measured ability: harder after successes, easier after failures", () => {
    const up = simulate("up", 0, () => 1, 12).decisions.map((x) => x.t.difficulty);
    const down = simulate("down", 0, () => 0, 12).decisions.map((x) => x.t.difficulty);
    expect(up[up.length - 1]).toBeGreaterThan(3);
    expect(down[down.length - 1]).toBeLessThan(3);
  });

  it("rejects targets that break the rules", () => {
    const asked: AskedItem[] = Array.from({ length: 6 }, (_, i) => ({
      topicId: i % 3 === 2 ? "b" : "a", subtopicId: i % 3 === 2 ? null : i % 2 ? "a1" : "a2", type: types[i % 3]!, difficulty: 3, isFollowup: false, score: 1,
    }));
    const s = baseState({ asked, surpriseRate: 0 });
    const a = analyse(s)!;
    const rec = resolveDecision(a, engineDecision(a));
    expect(checkGuardrails(s, a, rec)).toEqual([]);
    // G4: outside 1–5, or a jump of more than 2 from the previous difficulty in the topic
    expect(checkGuardrails(s, a, { ...rec, difficulty: 6 })).toContain("G4");
    const low = baseState({ asked: [{ topicId: "a", subtopicId: "a1", type: "mcq_single", difficulty: 1, isFollowup: false, score: 1 }] });
    const la = analyse(low)!;
    expect(la.stats.a!.prevD).toBe(1);
    expect(checkGuardrails(low, la, { topicId: "a", subtopicId: "a2", type: "text", difficulty: 4, surprise: null })).toContain("G4");
    // G5: two away from the recommendation without a surprise
    expect(checkGuardrails(s, a, { ...rec, difficulty: a.recD[rec.topicId]! + 2 })).toContain("G5");
    // G6: a surprise without a token
    expect(checkGuardrails(s, a, { ...rec, difficulty: a.recD[rec.topicId]! + 1, surprise: "harder" })).toContain("G6");
    // G3: a type the test does not allow
    expect(checkGuardrails(s, a, { ...rec, type: "coding" })).toContain("G3");
    // G2: a sub-topic outside the plan
    expect(checkGuardrails(s, a, { ...rec, topicId: "a", subtopicId: "zz" })).toContain("G2");
    // G1: a topic not in the plan
    expect(checkGuardrails(s, a, { ...rec, topicId: "nope" })).toContain("G1");
  });

  it("G1 forces an unassessed topic when only enough slots remain for it", () => {
    const asked: AskedItem[] = [
      { topicId: "a", subtopicId: "a1", type: "mcq_single", difficulty: 3, isFollowup: false, score: 1 },
      { topicId: "a", subtopicId: "a2", type: "text", difficulty: 3, isFollowup: false, score: 1 },
    ];
    const s = baseState({ asked, maxQuestions: 3 });
    const a = analyse(s)!;
    expect(a.slotsLeft).toBe(1);
    expect(a.rec.topicId).toBe("b");
    expect(checkGuardrails(s, a, { topicId: "a", subtopicId: "a1", type: "mcq_multi", difficulty: 3, surprise: null })).toContain("G1");
  });

  it("the served envelope keeps G4 and G5: within 1 of the target and on the surprise's side", () => {
    const s = baseState({ asked: [{ topicId: "a", subtopicId: "a1", type: "mcq_single", difficulty: 3, isFollowup: false, score: 1 }] });
    const a = analyse(s)!;
    const recD = a.recD.a!;
    expect(servedEnvelope(a, { topicId: "a", subtopicId: "a2", type: "text", difficulty: recD, surprise: null }).every((d) => Math.abs(d - recD) <= 1)).toBe(true);
    const harder = servedEnvelope(a, { topicId: "a", subtopicId: "a2", type: "text", difficulty: recD + 1, surprise: "harder" });
    expect(harder.length).toBeGreaterThan(0);
    expect(harder.every((d) => d - recD >= 1)).toBe(true);
    expect(servedEnvelope(null, { topicId: "a", subtopicId: null, type: "text", difficulty: 1, surprise: null })).toEqual([1, 2]);
  });
});

describe("exposure-aware pick (FR-57)", () => {
  const q = (id: string, difficulty: number, e_cohort: number, e_team = 0, e_all = 0, subtopic_id: string | null = "s") =>
    ({ id, difficulty, subtopic_id, e_cohort, e_team, e_all });
  const none = () => 0;

  it("prefers the exact difficulty under the cap, then another difficulty under the cap, then over the cap", () => {
    const t = { difficulty: 3, subtopicId: "s" };
    expect(rankCandidates([q("a", 3, 5), q("b", 2, 0), q("c", 3, 0)], t, 3, none)).toMatchObject({ pick: { id: "c" }, tier: "T1" });
    expect(rankCandidates([q("a", 3, 5), q("b", 2, 0)], t, 3, none)).toMatchObject({ pick: { id: "b" }, tier: "T2" });
    expect(rankCandidates([q("a", 3, 5), q("b", 2, 9)], t, 3, none)).toMatchObject({ pick: { id: "a" }, tier: "T3" });
    expect(rankCandidates([q("b", 2, 9)], t, 3, none)).toMatchObject({ pick: { id: "b" }, tier: "T4" });
    expect(rankCandidates([], t, 3, none)).toBeNull();
  });

  it("within a tier, the least exposed question wins and exposure terms are capped", () => {
    const t = { difficulty: 3, subtopicId: "s" };
    expect(rankCandidates([q("a", 3, 2), q("b", 3, 1), q("c", 3, 0, 2)], t, 3, none)!.pick.id).toBe("b");
    // Over the cap, more exposure no longer matters: 4 and 400 cost the same, and the other sub-topic decides.
    const r = rankCandidates([q("a", 3, 400, 0, 0, "s"), q("b", 3, 4, 0, 0, "other")], t, 3, none)!;
    expect(r.pick.id).toBe("a");
  });
});
