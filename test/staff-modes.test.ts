import { describe, expect, it } from "vitest";
import { decide, type TranscriptEvent } from "../src/agents/staff/mockBrain";
import { promptToEvents } from "../src/agents/staff/mockModel";
import {
  agentName, apportion, keyLines, parseAgentName, parseFollowups, parseLevels, parseScope, parseSurprise, parseTopics, parseTypes,
  planBuild,
} from "../src/agents/staff/modes";

/** Pure parts of the staff assistants: parsers, plan apportionment and the offline script. */

describe("parsers", () => {
  it("topics with sub-topics", () => {
    expect(parseTopics("React (Hooks, State management); TypeScript")).toEqual({
      ok: true,
      value: [{ name: "React", subtopics: ["Hooks", "State management"] }, { name: "TypeScript", subtopics: [] }],
    });
    expect(parseTopics("  ").ok).toBe(false);
  });

  it("scope with labels, free text and none", () => {
    expect(parseScope("technologies: React 19, Vite; concepts: hooks; exclude: Redux, Zustand")).toEqual({
      ok: true,
      value: { technologies: ["React 19", "Vite"], concepts: ["hooks"], exclusions: ["Redux", "Zustand"] },
    });
    expect(parseScope("none")).toEqual({ ok: true, value: { technologies: [], concepts: [], exclusions: [] } });
    expect(parseScope("rendering and effects")).toMatchObject({ value: { concepts: ["rendering", "effects"] } });
  });

  it("levels, types, follow-ups and surprise rate", () => {
    expect(parseLevels("2-4")).toEqual({ ok: true, value: { levels: [2, 3, 4], spread: "range" } });
    expect(parseLevels("balanced")).toMatchObject({ value: { spread: "balanced" } });
    expect(parseLevels("hard ones").ok).toBe(false);
    expect(parseTypes("single choice and open text, 12")).toEqual({ ok: true, value: ["mcq_single", "text"] });
    expect(parseTypes("multiple answers, coding")).toEqual({ ok: true, value: ["mcq_multi", "coding"] });
    expect(parseFollowups("off")).toEqual({ ok: true, value: { followups_enabled: false, max_followups: 0 } });
    expect(parseSurprise("10%")).toEqual({ ok: true, value: 0.1 });
    expect(parseSurprise("0.2")).toEqual({ ok: true, value: 0.2 });
    expect(parseSurprise("30%").ok).toBe(false);
  });

  it("key lines only when every line names a known field", () => {
    expect(keyLines("duration: 30\nProctoring: camera")).toEqual([
      { field: "duration_minutes", key: "duration", value: "30", line: "duration: 30" },
      { field: "proctoring_level", key: "proctoring", value: "camera", line: "Proctoring: camera" },
    ]);
    expect(keyLines("Frontend: React basics")).toBeNull();
  });

  it("agent names carry the user and mode", () => {
    expect(parseAgentName(agentName("u_1", "test_builder"))).toEqual({ userId: "u_1", mode: "test_builder" });
    expect(parseAgentName("u_1:thread-1")).toEqual({ userId: "u_1", mode: null });
  });
});

describe("build plan", () => {
  it("apportions with at least one per cell and the exact total", () => {
    expect(apportion(10, [1, 1, 1])).toEqual([4, 3, 3]);
    expect(apportion(2, [1, 1, 1])).toEqual([1, 1, 0]);
    expect(apportion(10, [1, 2, 4, 2, 1]).reduce((a, b) => a + b, 0)).toBe(10);
  });

  it("spreads over sub-topics, types and levels", () => {
    const cells = planBuild({ subtopics: ["A", "B"], question_types: ["text"], levels: [2, 3], spread: "range", count: 8 });
    expect(cells).toEqual([
      { subtopic: "A", type: "text", level: 2, count: 2 },
      { subtopic: "A", type: "text", level: 3, count: 2 },
      { subtopic: "B", type: "text", level: 2, count: 2 },
      { subtopic: "B", type: "text", level: 3, count: 2 },
    ]);
    const balanced = planBuild({ subtopics: [], question_types: ["mcq_single"], levels: [1, 2, 3, 4, 5], spread: "balanced", count: 10 });
    expect(balanced.map((c) => c.count)).toEqual([1, 2, 4, 2, 1]);
  });
});

describe("offline script", () => {
  const u = (text: string): TranscriptEvent => ({ kind: "user", text });
  const a = (text: string): TranscriptEvent => ({ kind: "assistant", text });

  it("Question Author asks before it plans, and is deterministic", () => {
    const ev: TranscriptEvent[] = [u("hello")];
    const first = decide("question_author", ev);
    expect(first.toolCall).toBeUndefined();
    expect(decide("question_author", ev)).toEqual(first);
    ev.push(a(first.text), u("React (Hooks)"));
    const second = decide("question_author", ev);
    expect(second.text).toMatch(/^What is in scope\?/);
  });

  it("re-asks with a hint when an answer does not parse", () => {
    const d = decide("question_author", [
      u("hi"), a("Which topic should the questions cover?"), u("React"), a("What is in scope?"), u("none"),
      a("Which difficulty levels, from 1 (fundamentals) to 5 (expert)?"), u("hard ones"),
    ]);
    expect(d.text).toMatch(/^Please give levels from 1 to 5/);
    expect(d.text).toContain("Which difficulty levels");
  });

  it("starts over after a successful tool result", () => {
    const d = decide("test_builder", [
      u("title: X\npurpose: hiring\ntopics: React\nscope: none"),
      a('Reply "ok" to keep them'),
      u("ok"),
      { kind: "tool-call", toolName: "create_draft_test", input: {} },
      { kind: "tool-result", toolName: "create_draft_test", outcome: "ok", output: { ok: true, title: "X", url: "/admin/tests/t1" } },
    ]);
    expect(d.text).toContain("[X](/admin/tests/t1)");
    const next = decide("test_builder", [u("title: X\npurpose: hiring\ntopics: React\nscope: none"), a('Reply "ok" to keep them'), u("ok"),
      { kind: "tool-call", toolName: "create_draft_test", input: {} },
      { kind: "tool-result", toolName: "create_draft_test", outcome: "ok", output: {} }, a(d.text), u("thanks")]);
    expect(next.text).toBe("What should the test be called?");
  });

  it("reads denied approvals from the model prompt", () => {
    const events = promptToEvents([
      { role: "user", content: [{ type: "text", text: "hi" }] },
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "c1", toolName: "create_draft_test", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "c1", toolName: "create_draft_test", output: { type: "execution-denied" } }] },
    ]);
    expect(events.at(-1)).toMatchObject({ kind: "tool-result", outcome: "denied" });
  });
});
