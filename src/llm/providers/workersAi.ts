import type { Env } from "../../env";
import { LlmError, type LlmJsonRequest, type LlmProvider, type LlmResult } from "../types";

/**
 * Reasoning models (gpt-oss) count their reasoning tokens against max_tokens. The agents size maxTokens for the
 * JSON answer only, so add headroom for reasoning by effort level; otherwise long answers end with finish_reason
 * "length".
 */
const REASONING_MODEL = /^@cf\/openai\/gpt-oss/;
const REASONING_HEADROOM = { low: 2000, medium: 6000, high: 12000 } as const;

/** Older Workers AI models take `response_format.json_schema` as the bare schema and return `{ response }`. */
const LEGACY_JSON_MODE = /^@cf\/meta\/llama-3|^@hf\//;

export const workersAiProvider: LlmProvider = {
  id: "workers-ai",
  async completeJson(env: Env, model: string, req: LlmJsonRequest): Promise<LlmResult> {
    const messages = [
      { role: "system", content: req.system },
      { role: "user", content: req.user },
      ...(req.history ?? []),
    ];
    const legacy = LEGACY_JSON_MODE.test(model);
    const reasoning = REASONING_MODEL.test(model);
    const effort = req.effort ?? "medium";
    const inputs: Record<string, unknown> = {
      messages,
      max_tokens: reasoning ? req.maxTokens + REASONING_HEADROOM[effort] : req.maxTokens,
      response_format: legacy
        ? { type: "json_schema", json_schema: req.jsonSchema }
        : { type: "json_schema", json_schema: { name: req.schemaName, schema: req.jsonSchema, strict: true } },
    };
    // gpt-oss reasons by default; keep effort proportionate to the task.
    if (reasoning) inputs.reasoning_effort = effort;

    let result: unknown;
    try {
      result = await env.AI.run(
        model as keyof AiModels,
        inputs as never,
        env.AI_GATEWAY_ID ? { gateway: { id: env.AI_GATEWAY_ID } } : undefined,
      );
    } catch (e) {
      throw new LlmError(`Workers AI error: ${e instanceof Error ? e.message : String(e)}`);
    }

    const r = result as {
      response?: unknown;
      choices?: { message?: { content?: unknown }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const output = r?.choices?.[0]?.message?.content ?? r?.response;
    if (r?.choices?.[0]?.finish_reason === "length") throw new LlmError("Workers AI output was truncated (max_tokens)");
    return {
      output,
      usage: { inputTokens: r?.usage?.prompt_tokens, outputTokens: r?.usage?.completion_tokens },
    };
  },
};
