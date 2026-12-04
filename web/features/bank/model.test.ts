import { describe, expect, it } from "vitest";
import {
  buildFormErrors, buildOutcome, buildProgress, cellState, coverageGrid, defaultBuildValues, describeCell, describeSpread, flagLabel,
  proposalEvidence, toBuildRequest,
} from "./model";

describe("build form", () => {
  it("turns a topic range build into a request", () => {
    const v = defaultBuildValues({ topic_id: "t1", count: 12 });
    expect(buildFormErrors(v)).toEqual({});
    expect(toBuildRequest(v)).toEqual({ target: "topic", topic_id: "t1", types: ["mcq_single", "text"], count: 12, spread: { mode: "range", min: 1, max: 5 } });
  });

  it("uses explicit counts and drops the count field", () => {
    const v = defaultBuildValues({ target: "subtopic", topic_id: "t1", subtopic_id: "s1", spread: "explicit", counts: [0, 2, 3, 2, 0], notes: "  campus hires  " });
    expect(toBuildRequest(v)).toEqual({ target: "subtopic", subtopic_id: "s1", types: ["mcq_single", "text"], spread: { mode: "explicit", counts: [0, 2, 3, 2, 0] }, notes: "campus hires" });
  });

  it("builds a test with its own types, or one type for a topic", () => {
    expect(toBuildRequest(defaultBuildValues({ target: "test", test_id: "x", types: [], spread: "balanced", center: 2 })))
      .toEqual({ target: "test", test_id: "x", count: 10, spread: { mode: "balanced", center: 2 } });
    expect(toBuildRequest(defaultBuildValues({ target: "type", type: "coding", topic_id: "t", spread: "gaps" })))
      .toEqual({ target: "type", topic_id: "t", type: "coding", spread: { mode: "gaps" } });
  });

  it("explains what is missing", () => {
    expect(buildFormErrors(defaultBuildValues())).toEqual({ topic_id: "Choose a topic" });
    expect(buildFormErrors(defaultBuildValues({ target: "test" })).test_id).toBe("Choose a test");
    expect(buildFormErrors(defaultBuildValues({ target: "type" }))).toEqual({ type: "Choose a question type", test_id: "Choose a test or a topic" });
    expect(buildFormErrors(defaultBuildValues({ topic_id: "t", count: 201 })).count).toBe("Choose 1 to 200");
    expect(buildFormErrors(defaultBuildValues({ topic_id: "t", spread: "explicit", counts: [0, 0, 0, 0, 0] })).counts).toBe("Ask for at least one question");
    expect(buildFormErrors(defaultBuildValues({ topic_id: "t", spread: "explicit", counts: [100, 101, 0, 0, 0] })).counts).toMatch(/at most 200/);
    expect(buildFormErrors(defaultBuildValues({ topic_id: "t", min: 4, max: 2 })).min).toBeTruthy();
    expect(buildFormErrors(defaultBuildValues({ topic_id: "t", types: [] })).types).toBe("Choose at least one type");
  });
});

describe("labels and progress", () => {
  it("describes spreads", () => {
    expect(describeSpread({ mode: "range", min: 1, max: 5 })).toBe("Levels 1–5");
    expect(describeSpread({ mode: "range", min: 3, max: 3 })).toBe("Level 3");
    expect(describeSpread({ mode: "explicit", counts: [0, 2, 3, 2, 0] })).toBe("2×L2, 3×L3, 2×L4");
    expect(describeSpread({ mode: "balanced" })).toBe("Balanced around level 3");
    expect(describeSpread({ mode: "gaps" })).toBe("Coverage gaps");
  });

  it("computes progress and outcome", () => {
    expect(buildProgress({ status: "running", batches: 4, batches_done: 1 })).toBe(25);
    expect(buildProgress({ status: "completed", batches: 4, batches_done: 3 })).toBe(100);
    expect(buildProgress({ status: "queued", batches: 0, batches_done: 0 })).toBe(0);
    expect(buildOutcome({ made: 12, flagged: 2, rejected: 1, total: 13 })).toBe("12 of 13 made · 2 to check · 1 not kept");
    expect(flagLabel("level_mismatch")).toBe("Level may be off");
    expect(flagLabel("something_new")).toBe("something new");
  });

  it("explains proposals with their evidence", () => {
    expect(proposalEvidence("relabel", { n: 20, observed: 4.236, se: 0.31 }, { from: 2, to: 4 })).toBe("Labelled level 2, but 20 answers suggest level 4.24 (± 0.31). Proposed: level 4.");
    expect(proposalEvidence("merge_duplicate", { similarity: 0.92 }, {})).toMatch(/^92% the same/);
    expect(proposalEvidence("fill_gap", { test: "React", active: 3, target: 15 }, { gap: 12 })).toBe("12 questions missing for React (3 active of 15 wanted).");
  });
});

describe("coverage grid", () => {
  const rows = [{ topic_id: "t", subtopic_id: "a" }, { topic_id: "t", subtopic_id: null }];
  const cell = (subtopic_id: string | null, type: string, difficulty: number, active: number, draft = 0, target = 3) => ({
    topic_id: "t", subtopic_id, type, difficulty, active, draft, target, gap: Math.max(0, target - active - draft), resting: 0, exposures_90d: 0, flagged: 0, proposals: 0,
  });
  const cells = [cell("a", "text", 1, 2), cell("a", "mcq_single", 1, 3), cell(null, "text", 5, 0, 1)];

  it("sums cells over types or shows one type", () => {
    const all = coverageGrid(rows, cells, "all");
    expect(all[0]![0]).toMatchObject({ active: 5, target: 6, gap: 1 });
    expect(all[1]![4]).toMatchObject({ active: 0, draft: 1, gap: 2 });
    const text = coverageGrid(rows, cells, "text");
    expect(text[0]![0]).toMatchObject({ active: 2, target: 3, gap: 1 });
    expect(text[0]![1]).toMatchObject({ active: 0, target: 0 });
  });

  it("shades and describes cells", () => {
    const g = coverageGrid(rows, cells, "all");
    expect(cellState(g[0]![0]!)).toBe("thin");
    expect(cellState(g[0]![2]!)).toBe("empty");
    expect(cellState({ ...g[0]![0]!, gap: 0 })).toBe("full");
    expect(describeCell(g[1]![4]!, "Topic", 5)).toBe("Topic, level 5: 0 active of 3 wanted, 1 draft, 2 missing");
  });
});
