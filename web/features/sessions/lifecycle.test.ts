import { describe, expect, it } from "vitest";
import { inviteBody } from "@/features/tests/invite-form";
import { decisionSummary, endKindLabel, endStateNote, minutesBetween } from "./lifecycle";

const base = { started_at: "2026-12-04T10:00:00.000Z", ended_at: "2026-12-04T10:12:30.000Z" };

describe("session end state for staff", () => {
  it("ended early: says where it stopped, the time used, and that there is no score", () => {
    const n = endStateNote({ ...base, end_kind: "ended_early" }, 4)!;
    expect(n.title).toBe("Ended early");
    expect(n.body).toMatch(/question 4/);
    expect(n.body).toMatch(/12\.5 minutes/);
    expect(n.body).toMatch(/no score/);
  });

  it("left without finishing: the score is for staff only", () => {
    expect(endStateNote({ ...base, end_kind: "left_without_finishing" }, null)!.body).toMatch(/staff only/);
  });

  it("other endings need no note", () => {
    expect(endStateNote({ ...base, end_kind: "completed" }, null)).toBeNull();
    expect(endStateNote({ ...base, end_kind: "time_up" }, null)).toBeNull();
    expect(endKindLabel("left_without_finishing")).toBe("Left without finishing");
    expect(minutesBetween(null, base.ended_at)).toBeNull();
  });
});

describe("calibration log line", () => {
  const d = {
    seq: 5, item_id: "i", source: "agent" as const, surprise: "harder" as const, reason: "r", fallback_reason: null, violations: [],
    recommended: { topic: "React", type: "mcq_single", difficulty: 3 }, target: { topic: "React", type: "mcq_single", difficulty: 4 },
    served: { question_id: "q", difficulty: 4, tier: "T1" }, model: null, latency_ms: null, created_at: "",
  };
  it("reads like 'engine suggested L3 · agent chose L4 (harder surprise) · served L4'", () => {
    expect(decisionSummary(d)).toBe("engine suggested L3 · agent chose L4 (harder surprise) · served L4");
    expect(decisionSummary({ ...d, source: "random", surprise: null, recommended: null })).toBe("random first question · target L4 · served L4");
  });
});

describe("invitation body", () => {
  it("leaves out empty cohort and team so the server defaults apply", () => {
    const v = { name: "A", email: "a@example.com", kind: "candidate" as const, delivery: "link" as const, notify: true };
    expect(inviteBody({ ...v, cohort_id: "", team_id: "" })).toEqual(v);
    expect(inviteBody({ ...v, cohort_id: "co_1", team_id: "tm_1" })).toEqual({ ...v, cohort_id: "co_1", team_id: "tm_1" });
  });
});
