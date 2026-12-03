import type { Env } from "../../env";
import { LlmError, type LlmJsonRequest, type LlmProvider, type LlmResult } from "../types";

/**
 * Any provider behind AI Gateway's OpenAI-compatible endpoint. Model names are
 * "<provider>/<model>", e.g. "openai/gpt-5.2" or "google-ai-studio/gemini-3-pro".
 * Use the `anthropic` provider for Claude models.
 */
export const gatewayCompatProvider: LlmProvider = {
  id: "gateway-compat",
  async completeJson(env: Env, model: string, req: LlmJsonRequest): Promise<LlmResult> {
    if (!env.AI_GATEWAY_ID) throw new LlmError("AI_GATEWAY_ID must be set to use the gateway-compat provider", false);
    // "compat" is not a getUrl() provider: take the gateway's base URL (.../v1/{account}/{gateway}) and add the
    // OpenAI-compatible path, .../compat/chat/completions.
    const base = `${(await env.AI.gateway(env.AI_GATEWAY_ID).getUrl()).replace(/\/$/, "")}/compat`;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (env.AI_GATEWAY_TOKEN) headers["cf-aig-authorization"] = `Bearer ${env.AI_GATEWAY_TOKEN}`;
    if (env.GATEWAY_PROVIDER_API_KEY) headers.Authorization = `Bearer ${env.GATEWAY_PROVIDER_API_KEY}`;

    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        max_tokens: req.maxTokens,
        messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }, ...(req.history ?? [])],
        response_format: { type: "json_schema", json_schema: { name: req.schemaName, schema: req.jsonSchema, strict: true } },
      }),
    });
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 300);
      throw new LlmError(`AI Gateway (${model}) error ${res.status}: ${detail}`, res.status >= 500 || res.status === 429);
    }
    const data = (await res.json()) as {
      choices?: { message?: { content?: string }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    if (data.choices?.[0]?.finish_reason === "length") throw new LlmError("output was truncated (max_tokens)");
    return {
      output: data.choices?.[0]?.message?.content,
      usage: { inputTokens: data.usage?.prompt_tokens, outputTokens: data.usage?.completion_tokens },
    };
  },
};
