/** What the person sees when the test is over (DECISIONS: ending a test early, walking away). */
export interface FinishedCopy {
  title: string;
  body: string;
  /** Whether to load and show the report (and score) for the person. */
  showReport: boolean;
}

export function finishedCopy(info: {
  end_kind: string | null;
  results_shared: boolean;
  report_available_to_you: boolean;
}): FinishedCopy {
  if (info.end_kind === "ended_early") {
    return {
      title: "Thank you. You ended the test.",
      body: "Because the test was ended early, there is no score. Your answers have been passed to the team.",
      showReport: false,
    };
  }
  if (info.end_kind === "time_up") {
    return {
      title: "Time is up. Thank you.",
      body: "Your answers have been submitted.",
      showReport: info.results_shared && info.report_available_to_you,
    };
  }
  return {
    title: "Thank you. Your assessment is complete.",
    body: "Your answers have been submitted for evaluation.",
    showReport: info.results_shared && info.report_available_to_you,
  };
}

/** The "End test" confirmation: calm and clear that ending now means no score. */
export const END_TEST_COPY = {
  title: "End the test now?",
  body: "If you end now, there will be no score for this test. Your answers so far are kept and shared with the team. You can't continue afterwards.",
  confirm: "End test without a score",
  cancel: "Keep going",
} as const;
