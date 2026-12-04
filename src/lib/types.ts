export const QUESTION_TYPES = ["mcq_single", "mcq_multi", "text", "coding", "matching", "ordering"] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];
export const AUTO_GRADED: ReadonlySet<QuestionType> = new Set(["mcq_single", "mcq_multi", "matching", "ordering"]);

export const FOCUSES = ["knowledge", "application", "design", "best_practice", "debugging"] as const;
export type Focus = (typeof FOCUSES)[number];

export type SessionStatus =
  | "invited" | "in_progress" | "completed" | "evaluating" | "evaluated" | "failed" | "revoked" | "expired";

/**
 * Where the evaluation of an ended session stands, for the test taker: "pending" while it is being
 * evaluated, "failed" when the evaluation could not finish (the team shares results), "done" when the
 * report is ready. null while the test has not ended.
 */
export type EvaluationState = "pending" | "failed" | "done";
export function evaluationState(status: SessionStatus): EvaluationState | null {
  if (status === "evaluated") return "done";
  if (status === "failed") return "failed";
  if (status === "completed" || status === "evaluating") return "pending";
  return null;
}
export type EndReason = "finished_early" | "time_up" | "max_questions" | "exhausted";
/**
 * completed: the cap or the bank was reached; ended_early: the person chose "End test" (no score);
 * time_up: time ran out while the person was active (scored as usual); left_without_finishing: time ran out
 * after the person walked away (scored for staff only).
 */
export type EndKind = "completed" | "ended_early" | "time_up" | "left_without_finishing";
export type Recommendation = "strong_yes" | "yes" | "lean_no" | "no";

/* Canonical (bank) content and keys per type. Candidate-visible content vs. server-only key. */
export interface McqContent { options: string[] }
export interface McqSingleKey { correct: number }
export interface McqMultiKey { correct: number[] }
/** Bank form: right[i] is the correct match for left[i]; extra right items are distractors. */
export interface MatchingContent { left: string[]; right: string[] }
export interface MatchingKey { pairs: number[] } // presented form: left i ↔ shown right pairs[i]
/** Bank form: items are listed in the correct order. */
export interface OrderingContent { items: string[] }
export interface OrderingKey { order: number[] } // presented form: shown indices in correct order
export interface OpenKey { rubric: string; reference_answer: string }
export interface CodingContent { language: string; starter_code?: string }

export interface TopicRow {
  id: string;
  parent_id: string | null;
  name: string;
  description: string;
  created_at: string;
}

export interface QuestionRow {
  id: string;
  topic_id: string;
  subtopic_id: string | null;
  type: QuestionType;
  difficulty: number;
  focus: Focus;
  prompt: string;
  content_json: string;
  answer_key_json: string;
  status: "draft" | "active" | "retired";
  source: "manual" | "ai" | "ai_live";
  times_used: number;
  created_at: string;
  updated_at: string;
}

export interface TestRow {
  id: string;
  title: string;
  description: string;
  purpose: "hiring" | "internal";
  duration_minutes: number;
  start_difficulty: number;
  max_questions: number;
  question_types_json: string;
  source_mode: "hybrid" | "bank_only" | "ai_only";
  followups_enabled: number;
  max_followups: number;
  report_visibility: "evaluator" | "candidate_summary" | "candidate_full";
  status: "draft" | "published" | "archived";
  created_at: string;
  updated_at: string;
  proctoring_level: "off" | "browser" | "camera";
  /** Share of primary items from the 5th on that get a seeded surprise token (0–0.2). */
  surprise_rate: number;
  /** LLM Calibrator per test; null follows the AGENT_RUNTIME variable. */
  agent_runtime: "off" | "shadow" | "on" | null;
  default_cohort_id: string | null;
  exposure_window_days: number;
  exposure_soft_cap: number;
}

export interface TestTopicRow {
  test_id: string;
  topic_id: string;
  weight: number;
  subtopic_ids_json: string;
  position: number;
}

export interface SessionRow {
  id: string;
  test_id: string;
  person_id: string;
  token_hash: string;
  status: SessionStatus;
  invite_expires_at: string;
  started_at: string | null;
  deadline_at: string | null;
  ended_at: string | null;
  end_reason: EndReason | null;
  overall_score: number | null;
  evaluated_at: string | null;
  workflow_id: string | null;
  error: string | null;
  created_at: string;
  delivery: "link" | "account";
  account_token_hash: string | null;
  /** How the session ended, for people: see EndKind. */
  end_kind: EndKind | null;
  /** "default": the test's report visibility applies; "staff": scored, but only staff see it; "none": no score exists. */
  score_visibility: "default" | "staff" | "none";
  seed: string | null;
  scoring_version: number;
  last_activity_at: string | null;
  ended_item_id: string | null;
  cohort_id: string | null;
  team_id: string | null;
}

export interface ItemRow {
  id: string;
  session_id: string;
  seq: number;
  question_id: string | null;
  parent_item_id: string | null;
  topic_id: string;
  subtopic_id: string | null;
  type: QuestionType;
  difficulty: number;
  focus: Focus;
  prompt: string;
  content_json: string;
  answer_key_json: string;
  status: "presented" | "answered" | "graded" | "skipped";
  response_json: string | null;
  score: number | null;
  feedback: string | null;
  confidence: number | null;
  graded_by: "auto" | "ai" | "human" | null;
  presented_at: string;
  answered_at: string | null;
  graded_at: string | null;
}
