import type { Env } from "../env";

export type AgentRole = "generator" | "grader" | "reporter" | "calibrator" | "scope_judge";

export interface LlmJsonRequest {
  system: string;
  user: string;
  /** Short identifier for the output schema (some providers require a name). */
  schemaName: string;
  /** Provider-safe JSON Schema (see toLlmSchema). */
  jsonSchema: Record<string, unknown>;
  maxTokens: number;
  /** Reasoning depth hint; providers map it to their own knob where one exists. */
  effort?: "low" | "medium" | "high";
  /** Earlier turns for a corrective retry. */
  history?: { role: "user" | "assistant"; content: string }[];
}

export interface LlmResult {
  /** Parsed JSON object, or raw text containing JSON. */
  output: unknown;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface LlmProvider {
  readonly id: string;
  completeJson(env: Env, model: string, req: LlmJsonRequest, mock?: () => unknown): Promise<LlmResult>;
}

export class LlmError extends Error {
  constructor(message: string, readonly retryable = true) {
    super(message);
    this.name = "LlmError";
  }
}
