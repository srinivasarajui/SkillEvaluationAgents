import { describe, expect, it } from "vitest";
import { buildProgress, hasPendingApproval, inputLines, toolView } from "./chat-model";

const draftInput = { title: "Frontend screen", purpose: "hiring", topics: [{ name: "React", subtopics: ["Hooks"] }], duration_minutes: 30, proctoring_level: "camera" };

describe("toolView", () => {
  it("an approval request becomes a pending card with what will be written", () => {
    const v = toolView({ type: "tool-create_draft_test", toolCallId: "c1", state: "approval-requested", input: draftInput, approval: { id: "ap1" } });
    expect(v).toEqual({
      kind: "pending",
      title: "Create this draft test?",
      approvalId: "ap1",
      lines: ["Title: Frontend screen", "Purpose: hiring", "Topics: React (Hooks)", "Time: 30 minutes", "Proctoring: camera and browser signals"],
    });
  });

  it("a created draft links to the test; a started build carries its id", () => {
    expect(toolView({ type: "tool-create_draft_test", toolCallId: "c1", state: "output-available", input: draftInput, output: { ok: true, test_id: "ts_1" } }))
      .toMatchObject({ kind: "done", link: { to: "/admin/tests/ts_1" } });
    expect(toolView({ type: "tool-start_bank_build", toolCallId: "c2", state: "output-available", input: {}, output: { ok: true, build_id: "bb_1" } }))
      .toMatchObject({ kind: "done", buildId: "bb_1" });
  });

  it("refusals, errors and changes read calmly", () => {
    expect(toolView({ type: "tool-create_draft_test", toolCallId: "c1", state: "output-available", output: { ok: false, error: 'You need the "tests.manage" permission for this.' } }))
      .toEqual({ kind: "failed", title: "The draft test was not created", message: 'You need the "tests.manage" permission for this.' });
    expect(toolView({ type: "tool-start_bank_build", toolCallId: "c1", state: "output-denied" })).toMatchObject({ kind: "changed" });
    expect(toolView({ type: "tool-start_bank_build", toolCallId: "c1", state: "approval-responded", approval: { id: "a", approved: true } })).toMatchObject({ kind: "working" });
  });
});

describe("helpers", () => {
  it("build plan lines", () => {
    expect(inputLines("start_bank_build", { topic: "React", subtopics: ["Hooks"], count: 8, levels: [2, 3], question_types: ["mcq_single", "text"] })).toEqual([
      "Topic: React (Hooks)", "Questions: 8", "Difficulty: levels 2, 3", "Types: single choice, open text",
    ]);
  });

  it("knows when the composer must wait", () => {
    expect(hasPendingApproval([{ parts: [{ type: "text" }] }])).toBe(false);
    expect(hasPendingApproval([{ parts: [{ type: "tool-x", toolCallId: "c", state: "approval-requested" } as never] }])).toBe(true);
  });

  it("build progress", () => {
    expect(buildProgress({ status: "running", total: 8, made: 2, rejected: 0 })).toEqual({ fraction: 0.25, text: "Making questions: 2 of 8." });
    expect(buildProgress({ status: "completed", total: 8, made: 8 })).toMatchObject({ fraction: 1, text: "Done: 8 draft questions ready for review." });
  });
});
