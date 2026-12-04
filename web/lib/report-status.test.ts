import { describe, expect, it } from "vitest";
import { REPORT_POLL_MS, REPORT_POLLS, reportDelayed, reportRefetchInterval } from "./report-status";

const q = (data: { ready: boolean; evaluation?: "pending" | "failed" | "done" | null } | undefined, dataUpdateCount = 1) => ({ state: { data, dataUpdateCount } });

describe("report polling", () => {
  it("polls while the evaluation is pending", () => {
    expect(reportRefetchInterval(q({ ready: false, evaluation: "pending" }))).toBe(REPORT_POLL_MS);
    expect(reportDelayed({ ready: false, evaluation: "pending" }, 1)).toBe(false);
  });

  it("stops at once, and says so, when the evaluation failed", () => {
    expect(reportRefetchInterval(q({ ready: false, evaluation: "failed" }))).toBe(false);
    expect(reportDelayed({ ready: false, evaluation: "failed" }, 1)).toBe(true);
  });

  it("gives up after REPORT_POLLS polls instead of showing 'being prepared' forever", () => {
    expect(reportRefetchInterval(q({ ready: false, evaluation: "pending" }, REPORT_POLLS))).toBe(false);
    expect(reportDelayed({ ready: false, evaluation: "pending" }, REPORT_POLLS)).toBe(true);
  });

  it("stops once the report is ready", () => {
    expect(reportRefetchInterval(q({ ready: true, evaluation: "done" }))).toBe(false);
    expect(reportDelayed({ ready: true, evaluation: "done" }, REPORT_POLLS)).toBe(false);
  });
});
