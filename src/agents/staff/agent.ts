import { AIChatAgent } from "@cloudflare/ai-chat";
import { convertToModelMessages, createUIMessageStream, createUIMessageStreamResponse, isStepCount, streamText } from "ai";
import { newId, sha256Hex } from "../../lib/util";
import { staffPrincipal } from "./access";
import { resolveStaffModel } from "./model";
import { MODE_LABELS, MODE_TOOL, parseAgentName, type StaffMode } from "./modes";
import { STAFF_PROMPT_VERSION, systemPrompt } from "./prompts";
import { staffTools, type ToolCallLog } from "./tools";

/** Reply for an instance whose name carries no known mode (not reachable through the Worker route). */
export const STAFF_AGENT_PLACEHOLDER = "The assistant is not ready yet. You can still do everything from the console.";

/** Internal header the Worker sets (after its sign-in and permission checks) on requests it forwards here. */
export const STAFF_USER_HEADER = "x-staff-user-id";

/** Upper bound on model steps per turn. */
const MAX_STEPS = 5;

interface TurnLog {
  started: number;
  toolCalls: ToolCallLog[];
}

/**
 * Staff chat assistant (Agents SDK `AIChatAgent` from @cloudflare/ai-chat, AI SDK 7).
 *
 * One Durable Object per staff user and mode, named "<userId>:<mode>" (mode: question_author | test_builder),
 * reached only through src/routes/agents.ts after the Better Auth check and the `agents.use` permission;
 * there is no routeAgentRequest, so no default /agents/... route exists. The user id comes from the name,
 * never from the client or agent state, and every tool re-reads the user's permissions from D1.
 *
 * Write tools need the person's approval (AI SDK `needsApproval`). The DO records each approval request it
 * made, and a tool runs only for a recorded, not yet used call: a client cannot approve a call the model
 * never made, and a call runs once.
 */
export class StaffAgent extends AIChatAgent<Cloudflare.Env> {
  /** The instance name is the person's own user id and mode; sending it to their own client is fine. */
  static options = { sendIdentityOnConnect: true };

  private turn: TurnLog | null = null;

  /** Only the Worker route may forward requests here, and only for this instance's own user. */
  override async fetch(request: Request): Promise<Response> {
    const { userId } = parseAgentName(this.instanceName());
    if (!userId || request.headers.get(STAFF_USER_HEADER) !== userId) return new Response("Forbidden", { status: 403 });
    return super.fetch(request);
  }

  private instanceName(): string {
    try {
      return this.name;
    } catch {
      return this.ctx.id.name ?? "";
    }
  }

  async onChatMessage(_onFinish?: unknown, options?: { abortSignal?: AbortSignal }) {
    const { userId, mode } = parseAgentName(this.name);
    if (!mode) return textResponse(STAFF_AGENT_PLACEHOLDER);

    const started = Date.now();
    this.turn = { started, toolCalls: [] };
    const principal = await staffPrincipal(this.env, userId);
    if (!principal?.permissions.has("agents.use")) {
      await this.logRun(userId, mode, "-", { outcome: "error", error: "no agents.use permission" });
      return textResponse("Your account can no longer use the assistants. Ask an admin if you need access.");
    }
    await this.touchThread(userId, mode);

    let model;
    try {
      model = resolveStaffModel(this.env, mode);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await this.logRun(userId, mode, "-", { outcome: "error", error });
      return textResponse("The assistant's model is not set up correctly. Ask an admin to check the AI settings.");
    }

    const tools = this.toolsFor(mode, userId);
    const result = streamText({
      model: model.model,
      system: await systemPrompt(this.env, mode),
      messages: await convertToModelMessages(model.mock ? this.messages : this.messages.slice(-60), { tools, ignoreIncompleteToolCalls: true }),
      tools,
      stopWhen: isStepCount(MAX_STEPS),
      abortSignal: options?.abortSignal,
      onStepFinish: (step) => {
        for (const part of step.content) {
          if (part.type !== "tool-approval-request") continue;
          this.recordApprovalRequest(part.toolCall.toolCallId, part.toolCall.toolName, part.toolCall.input);
        }
      },
      onFinish: async (e) => {
        await this.logRun(userId, mode, model.spec, {
          outcome: "ok",
          tokensIn: e.totalUsage.inputTokens,
          tokensOut: e.totalUsage.outputTokens,
        });
      },
      onError: async ({ error }) => {
        await this.logRun(userId, mode, model.spec, { outcome: "error", error: error instanceof Error ? error.message : String(error) });
      },
    });
    return result.toUIMessageStreamResponse({
      onError: () => "Sorry, the assistant could not answer just now. Please try again.",
    });
  }

