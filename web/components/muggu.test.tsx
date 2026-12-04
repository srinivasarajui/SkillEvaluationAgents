import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { MugguStrip, MugguThumb } from "./muggu";

describe("MugguStrip", () => {
  it("is an image whose name says how far along the person is, with the current dot and a follow-up loop", () => {
    const { container } = render(
      <MugguStrip progress={{ planned: 4, trail: [{ followup: false, state: "answered" }, { followup: false, state: "answered" }, { followup: true, state: "current" }] }} />,
    );
    expect(screen.getByRole("img", { name: "Progress: 1 of up to 4 questions answered, 1 follow-up, now on question 2." })).toBeTruthy();
    expect(container.querySelectorAll("[data-state]")).toHaveLength(4);
    expect(container.querySelector('[data-state="current"]')).toBeTruthy();
    expect(container.querySelectorAll("[data-loop]")).toHaveLength(1);
    expect(container.querySelectorAll(".muggu-draw")).toHaveLength(1);
  });
});

describe("MugguThumb", () => {
  it("names the session in words and reveals each dot on focus", async () => {
    render(
      <MugguThumb
        label="Asha's questions"
        trail={[
          { topic_id: "t1", topic: "SQL", difficulty: 3, score: 0.8, followup: false, state: "graded" },
          { topic_id: "t2", topic: "JavaScript", difficulty: 2, score: null, followup: false, state: "current" },
        ]}
      />,
    );
    const button = screen.getByRole("button", { name: "Asha's questions: 2 questions, average 8.0/10 so far" });
    await userEvent.tab();
    expect(document.activeElement).toBe(button);
    expect((await screen.findAllByText("Question 2: JavaScript, difficulty 2, being answered")).length).toBeGreaterThan(0);
  });
});
