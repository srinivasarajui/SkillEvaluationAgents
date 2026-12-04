import { describe, expect, it } from "vitest";
import { END_TEST_COPY, finishedCopy } from "./finish";
import { HEARTBEAT_MS, IDLE_AFTER_MS, shouldBeat } from "./heartbeat";

describe("finished page copy", () => {
  it("ending early: says plainly there is no score and shows no report", () => {
    const c = finishedCopy({ end_kind: "ended_early", results_shared: false, report_available_to_you: true });
    expect(c.showReport).toBe(false);
    expect(c.body).toMatch(/no score/);
  });

  it("time up after walking away: a neutral thank-you, with no score or report", () => {
    const c = finishedCopy({ end_kind: "time_up", results_shared: false, report_available_to_you: true });
    expect(c).toMatchObject({ title: "Time is up. Thank you.", showReport: false });
    expect(`${c.title} ${c.body}`).not.toMatch(/score|left|walked/i);
  });

  it("time up while active and a completed test show the report when the test shares it", () => {
    expect(finishedCopy({ end_kind: "time_up", results_shared: true, report_available_to_you: true }).showReport).toBe(true);
    expect(finishedCopy({ end_kind: "completed", results_shared: true, report_available_to_you: true }).showReport).toBe(true);
    expect(finishedCopy({ end_kind: "completed", results_shared: true, report_available_to_you: false }).showReport).toBe(false);
  });

  it("the End test confirmation is calm and clear that ending now means no score", () => {
    expect(END_TEST_COPY.body).toMatch(/no score/);
    expect(END_TEST_COPY.confirm).toMatch(/without a score/);
    expect(`${END_TEST_COPY.title} ${END_TEST_COPY.body}`).not.toMatch(/!|warning|fail/i);
  });
});

describe("heartbeat", () => {
  it("beats only while the page is visible and the person was active in the last 2 minutes", () => {
    const now = 1_000_000;
    expect(shouldBeat(now, now - 10_000, true)).toBe(true);
    expect(shouldBeat(now, now - IDLE_AFTER_MS - 1, true)).toBe(false);
    expect(shouldBeat(now, now, false)).toBe(false);
    expect(HEARTBEAT_MS).toBeLessThan(IDLE_AFTER_MS);
  });
});
