import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { inviteBody } from "@/features/tests/invite-form";
import type { SessionDetail } from "@/lib/queries";
import { detailTabs, SessionDetails } from "./session-details";
import { scopeCheckCounts, scopeLine } from "./session-scope";

const ITEMS = [
  { id: "it_1", seq: 1, question_id: "q_1", topic: "React", subtopic: "Hooks", scope_check: "pass" },
  { id: "it_2", seq: 2, question_id: "q_2", topic: "React", subtopic: null, scope_check: "pending" },
  { id: "it_3", seq: 3, question_id: null, topic: "React", subtopic: null, scope_check: null },
];

const DETAIL = {
  session: { cohort_name: "Drive", team_name: null },
  items: ITEMS,
  calibration: [],
  exposure: { window_days: 90, soft_cap: 3, questions: [] },
  scope: { version: 2, frozen: true, topics: [{ topic: "React", open: false, includes: ["React 19"], excludes: ["Redux"], not_named: [] }] },
} as unknown as SessionDetail;

describe("session details tabs", () => {
  it("lists integrity first only when there is something to show", () => {
    expect(detailTabs(true).map((t) => t.value)).toEqual(["integrity", "choice", "exposure", "scope"]);
    expect(detailTabs(false).map((t) => t.value)).toEqual(["choice", "exposure", "scope"]);
  });

  it("opens on the first tab and switches to the scope panel", () => {
    render(<SessionDetails detail={DETAIL} integrity={<p>Integrity panel</p>} />);
    expect(screen.getByRole("heading", { name: "More about this session" })).toBeTruthy();
    expect(screen.getByText("Integrity panel")).toBeTruthy();
    const scopeTab = screen.getByRole("tab", { name: "Scope" });
    fireEvent.mouseDown(scopeTab);
    fireEvent.click(scopeTab);
    expect(screen.getByText("React 19 · leaves out Redux")).toBeTruthy();
    expect(screen.getByText(/Fixed when the test was published \(version 2\)/)).toBeTruthy();
  });
});

describe("session scope", () => {
  it("counts served questions by scope check and words a topic line", () => {
    expect(scopeCheckCounts(ITEMS)).toEqual({ pass: 1, pending: 1 });
    expect(scopeLine({ topic: "SQL", open: true, includes: [], excludes: [], not_named: [] })).toBe("Any technology (no scope named)");
    expect(scopeLine({ topic: "SQL", open: false, includes: ["SQL"], excludes: ["MySQL", "PostgreSQL"], not_named: [] })).toBe("SQL · leaves out MySQL, PostgreSQL");
  });
});

describe("invite body", () => {
  const v = { name: "A", email: "a@example.com", kind: "candidate" as const, delivery: "link" as const, notify: true, cohort_id: "", team_id: "" };
  it("sends the proctoring override only when a level is chosen, with its reason", () => {
    expect(inviteBody({ ...v, proctoring_level: "", proctoring_override_reason: "" })).toEqual({ name: "A", email: "a@example.com", kind: "candidate", delivery: "link", notify: true });
    expect(inviteBody({ ...v, cohort_id: "co_1", proctoring_level: "off", proctoring_override_reason: "Screen reader" }))
      .toMatchObject({ cohort_id: "co_1", proctoring_level: "off", proctoring_override_reason: "Screen reader" });
  });
});
