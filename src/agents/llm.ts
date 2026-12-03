import type { z } from "zod";
import type { Env } from "../env";

export class AgentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentError";
  }
}

export interface JsonCallOptions<T> {
  agent: string;
  system: string;
  user: string;
  /** Zod schema used to validate the model's output. */
  schema: z.ZodType<T>;
  /** JSON Schema passed to Workers AI JSON mode to constrain the output. */
  jsonSchema: Record<string, unknown>;
  /** Deterministic output for AI_MODE=mock (offline dev and tests). */
  mock: () => T;
  maxTokens?: number;
  temperature?: number;
}

/** Pull a JSON value out of a model response that may be an object, or text with fences/prose. */
export function extractJson(raw: unknown): unknown {
  if (raw !== null && typeof raw === "object") return raw;
  if (typeof raw !== "string") throw new AgentError("Model returned no content");
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(text);
  } catch {
    const start = text.search(/[[{]/);
    const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        /* fall through */
      }
    }
    throw new AgentError("Model output was not valid JSON");
  }
}

/**
 * Run a chat completion on Workers AI that must return JSON matching `schema`.
 * Retries once, telling the model what was wrong, before giving up.
 */
export async function callJson<T>(env: Env, opts: JsonCallOptions<T>): Promise<T> {
  if (env.AI_MODE === "mock") return opts.schema.parse(opts.mock());

  const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
    { role: "system", content: opts.system },
    { role: "user", content: opts.user },
  ];

  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    if (lastError) {
      messages.push({
        role: "user",
        content: `Your previous reply was rejected: ${lastError}. Reply again with ONLY valid JSON matching the schema.`,
      });
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = (await env.AI.run(env.AI_MODEL as any, {
      messages,
      max_tokens: opts.maxTokens ?? 2048,
      temperature: opts.temperature ?? 0.2,
      response_format: { type: "json_schema", json_schema: opts.jsonSchema },
    } as any)) as { response?: unknown };

    try {
      const parsed = opts.schema.safeParse(extractJson(result?.response));
      if (parsed.success) return parsed.data;
      lastError = parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ");
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
    }
    messages.push({ role: "assistant", content: JSON.stringify(result?.response ?? "").slice(0, 4000) });
  }
  throw new AgentError(`${opts.agent} agent failed: ${lastError}`);
}
