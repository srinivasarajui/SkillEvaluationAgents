import type { Principal } from "./auth/principal";
import type { StaffAgent } from "./agents/staff/agent";

export interface Env {
  DB: D1Database;
  AI: Ai;
  EVALUATION_WORKFLOW: Workflow<EvaluationParams>;
  /** Optional Cloudflare Email Service binding ("send_email" in wrangler.jsonc). */
  EMAIL?: SendEmail;
  /** Private R2 bucket for consented proctoring snapshots (90-day purge by cron). */
  SNAPSHOTS: R2Bucket;
  /** Multi-level question bank generation (src/workflows/bankBuild.ts). */
  BANK_BUILD_WORKFLOW: Workflow<BankBuildParams>;
  /** Staff chat assistants (Agents SDK), one Durable Object per thread, named "<userId>:<threadId>". */
  STAFF_AGENT: DurableObjectNamespace<StaffAgent>;
  /**
   * LLM Calibrator switch: "off" (default; the engine decides), "on" (the agent proposes, code validates,
   * the engine is the fallback). "shadow" is reserved. A test's agent_runtime column overrides it.
   */
  AGENT_RUNTIME?: AgentRuntime;

  /** Agent → model mapping, "provider:model" (see src/llm/router.ts). */
  LLM_DEFAULT?: string;
  LLM_GENERATOR?: string;
  LLM_GRADER?: string;
  LLM_REPORTER?: string;
  /** Optional per-role models for the new agents; each falls back to LLM_DEFAULT. */
  LLM_CALIBRATOR?: string;
  LLM_SCOPE_JUDGE?: string;
  LLM_STEWARD?: string;
  LLM_STAFF?: string;
  /** AI Gateway name. Workers AI calls are routed through it when set; required for anthropic / gateway-compat. */
  AI_GATEWAY_ID?: string;
  /** Token for an authenticated gateway (sent as cf-aig-authorization). Secret. */
  AI_GATEWAY_TOKEN?: string;
  /** Anthropic key (BYOK). Omit when the key is stored in the gateway or Unified Billing is used. Secret. */
  ANTHROPIC_API_KEY?: string;
  /** Provider key for gateway-compat, if the gateway doesn't hold it. Secret. */
  GATEWAY_PROVIDER_API_KEY?: string;

  INVITE_TTL_DAYS?: string;
  /** Break-glass / automation bearer key for /api/admin: acts with every permission. Secret, optional. */
  ADMIN_API_KEY?: string;

  // ---- Sign-in (Better Auth) ----
  /** Signs session cookies and derives account links. 32+ random bytes. Secret, required for sign-in. */
  BETTER_AUTH_SECRET?: string;
  /** Public origin of the app, e.g. https://ardhamaindha.example.com (links in emails, OAuth callbacks). Defaults to the request origin. */
  AUTH_BASE_URL?: string;
  /** Optional sign-in page video: a YouTube link, a same-origin path or an https video file. Empty = none. */
  LOGIN_VIDEO_URL?: string;
  /** Optional caption/transcript shown under the sign-in video. */
  LOGIN_VIDEO_CAPTION?: string;
  /** Extra origins allowed to call the API with cookies, comma-separated (e.g. a Vite dev server). */
  TRUSTED_ORIGINS?: string;
  /** "off" disables Better Auth's sign-in rate limiting (not recommended outside tests). */
  AUTH_RATE_LIMIT?: string;
  /** SSO: enabled only when both id and secret are set. Secrets. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  MICROSOFT_CLIENT_ID?: string;
  MICROSOFT_CLIENT_SECRET?: string;
  /** Entra ID tenant: "common" (default), "organizations", or a tenant id to allow only your organisation. */
  MICROSOFT_TENANT_ID?: string;

  // ---- Email ----
  /** Sender, e.g. "Ardhamaindha? <no-reply@example.com>". Required for Resend and the EMAIL binding. */
  MAIL_FROM?: string;
  /** Resend API key. Secret, optional. Without any provider, emails are printed to the console in local development only. */
  RESEND_API_KEY?: string;
  /**
   * Console fallback when no email provider is configured: "on" prints emails (and their links) to the
   * Worker console, "off" never does. Unset: only for localhost origins. Never "on" in production.
   */
  MAIL_CONSOLE?: string;
}

export type AgentRuntime = "off" | "shadow" | "on";

export interface BankBuildParams {
  /** bank_builds.id; the plan and progress live in D1. */
  buildId: string;
}

export interface EvaluationParams {
  sessionId: string;
  /** Re-run AI grading for items that were already AI-graded. */
  regrade?: boolean;
}

export type AppEnv = { Bindings: Env; Variables: { principal: Principal | null } };

// The Agents SDK types its classes against the global Cloudflare.Env; make it this app's Env.
type AppBindings = Env;
declare global {
  namespace Cloudflare {
    interface Env extends AppBindings {}
  }
}
