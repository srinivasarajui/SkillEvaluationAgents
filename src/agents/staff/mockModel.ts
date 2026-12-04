import type {
  LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Content, LanguageModelV4Prompt, LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from "@ai-sdk/provider";
import { decide, type TranscriptEvent } from "./mockBrain";
import type { StaffMode } from "./modes";

/**
 * Deterministic AI SDK language model for the staff assistants (src/llm/providers/mock.ts style): used when
 * the staff model resolves to "mock:<anything>", so tests and offline development need no network.
 * "mock:fail" throws, to exercise error handling.
 */
export function createStaffMockModel(mode: StaffMode, variant = "mock"): LanguageModelV4 {
  const run = (options: LanguageModelV4CallOptions) => {
    if (variant === "fail") throw new Error("mock provider: forced failure");
    const decision = decide(mode, promptToEvents(options.prompt));
    const promptChars = JSON.stringify(options.prompt).length;
    const usage = makeUsage(Math.ceil(promptChars / 4), Math.ceil((decision.text.length + JSON.stringify(decision.toolCall ?? "").length) / 4));
    const toolCallId = `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    return { decision, usage, toolCallId };
  };

  return {
    specificationVersion: "v4",
    provider: "mock",
    modelId: `staff-${mode}`,
    supportedUrls: {},
    async doGenerate(options) {
      const { decision, usage, toolCallId } = run(options);
      const content: LanguageModelV4Content[] = [{ type: "text", text: decision.text }];
      if (decision.toolCall) {
        content.push({ type: "tool-call", toolCallId, toolName: decision.toolCall.toolName, input: JSON.stringify(decision.toolCall.input) });
      }
      return {
        content,
        finishReason: { unified: decision.toolCall ? "tool-calls" : "stop", raw: undefined },
        usage,
        warnings: [],
      };
    },
    async doStream(options) {
      const { decision, usage, toolCallId } = run(options);
      const parts: LanguageModelV4StreamPart[] = [
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "t1" },
        // Stream in a few chunks, like a real model.
        ...chunk(decision.text, 80).map((delta) => ({ type: "text-delta" as const, id: "t1", delta })),
        { type: "text-end", id: "t1" },
      ];
      if (decision.toolCall) {
        parts.push({ type: "tool-call", toolCallId, toolName: decision.toolCall.toolName, input: JSON.stringify(decision.toolCall.input) });
      }
      parts.push({ type: "finish", usage, finishReason: { unified: decision.toolCall ? "tool-calls" : "stop", raw: undefined } });
      return {
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          start(controller) {
            for (const p of parts) controller.enqueue(p);
            controller.close();
          },
        }),
      };
    },
  };
}

function chunk(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out.length ? out : [""];
}

function makeUsage(input: number, output: number): LanguageModelV4Usage {
  return {
    inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: output, text: output, reasoning: undefined },
  };
}

/** Flatten a model prompt into the events the mock script reads. */
export function promptToEvents(prompt: LanguageModelV4Prompt): TranscriptEvent[] {
  const events: TranscriptEvent[] = [];
  for (const m of prompt) {
    if (m.role === "user") {
      const text = m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
      events.push({ kind: "user", text });
    } else if (m.role === "assistant") {
      const text = m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
      if (text) events.push({ kind: "assistant", text });
      for (const p of m.content) {
        if (p.type === "tool-call") events.push({ kind: "tool-call", toolName: p.toolName, input: p.input });
        if (p.type === "tool-result") events.push(toolResultEvent(p.toolName, p.output));
      }
    } else if (m.role === "tool") {
      for (const p of m.content) {
        if (p.type === "tool-result") events.push(toolResultEvent(p.toolName, p.output));
        else if (p.type === "tool-approval-response" && !p.approved) {
          events.push({ kind: "tool-result", toolName: lastToolName(events), outcome: "denied", output: null });
        }
      }
    }
  }
  return events;
}

function lastToolName(events: TranscriptEvent[]): string {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.kind === "tool-call") return e.toolName;
  }
  return "";
}

function toolResultEvent(toolName: string, output: { type: string; value?: unknown }): TranscriptEvent {
  switch (output.type) {
    case "execution-denied":
      return { kind: "tool-result", toolName, outcome: "denied", output: null };
    case "error-text":
    case "error-json":
      // AI SDK 7 sends a denied approval to the model as an error text.
      if (typeof output.value === "string" && /execution denied/i.test(output.value)) {
        return { kind: "tool-result", toolName, outcome: "denied", output: null };
      }
      return { kind: "tool-result", toolName, outcome: "error", output: { error: typeof output.value === "string" ? output.value : JSON.stringify(output.value) } };
    case "json": {
      const v = output.value as { ok?: boolean } | null;
      return { kind: "tool-result", toolName, outcome: v && v.ok === false ? "error" : "ok", output: v };
    }
    default:
      return { kind: "tool-result", toolName, outcome: "ok", output: output.value ?? null };
  }
}
