/** Polling for a test taker's report, shared by the take page and My tests. */
export const REPORT_POLL_MS = 3000;
/** After this many polls (about three minutes) the page stops and says the team will follow up. */
export const REPORT_POLLS = 60;

export interface PendingReport {
  ready: boolean;
  /** "failed": the evaluation could not finish; the team shares results instead. */
  evaluation?: "pending" | "failed" | "done" | null;
}

/** True when the page should stop saying "being prepared": the evaluation failed, or polling gave up. */
export function reportDelayed(data: PendingReport | undefined, dataUpdateCount: number): boolean {
  return !!data && !data.ready && (data.evaluation === "failed" || dataUpdateCount >= REPORT_POLLS);
}

/** refetchInterval for a report query: poll while it is being prepared, up to REPORT_POLLS times. */
export function reportRefetchInterval(query: { state: { data?: PendingReport; dataUpdateCount: number } }): number | false {
  const { data, dataUpdateCount } = query.state;
  return data && !data.ready && !reportDelayed(data, dataUpdateCount) ? REPORT_POLL_MS : false;
}
