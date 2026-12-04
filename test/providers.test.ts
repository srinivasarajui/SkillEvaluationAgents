import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runAgent } from "../src/llm/router";

const schema = z.object({ score: z.number().min(0).max(1), feedback: z.string() });
const call = { role: "grader" as const, system: "sys", user: "grade this", schemaName: "grade", schema, maxTokens: 500, effort: "low" as const, mock: () => ({ score: 0, feedback: "" }) };

afterEach(() => vi.restoreAllMocks());

describe("workers-ai provider", () => {
  it("sends chat-completions JSON mode through the gateway and reads choices[0]", async () => {
    const run = vi.fn(async () => ({ choices: [{ message: { content: '{"score":0.8,"feedback":"ok"}' }, finish_reason: "stop" }] }));
    const fakeEnv = { ...env, LLM_GRADER: "workers-ai:@cf/openai/gpt-oss-120b", AI_GATEWAY_ID: "skill-eval", AI: { run } as unknown as Ai };
    await expect(runAgent(fakeEnv, call)).resolves.toEqual({ score: 0.8, feedback: "ok" });
    const [model, inputs, opts] = run.mock.calls[0] as unknown as [string, any, any];
    expect(model).toBe("@cf/openai/gpt-oss-120b");
    expect(inputs.response_format).toMatchObject({ type: "json_schema", json_schema: { name: "grade", strict: true } });
    expect(inputs.reasoning_effort).toBe("low");
    expect(inputs.max_tokens).toBe(500 + 2000); // answer budget + reasoning headroom for gpt-oss
    expect(opts).toEqual({ gateway: { id: "skill-eval" } });
  });

  it("supports legacy models ({ response }) and retries once on invalid output", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ response: { score: 3, feedback: "x" } })
      .mockResolvedValueOnce({ response: { score: 0.5, feedback: "fixed" } });
    const fakeEnv = { ...env, LLM_GRADER: "workers-ai:@cf/meta/llama-3.3-70b-instruct-fp8-fast", AI: { run } as unknown as Ai };
    await expect(runAgent(fakeEnv, call)).resolves.toEqual({ score: 0.5, feedback: "fixed" });
    expect(run).toHaveBeenCalledTimes(2);
    const retry = run.mock.calls[1]![1] as any;
    expect(retry.messages.at(-1).content).toMatch(/rejected/);
    expect(retry.response_format.json_schema.type).toBe("object"); // bare schema for legacy models
  });
});

describe("anthropic provider (AI Gateway)", () => {
  const gatewayAi = { gateway: (id: string) => ({ getUrl: async (p: string) => `https://gateway.ai.cloudflare.com/v1/acct/${id}/${p}` }) } as unknown as Ai;

  function stubAnthropic(body: Record<string, unknown>) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 }, ...body }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  }

  it("calls the gateway's Anthropic endpoint with structured outputs; no x-api-key when the gateway holds the key", async () => {
    const f = stubAnthropic({ content: [{ type: "text", text: '{"score":1,"feedback":"great"}' }] });
    const fakeEnv = { ...env, LLM_GRADER: "anthropic:claude-opus-5-5", AI_GATEWAY_ID: "skill-eval", AI_GATEWAY_TOKEN: "cf-token", ANTHROPIC_API_KEY: undefined, AI: gatewayAi };
    await expect(runAgent(fakeEnv, call)).resolves.toEqual({ score: 1, feedback: "great" });

    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toMatch(/^https:\/\/gateway\.ai\.cloudflare\.com\/v1\/acct\/skill-eval\/anthropic\/v1\/messages/);
    const headers = new Headers(init.headers);
    expect(headers.get("cf-aig-authorization")).toBe("Bearer cf-token");
    expect(headers.has("x-api-key")).toBe(false);
    expect(headers.has("authorization")).toBe(false);
    const sent = JSON.parse(init.body as string);
    expect(sent).toMatchObject({ model: "claude-opus-5-5", system: "sys", output_config: { effort: "low", format: { type: "json_schema" } }, fallbacks: "default" });
    expect(sent.output_config.format.schema.additionalProperties).toBe(false);
  });

  it("sends the BYOK key and treats a refusal as a non-retryable error", async () => {
    const f = stubAnthropic({ content: [], stop_reason: "refusal" });
    const fakeEnv = { ...env, LLM_GRADER: "anthropic:claude-sonnet-5-5", AI_GATEWAY_ID: "skill-eval", ANTHROPIC_API_KEY: "sk-test", AI: gatewayAi };
    await expect(runAgent(fakeEnv, call)).rejects.toThrow(/refusal/);
    expect(new Headers((f.mock.calls[0]![1] as RequestInit).headers).get("authorization")).toBe("Bearer sk-test");
  });

  it("requires a gateway id", async () => {
    await expect(runAgent({ ...env, LLM_GRADER: "anthropic:claude-opus-5-5", AI_GATEWAY_ID: "" }, call)).rejects.toThrow(/AI_GATEWAY_ID/);
  });
});

describe("gateway-compat provider", () => {
  it("calls {gateway base URL}/compat/chat/completions", async () => {
    const getUrl = vi.fn(async (p?: string) => `https://gateway.ai.cloudflare.com/v1/acct/skill-eval/${p ?? ""}`);
    const f = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '{"score":1,"feedback":"x"}' }, finish_reason: "stop" }] }), { status: 200 }));
    const fakeEnv = { ...env, LLM_GRADER: "gateway-compat:openai/gpt-5.2", AI_GATEWAY_ID: "skill-eval", AI: { gateway: () => ({ getUrl }) } as unknown as Ai };
    await expect(runAgent(fakeEnv, call)).resolves.toEqual({ score: 1, feedback: "x" });
    expect(getUrl).toHaveBeenCalledWith();
    expect(String(f.mock.calls[0]![0])).toBe("https://gateway.ai.cloudflare.com/v1/acct/skill-eval/compat/chat/completions");
  });
});