  /** Only the mode's own write tool is offered. */
  private toolsFor(mode: StaffMode, userId: string) {
    this.ensureTables();
    const all = staffTools({
      env: this.env,
      userId,
      threadId: this.name,
      claimApproved: (toolCallId, tool, input) => {
        const row = this.ctx.storage.sql
          .exec<{ tool: string; input_json: string; used_at: number | null }>("SELECT tool, input_json, used_at FROM staff_approvals WHERE tool_call_id = ?", toolCallId)
          .toArray()[0];
        if (!row || row.used_at !== null || row.tool !== tool || row.input_json !== stableJson(input)) return false;
        this.ctx.storage.sql.exec("UPDATE staff_approvals SET used_at = ? WHERE tool_call_id = ?", Date.now(), toolCallId);
        return true;
      },
      log: (entry) => this.turn?.toolCalls.push(entry),
      background: (work) => this.ctx.waitUntil(work),
    });
    const name = MODE_TOOL[mode];
    return { [name]: all[name] } as Pick<typeof all, typeof name>;
  }

  /** Remember a write the model asked for, so only that exact call can run once approved. */
  private recordApprovalRequest(toolCallId: string, tool: string, input: unknown) {
    this.ensureTables();
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO staff_approvals (tool_call_id, tool, input_json, requested_at) VALUES (?, ?, ?, ?)",
      toolCallId, tool, stableJson(input), Date.now(),
    );
    this.turn?.toolCalls.push({ tool, tool_call_id: toolCallId, status: "approval_requested" });
  }

  private ensureTables() {
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS staff_approvals (
         tool_call_id TEXT PRIMARY KEY, tool TEXT NOT NULL, input_json TEXT NOT NULL, requested_at INTEGER NOT NULL, used_at INTEGER)`,
    );
  }

  private async touchThread(userId: string, mode: StaffMode) {
    await this.env.DB.prepare(
      `INSERT INTO agent_threads (id, user_id, persona, title) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM auth_user WHERE id = ?)
       ON CONFLICT(id) DO UPDATE SET last_active_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    ).bind(this.name, userId, mode, MODE_LABELS[mode], userId).run();
  }

  /** One agent_runs row per turn: who, mode, tool calls, result and tokens when known. */
  private async logRun(
    userId: string,
    mode: StaffMode,
    spec: string,
    r: { outcome: "ok" | "error"; error?: string; tokensIn?: number; tokensOut?: number },
  ) {
    const turn = this.turn;
    this.turn = null;
    const calls = turn?.toolCalls ?? [];
    const result = calls.filter((c) => c.status === "ok").map((c) => c.result).at(-1) ?? null;
    const lastUser = [...this.messages].reverse().find((m) => m.role === "user");
    const inputHash = lastUser ? await sha256Hex(JSON.stringify(lastUser.parts)) : null;
    try {
      await this.env.DB.prepare(
        `INSERT INTO agent_runs (id, role, model, prompt_version, input_hash, thread_id, user_id, mode, tool_calls_json, result_json,
           tokens_in, tokens_out, latency_ms, outcome, error)
         VALUES (?, 'staff', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        newId("run"), spec, STAFF_PROMPT_VERSION, inputHash, this.name, userId, mode, JSON.stringify(calls),
        result ? JSON.stringify(result) : null, r.tokensIn ?? null, r.tokensOut ?? null,
        turn ? Date.now() - turn.started : null, r.outcome, r.error?.slice(0, 500) ?? null,
      ).run();
    } catch (e) {
      console.error("agent_runs insert failed", e);
    }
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

  /** Tool parts of the conversation (RPC; used by tests and the thread list). */
  async listToolParts(): Promise<{ messageId: string; toolCallId: string; tool: string; state: string; approvalId?: string; input: unknown; output: unknown }[]> {
    const out = [];
    for (const m of this.messages) {
      for (const p of m.parts as { type: string; toolCallId?: string; state?: string; approval?: { id: string }; input?: unknown; output?: unknown }[]) {
        if (!p.type.startsWith("tool-") || !p.toolCallId) continue;
        out.push({ messageId: m.id, toolCallId: p.toolCallId, tool: p.type.slice(5), state: p.state ?? "", approvalId: p.approval?.id, input: p.input, output: p.output });
      }
    }
    return out;
  }
}

function textResponse(text: string) {
  const stream = createUIMessageStream({
    execute: ({ writer }) => {
      const id = "notice";
      writer.write({ type: "text-start", id });
      writer.write({ type: "text-delta", id, delta: text });
      writer.write({ type: "text-end", id });
    },
  });
  return createUIMessageStreamResponse({ stream });
}

/** JSON with sorted keys, so the same input always compares equal. */
function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, val) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : val,
  );
}
