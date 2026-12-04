import { describe, expect, it } from "vitest";
import { dotLine, scoreRadius, stripLabel, stripModel, thumbModel, thumbSummary, topicHue, topicHueIndex, type MugguDot } from "./muggu-model";

describe("topic hues", () => {
  it("gives a topic the same hue every time, one of five", () => {
    const ids = ["t1", "topic-abc", "x", "", "0f3c2e"];
    for (const id of ids) {
      expect(topicHueIndex(id)).toBe(topicHueIndex(id));
      expect(topicHueIndex(id)).toBeGreaterThanOrEqual(1);
      expect(topicHueIndex(id)).toBeLessThanOrEqual(5);
    }
    expect(topicHue("t1")).toMatch(/^var\(--topic-[1-5]\)$/);
  });
  it("spreads topics across the hues", () => {
    const seen = new Set(Array.from({ length: 40 }, (_, i) => topicHueIndex(`topic-${i}`)));
    expect(seen.size).toBe(5);
  });
});

describe("take page strip", () => {
  it("draws a dot per planned question, strokes from answered ones and the current dot", () => {
    const m = stripModel({ planned: 5, trail: [{ followup: false, state: "answered" }, { followup: false, state: "answered" }, { followup: false, state: "current" }] });
    expect(m.dots.map((d) => d.state)).toEqual(["answered", "answered", "current", "upcoming", "upcoming"]);
    expect(m.strokes).toHaveLength(2);
    expect(m.strokes.map((s) => s.fresh)).toEqual([false, true]);
    expect(m.loops).toEqual([]);
    expect(m.label).toBe("Progress: 2 of up to 5 questions answered, now on question 3.");
  });
  it("draws a follow-up as a loop on its question, which stays current while the follow-up is asked", () => {
    const m = stripModel({ planned: 4, trail: [{ followup: false, state: "answered" }, { followup: true, state: "current" }] });
    expect(m.dots.map((d) => d.state)).toEqual(["current", "upcoming", "upcoming", "upcoming"]);
    expect(m.loops).toEqual([expect.objectContaining({ cx: m.dots[0]!.x, current: true })]);
    expect(m.strokes).toHaveLength(0);
    expect(m.label).toBe("Progress: 0 of up to 4 questions answered, 1 follow-up, now on question 1.");
  });
  it("grows past the plan rather than dropping questions, and never strokes past the last dot", () => {
    const m = stripModel({ planned: 1, trail: [{ followup: false, state: "answered" }, { followup: false, state: "current" }] });
    expect(m.dots).toHaveLength(2);
    expect(m.strokes).toHaveLength(1);
    expect(stripModel({ planned: 2, trail: [{ followup: false, state: "answered" }, { followup: false, state: "answered" }] }).strokes).toHaveLength(1);
  });
  it("words the label for one question", () => {
    expect(stripLabel(1, 0, 0, 1)).toBe("Progress: 0 of up to 1 question answered, now on question 1.");
  });
});

const dot = (o: Partial<MugguDot> = {}): MugguDot => ({ topic_id: "t1", topic: "SQL", difficulty: 3, score: null, followup: false, state: "answered", ...o });

describe("staff thumbnail", () => {
  it("sizes score dots on one fixed scale", () => {
    expect(scoreRadius(0)).toBe(1.5);
    expect(scoreRadius(1)).toBe(4);
    expect(scoreRadius(2)).toBe(4);
    expect(scoreRadius(null)).toBeLessThan(scoreRadius(0.5));
  });
  it("lays questions out serpentine with follow-ups on their question", () => {
    const trail = [dot({ score: 1, state: "graded" }), dot({ followup: true, score: 0.5, state: "graded" }), dot(), dot(), dot({ state: "current" })];
    const m = thumbModel(trail, 2);
    expect(m.dots.map((d) => d.n)).toEqual([1, 1, 2, 3, 4]);
    expect(m.dots[1]).toMatchObject({ x: m.dots[0]!.x, y: m.dots[0]!.y });
    // Row two runs right to left.
    expect(m.dots[3]!.x).toBeGreaterThan(m.dots[4]!.x);
    expect(m.path.startsWith("M ")).toBe(true);
  });
  it("does not draw the line through skipped questions at the end", () => {
    const m = thumbModel([dot(), dot(), dot({ state: "skipped" })], 6);
    expect(m.path.split("L")).toHaveLength(2);
  });
  it("describes each dot and the whole session in words", () => {
    expect(dotLine({ ...dot({ score: 0.72, state: "graded" }), n: 2 })).toBe("Question 2: SQL, difficulty 3, 7.2/10");
    expect(dotLine({ ...dot({ followup: true, state: "current" }), n: 2 })).toBe("Follow-up to question 2: SQL, difficulty 3, being answered");
    expect(thumbSummary([])).toBe("No questions yet");
    expect(thumbSummary([dot({ score: 0.6, state: "graded" }), dot({ followup: true, score: 0.8, state: "graded" }), dot({ state: "skipped" })])).toBe(
      "2 questions, 1 follow-up, 1 skipped, average 7.0/10 so far",
    );
  });
});
