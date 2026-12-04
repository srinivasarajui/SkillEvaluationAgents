import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { resolveModel, runAgent } from "../src/llm/router";
import { extractJson, toLlmSchema } from "../src/llm/schema";
import { LlmError } from "../src/llm/types";

describe("model adapter", () => {
  it("resolves per-agent overrides, then the default", () => {
    const e = { ...env, LLM_DEFAULT: "workers-ai:@cf/openai/gpt-oss-120b", LLM_GRADER: "anthropic:claude-opus-5-5" };
    expect(resolveModel(e, "grader")).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5" });
    expect(resolveModel(e, "generator")).toMatchObject({ provider: "workers-ai", model: "@cf/openai/gpt-oss-120b" });
    expect(resolveModel({ ...env, LLM_DEFAULT: "" }, "reporter").spec).toBe("workers-ai:@cf/openai/gpt-oss-120b");
    expect(() => resolveModel({ ...env, LLM_DEFAULT: "nope:x" }, "grader")).toThrow(LlmError);
  });

  it("produces a portable JSON schema (strict objects, no unsupported keywords)", () => {
    const s = toLlmSchema(z.object({ a: z.number().min(0).max(1), b: z.array(z.string()).min(2), c: z.enum(["x"]).nullable() }));
    expect(s).toEqual({
      type: "object",
      properties: {
        a: { type: "number" },
        b: { type: "array", items: { type: "string" } },
        c: { anyOf: [{ type: "string", enum: ["x"] }, { type: "null" }] },
      },
      required: ["a", "b", "c"],
      additionalProperties: false,
    });
  });

  it("extracts JSON from fenced or chatty text", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! {"a":2} hope that helps')).toEqual({ a: 2 });
    expect(() => extractJson("no json here")).toThrow();
  });

  it("validates agent output and surfaces invalid output as an error", async () => {
    const schema = z.object({ score: z.number().min(0).max(1) });
    await expect(runAgent(env, { role: "grader", system: "", user: "", schemaName: "x", schema, maxTokens: 10, mock: () => ({ score: 0.4 }) })).resolves.toEqual({ score: 0.4 });
    await expect(runAgent(env, { role: "grader", system: "", user: "", schemaName: "x", schema, maxTokens: 10, mock: () => ({ score: 7 }) })).rejects.toThrow(/invalid output/);
  });
});
