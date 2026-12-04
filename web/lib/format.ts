export const TYPE_LABELS: Record<string, string> = {
  mcq_single: "Multiple choice",
  mcq_multi: "Multiple answers",
  text: "Written answer",
  coding: "Coding",
  matching: "Matching",
  ordering: "Ordering",
  followup: "Follow-up",
};
export const QUESTION_TYPES = ["mcq_single", "mcq_multi", "text", "coding", "matching", "ordering"] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export const FOCUS_LABELS: Record<string, string> = {
  knowledge: "Knowledge",
  application: "Application",
  design: "Design",
  best_practice: "Best practice",
  debugging: "Debugging",
};
export const FOCUSES = ["knowledge", "application", "design", "best_practice", "debugging"] as const;

export const SOURCE_LABELS: Record<string, string> = { manual: "Written by staff", ai: "AI draft", ai_live: "AI, during a test" };

export const SOURCE_MODE_LABELS: Record<string, string> = {
  hybrid: "Bank first, AI fills gaps",
  bank_only: "Question bank only",
  ai_only: "AI only",
};

export const VISIBILITY_LABELS: Record<string, string> = {
  evaluator: "Evaluators only",
  candidate_summary: "Scores and summary",
  candidate_full: "Full report",
};

export const PURPOSE_LABELS: Record<string, string> = { hiring: "Hiring", internal: "Internal" };

export const END_REASON_LABELS: Record<string, string> = {
  finished_early: "Finished early",
  time_up: "Time ran out",
  max_questions: "All questions answered",
  exhausted: "All questions answered",
};

/** How a session ended, for staff (sessions.end_kind). */
export const END_KIND_LABELS: Record<string, string> = {
  completed: "Completed",
  ended_early: "Ended early",
  time_up: "Time ran out",
  left_without_finishing: "Left without finishing",
};

export const SURPRISE_LABELS: Record<string, string> = { harder: "Harder surprise", easier: "Easier surprise" };

/** Exposure selection tiers on the calibration log (architecture §5.3). */
export const TIER_LABELS: Record<string, string> = {
  T1: "Exact level, under the cap",
  T2: "Nearby level, under the cap",
  T3: "Exact level, over the cap",
  T4: "Nearby level, over the cap",
  live: "Written during the test",
};

export const RECOMMENDATION_LABELS: Record<string, string> = {
  strong_yes: "Strong yes",
  yes: "Yes",
  lean_no: "Lean no",
  no: "No",
};

type Tone = "default" | "secondary" | "outline" | "success" | "warning" | "info" | "destructive";

const STATUS: Record<string, { label: string; tone: Tone }> = {
  // sessions
  invited: { label: "Invited", tone: "outline" },
  in_progress: { label: "In progress", tone: "info" },
  completed: { label: "Completed", tone: "secondary" },
  evaluating: { label: "Evaluating", tone: "info" },
  evaluated: { label: "Evaluated", tone: "success" },
  failed: { label: "Evaluation failed", tone: "destructive" },
  revoked: { label: "Revoked", tone: "outline" },
  expired: { label: "Expired", tone: "outline" },
  ended: { label: "Finished", tone: "secondary" },
  // tests
  draft: { label: "Draft", tone: "warning" },
  published: { label: "Published", tone: "info" },
  archived: { label: "Archived", tone: "outline" },
  // questions
  active: { label: "Active", tone: "secondary" },
  retired: { label: "Retired", tone: "outline" },
  // invitations
  pending: { label: "Pending", tone: "info" },
  accepted: { label: "Accepted", tone: "secondary" },
  // items
  presented: { label: "Unanswered", tone: "outline" },
  answered: { label: "Answered", tone: "secondary" },
  graded: { label: "Graded", tone: "success" },
  skipped: { label: "Skipped", tone: "outline" },
};

export const statusInfo = (s: string) => STATUS[s] ?? { label: s.replace(/_/g, " "), tone: "outline" as Tone };

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export const formatDate = (iso: string | null | undefined) => (iso ? dateFmt.format(new Date(iso)) : "–");
export const formatDateTime = (iso: string | null | undefined) => (iso ? dateTimeFmt.format(new Date(iso)) : "–");

/** "3 min ago", "in 2 days" */
export function formatRelative(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "–";
  const diff = Date.parse(iso) - now;
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const abs = Math.abs(diff);
  if (abs < 60_000) return rtf.format(Math.round(diff / 1000), "second");
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), "minute");
  if (abs < 86_400_000) return rtf.format(Math.round(diff / 3_600_000), "hour");
  return rtf.format(Math.round(diff / 86_400_000), "day");
}

/** 0–10 score with one decimal, or an en dash. */
export const formatScore = (s: number | null | undefined) => (s === null || s === undefined ? "–" : (Math.round(s * 10) / 10).toString());
/** 0–1 fraction as a whole percentage. */
export const formatPercent = (x: number | null | undefined) => (x === null || x === undefined ? "–" : `${Math.round(x * 100)}%`);

/** Remaining seconds as m:ss (or h:mm:ss). */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** Spoken form for screen readers: "4 minutes 5 seconds". */
export function spokenDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  const parts = [];
  if (m) parts.push(`${m} minute${m === 1 ? "" : "s"}`);
  if (sec || !m) parts.push(`${sec} second${sec === 1 ? "" : "s"}`);
  return parts.join(" ");
}

/** The test's surprise rate for staff: "Up to 15% of questions", or "None" when surprises are off. */
export function surpriseLabel(rate: number | null | undefined): string {
  const r = rate ?? 0.15;
  return r > 0 ? `Up to ${Math.round(r * 100)}% of questions` : "None";
}
