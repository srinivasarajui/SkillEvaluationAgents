export interface Env {
  DB: D1Database;
  AI: Ai;
  ASSETS: Fetcher;
  EVALUATION_WORKFLOW: Workflow<EvaluationParams>;

  /** Agent → model mapping, "provider:model" (see src/llm/router.ts). */
  LLM_DEFAULT?: string;
  LLM_GENERATOR?: string;
  LLM_GRADER?: string;
  LLM_REPORTER?: string;
  /** AI Gateway name. Workers AI calls are routed through it when set; required for anthropic / gateway-compat. */
  AI_GATEWAY_ID?: string;
  /** Token for an authenticated gateway (sent as cf-aig-authorization). Secret. */
  AI_GATEWAY_TOKEN?: string;
  /** Anthropic key (BYOK). Omit when the key is stored in the gateway or Unified Billing is used. Secret. */
  ANTHROPIC_API_KEY?: string;
  /** Provider key for gateway-compat, if the gateway doesn't hold it. Secret. */
  GATEWAY_PROVIDER_API_KEY?: string;

  INVITE_TTL_DAYS?: string;
  ADMIN_API_KEY: string;
}

export interface EvaluationParams {
  sessionId: string;
  /** Re-run AI grading for items that were already AI-graded. */
  regrade?: boolean;
}

export type AppEnv = { Bindings: Env };
