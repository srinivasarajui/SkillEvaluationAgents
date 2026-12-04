import Anthropic from "@anthropic-ai/sdk";
import type { Env } from "../../env";
import { LlmError, type LlmJsonRequest, type LlmProvider, type LlmResult } from "../types";

/** Models that support server-side refusal fallbacks (fallbacks: "default"). */
const FALLBACK_MODELS = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);

async function client(env: Env): Promise<Anthropic> {
  if (!env.AI_GATEWAY_ID) throw new LlmError("AI_GATEWAY_ID must be set to use the anthropic provider", false);
  const baseURL = await env.AI.gateway(env.AI_GATEWAY_ID).getUrl("anthropic");
  const headers: Record<string, string | null> = {};
  if (env.AI_GATEWAY_TOKEN) headers["cf-aig-authorization"] = `Bearer ${env.AI_GATEWAY_TOKEN}`;
  // Key stored in the gateway / Unified Billing: the gateway injects the provider key, so no key header may be
  // sent (the SDK would otherwise send its placeholder as Authorization). With BYOK the SDK sends the real key.
  if (!env.ANTHROPIC_API_KEY) {
    headers.authorization = null;
    headers["x-api-key"] = null;
  }
  return new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY ?? "gateway-managed",
    baseURL: baseURL.replace(/\/$/, ""),
    defaultHeaders: headers,
    maxRetries: 2,
  });
}

/** Claude through Cloudflare AI Gateway, using structured outputs for schema-valid JSON. */
export const anthropicGatewayProvider: LlmProvider = {
  id: "anthropic",
  async completeJson(env: Env, model: string, req: LlmJsonRequest): Promise<LlmResult> {
    const anthropic = await client(env);
    const messages: Anthropic.Beta.BetaMessageParam[] = [
      { role: "user", content: req.user },
      ...(req.history ?? []).map((m) => ({ role: m.role, content: m.content })),
    ];
    try {
      const response = await anthropic.beta.messages.create({
        model,
        max_tokens: Math.max(req.maxTokens, 4000), // leave room for adaptive thinking
        system: req.system,
        messages,
        output_config: { effort: req.effort ?? "medium", format: { type: "json_schema", schema: req.jsonSchema } },
        ...(FALLBACK_MODELS.has(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      });
      if (response.stop_reason === "refusal") throw new LlmError("Claude declined the request (refusal)", false);
      if (response.stop_reason === "max_tokens") throw new LlmError("Claude output was truncated (max_tokens)");
      const text = response.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
      return {
        output: text,
        usage: { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens },
      };
    } catch (e) {
      if (e instanceof LlmError) throw e;
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
        throw new LlmError(`Anthropic via AI Gateway: authentication failed (${e.status})`, false);
      }
      if (e instanceof Anthropic.BadRequestError) throw new LlmError(`Anthropic rejected the request: ${e.message}`, false);
      if (e instanceof Anthropic.APIError) throw new LlmError(`Anthropic API error ${e.status}: ${e.message}`);
      throw new LlmError(`Anthropic via AI Gateway failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  },
};
