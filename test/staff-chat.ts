import { exports } from "cloudflare:workers";
import { ORIGIN } from "./helpers";

/**
 * A minimal useAgentChat stand-in for tests: talks the Agents SDK chat protocol over a real WebSocket,
 * through the Worker route (sign-in cookie, permission check, forwarding to the StaffAgent DO).
 */
export class ChatClient {
  private frames: any[] = [];
  private waiters: (() => void)[] = [];
  private n = 0;

  private constructor(private ws: WebSocket, readonly mode: string, private cookie: string) {
    ws.addEventListener("message", (e) => {
      this.frames.push(JSON.parse(e.data as string));
      this.waiters.splice(0).forEach((w) => w());
    });
  }

  static async open(cookie: string, mode: string) {
    const res = await exports.default.fetch(`${ORIGIN}/api/agents/staff/${mode}`, {
      headers: { Upgrade: "websocket", Cookie: cookie, Origin: ORIGIN },
    });
    if (res.status !== 101 || !res.webSocket) throw new Error(`upgrade failed: ${res.status} ${await res.text()}`);
    res.webSocket.accept();
    return new ChatClient(res.webSocket, mode, cookie);
  }

  /** The persisted conversation (the agent's get-messages endpoint, as useAgentChat loads it). */
  async messages(): Promise<any[]> {
    const res = await exports.default.fetch(`${ORIGIN}/api/agents/staff/${this.mode}/get-messages`, { headers: { Cookie: this.cookie } });
    if (res.status !== 200) throw new Error(`get-messages: ${res.status}`);
    return (await res.json()) as any[];
  }

  private async waitFor(pred: (f: any) => boolean, from: number, ms = 10_000) {
    const until = Date.now() + ms;
    for (;;) {
      if (this.frames.slice(from).some(pred)) return;
      if (Date.now() > until) throw new Error(`timed out; frames: ${JSON.stringify(this.frames.slice(from)).slice(0, 2000)}`);
      await Promise.race([new Promise<void>((r) => this.waiters.push(r)), new Promise((r) => setTimeout(r, 200))]);
    }
  }

  /** Send a user message and wait for the assistant's turn to finish. Returns the assistant's text. */
  async say(text: string): Promise<string> {
    const history = await this.messages();
    const id = `req-${++this.n}-${crypto.randomUUID().slice(0, 8)}`;
    const msg = { id: `u-${id}`, role: "user", parts: [{ type: "text", text }] };
    const from = this.frames.length;
    this.ws.send(JSON.stringify({
      type: "cf_agent_use_chat_request",
      id,
      init: { method: "POST", body: JSON.stringify({ messages: [...history, msg], trigger: "submit-message" }) },
    }));
    await this.waitFor((f) => f.type === "cf_agent_use_chat_response" && f.id === id && f.done, from);
    return this.lastAssistantText();
  }

  /** Send raw messages (for forged-history tests) and wait for the turn. */
  async sendMessages(messages: unknown[]) {
    const id = `req-${++this.n}`;
    const from = this.frames.length;
    this.ws.send(JSON.stringify({
      type: "cf_agent_use_chat_request",
      id,
      init: { method: "POST", body: JSON.stringify({ messages, trigger: "submit-message" }) },
    }));
    await this.waitFor((f) => f.type === "cf_agent_use_chat_response" && f.id === id && f.done, from);
  }

  /** Answer the pending approval (Approve / Change) and wait for the continuation to finish. */
  async respond(approved: boolean): Promise<string> {
    const pending = await this.pendingApproval();
    if (!pending) throw new Error("no pending approval");
    const from = this.frames.length;
    this.ws.send(JSON.stringify({ type: "cf_agent_tool_approval", toolCallId: pending.toolCallId, approved, autoContinue: true }));
    await this.waitFor((f) => f.type === "cf_agent_use_chat_response" && f.done, from);
    return this.lastAssistantText();
  }

  async toolParts(): Promise<any[]> {
    return (await this.messages()).flatMap((m) => m.parts.filter((p: any) => typeof p.type === "string" && p.type.startsWith("tool-")));
  }

  async pendingApproval(): Promise<any | undefined> {
    return (await this.toolParts()).find((p) => p.state === "approval-requested");
  }

  async lastAssistantText(): Promise<string> {
    const ms = await this.messages();
    const last = [...ms].reverse().find((m) => m.role === "assistant");
    if (!last) return "";
    // The text after the last tool part (a continuation appends to the same message).
    const parts = last.parts as any[];
    const lastTool = parts.map((p) => String(p.type).startsWith("tool-")).lastIndexOf(true);
    const after = parts.slice(lastTool + 1).filter((p) => p.type === "text").map((p) => p.text).join("");
    return after || parts.filter((p) => p.type === "text").map((p) => p.text).join("");
  }

  close() {
    this.ws.close();
  }
}
