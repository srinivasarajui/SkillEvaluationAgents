import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReportView } from "./report-view";

const data = {
  overall_score: null,
  overall_level: null,
  topic_scores: [{ topic_id: "t1", name: "JavaScript", score: null, level: null }],
  report: null,
};

describe("ReportView", () => {
  it("shows the overall score out of 10", () => {
    render(<ReportView data={{ ...data, overall_score: 7.2, overall_level: "Proficient" }} audience="staff" />);
    expect(screen.getByText("/ 10 overall")).toBeTruthy();
    expect(screen.getByText("Proficient")).toBeTruthy();
  });

  it("says plainly that a test ended early has no score, without an empty score or topic bars", () => {
    render(<ReportView data={data} audience="staff" unscored />);
    expect(screen.getByText(/^No score\. The test was ended early/)).toBeTruthy();
    expect(screen.queryByText("/ 10 overall")).toBeNull();
    expect(screen.queryByText("JavaScript")).toBeNull();
  });
});
