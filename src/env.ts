export interface Env {
  DB: D1Database;
  AI: Ai;
  ASSETS: Fetcher;
  EVALUATION_WORKFLOW: Workflow<EvaluationParams>;
  AI_MODEL: string;
  /** "live" (Workers AI) or "mock" (deterministic offline output). */
  AI_MODE: string;
  INVITE_TTL_DAYS: string;
  ADMIN_API_KEY: string;
}

export interface EvaluationParams {
  attemptId: string;
  /** Re-run AI grading for answers that were already AI-graded. */
  regrade?: boolean;
}

export type AppEnv = { Bindings: Env };
