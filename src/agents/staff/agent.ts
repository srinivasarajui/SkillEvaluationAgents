import { AIChatAgent } from "@cloudflare/ai-chat";
import { createUIMessageStream, createUIMessageStreamResponse } from "ai";

/** Placeholder reply until the Question Author and Test Builder personas land (WP E). */
export const STAFF_AGENT_PLACEHOLDER = "The assistant is not ready yet. You can still do everything from the console.";

/**
 * Staff chat assistant (Agents SDK `AIChatAgent`; the chat classes moved from `agents/ai-chat-agent` to
 * `@cloudflare/ai-chat`, and the React hook is `useAgentChat` from `@cloudflare/ai-chat/react`).
 *
 * One Durable Object per staff thread, named "<userId>:<threadId>" and addressed with
 * `getAgentByName(env.STAFF_AGENT, name)`. Reached only through the Hono router in src/routes/agents.ts.
 * Typed against the global Cloudflare.Env, which src/env.ts makes this app's Env.
 *
 * Foundation stub: answers every message with a fixed text, without calling a model.
 */
export class StaffAgent extends AIChatAgent<Cloudflare.Env> {
  async onChatMessage() {
    const stream = createUIMessageStream({
      execute: ({ writer }) => {
        const id = "placeholder";
        writer.write({ type: "text-start", id });
        writer.write({ type: "text-delta", id, delta: STAFF_AGENT_PLACEHOLDER });
        writer.write({ type: "text-end", id });
      },
    });
    return createUIMessageStreamResponse({ stream });
  }

  /** Plain RPC (no @callable decorators, so the Vite build needs no decorator plugin). */
  async info() {
    return { name: this.name, messages: this.messages.length };
  }

  /** The persisted conversation as plain text (RPC-friendly). */
  async listMessages(): Promise<{ id: string; role: string; text: string }[]> {
    return this.messages.map((m) => ({
      id: m.id,
      role: m.role,
      text: m.parts.map((p) => (p.type === "text" ? p.text : "")).join(""),
    }));
  }
}
