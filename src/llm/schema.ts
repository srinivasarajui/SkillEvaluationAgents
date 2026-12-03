import { z } from "zod";

/** Keywords every provider's structured-output mode understands. Others are stripped (zod still validates them). */
const KEEP = new Set([
  "type", "properties", "required", "additionalProperties", "items", "enum", "const", "anyOf", "description",
]);

function clean(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(clean);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === "oneOf") out.anyOf = clean(v);
    else if (k === "properties" && v && typeof v === "object") {
      out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, clean(pv)]));
    } else if (KEEP.has(k)) out[k] = clean(v);
  }
  return out;
}

/** Zod schema → a conservative JSON Schema accepted by Workers AI, Claude structured outputs and OpenAI-style APIs. */
export function toLlmSchema(schema: z.ZodType): Record<string, unknown> {
  return clean(z.toJSONSchema(schema, { io: "output", unrepresentable: "any" })) as Record<string, unknown>;
}

/** Extract a JSON value from a model response that may already be an object, or text with fences/prose. */
export function extractJson(raw: unknown): unknown {
  if (raw !== null && typeof raw === "object") return raw;
  if (typeof raw !== "string" || !raw.trim()) throw new Error("model returned no content");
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
    throw new Error("model output was not valid JSON");
  }
}
