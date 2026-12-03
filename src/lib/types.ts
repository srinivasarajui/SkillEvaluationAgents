export type QuestionType = "mcq" | "short_answer" | "coding";
export type AttemptStatus =
  | "invited" | "in_progress" | "submitted" | "evaluating" | "evaluated" | "revoked" | "expired" | "failed";
export type Level = "beginner" | "developing" | "proficient" | "advanced" | "expert";
export type Recommendation = "strong_yes" | "yes" | "lean_no" | "no";

export interface SkillRow {
  id: string;
  name: string;
  category: string;
  description: string;
  created_at: string;
}

export interface AssessmentRow {
  id: string;
  title: string;
  description: string;
  role: string;
  duration_minutes: number;
  pass_score: number;
  status: "draft" | "published" | "archived";
  created_at: string;
  updated_at: string;
}

export interface AssessmentSkillRow {
  assessment_id: string;
  skill_id: string;
  weight: number;
  target_difficulty: number;
}

export interface QuestionRow {
  id: string;
  assessment_id: string;
  skill_id: string;
  type: QuestionType;
  difficulty: number;
  prompt: string;
  options_json: string | null;
  correct_option: number | null;
  rubric: string;
  reference_answer: string;
  language: string | null;
  points: number;
  position: number;
  source: "manual" | "ai";
  created_at: string;
}

export interface AttemptRow {
  id: string;
  assessment_id: string;
  candidate_id: string;
  token_hash: string;
  status: AttemptStatus;
  invite_expires_at: string;
  started_at: string | null;
  deadline_at: string | null;
  submitted_at: string | null;
  evaluated_at: string | null;
  overall_score: number | null;
  passed: number | null;
  workflow_id: string | null;
  error: string | null;
  created_at: string;
}

export interface AnswerRow {
  id: string;
  attempt_id: string;
  question_id: string;
  response: string;
  selected_option: number | null;
  score: number | null;
  feedback: string | null;
  confidence: number | null;
  evaluated_by: "auto" | "ai" | "human" | null;
  evaluated_at: string | null;
  updated_at: string;
}

/** A question as stored/created, independent of DB columns. */
export interface QuestionInput {
  skill_id: string;
  type: QuestionType;
  difficulty: number;
  prompt: string;
  options?: string[] | null;
  correct_option?: number | null;
  rubric?: string;
  reference_answer?: string;
  language?: string | null;
  points?: number;
}
