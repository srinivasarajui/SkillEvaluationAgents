import { useAgentChat } from "@cloudflare/ai-chat/react";
import { useAgent } from "agents/react";
import { Loader2, RotateCcw, SendHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ChatMarkdown } from "./chat-markdown";
import { hasPendingApproval, isToolPart, MODE_INFO, type StaffMode, toolView } from "./chat-model";
import { ToolCard } from "./tool-card";

/**
 * The chat with one assistant. Connects over WebSocket to /api/agents/staff/<mode> (the Worker checks the
 * sign-in and permissions, then forwards to this person's StaffAgent). History is kept by the agent.
 */
export function ChatPanel({ mode }: { mode: StaffMode }) {
  const agent = useAgent({ agent: "StaffAgent", basePath: `api/agents/staff/${mode}` });
  const { messages, sendMessage, addToolApprovalResponse, clearHistory, status, error } = useAgentChat({ agent });
  const [draft, setDraft] = useState("");
  const composer = useRef<HTMLTextAreaElement>(null);
  const logEnd = useRef<HTMLDivElement>(null);
  const info = MODE_INFO[mode];

  const busy = status === "submitted" || status === "streaming";
  const waiting = hasPendingApproval(messages);

  useEffect(() => {
    logEnd.current?.scrollIntoView?.({ block: "end" });
  }, [messages, status]);

  // Buttons that disappear once used (examples, Approve, Start over) hand focus to the composer, so keyboard
  // users keep their place instead of landing on the page body.
  const send = (text: string) => {
    const t = text.trim();
    if (!t || busy || waiting) return;
    void sendMessage({ role: "user", parts: [{ type: "text", text: t }] });
    setDraft("");
  };

  return (
    <section aria-label={`${info.label} chat`} className="grid gap-4">
      <div className="flex items-start justify-between gap-3">
        <p className="max-w-prose text-sm text-muted-foreground">{info.intro}</p>
        {messages.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              clearHistory();
              composer.current?.focus();
            }}
            disabled={busy}
          >
            <RotateCcw aria-hidden /> Start over
          </Button>
        )}
      </div>

      <div role="log" aria-label="Conversation" aria-live="polite" aria-busy={busy} className="grid max-h-[60vh] min-h-48 gap-4 overflow-y-auto rounded-lg border bg-muted/20 p-4">
        {messages.length === 0 && (
          <div className="grid place-items-center gap-3 py-8 text-center">
            <p className="text-sm text-muted-foreground">Start with a sentence about what you need. For example:</p>
            <div className="flex flex-wrap justify-center gap-2">
              {info.examples.map((e) => (
                <Button
                  key={e}
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    send(e);
                    composer.current?.focus();
                  }}
                >
                  {e}
                </Button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="ml-auto max-w-[85%] rounded-lg bg-secondary px-3 py-2 text-sm">
              <span className="sr-only">You: </span>
              {m.parts.map((p, i) => (p.type === "text" ? <p key={i} className="whitespace-pre-wrap">{p.text}</p> : null))}
            </div>
          ) : (
            <div key={m.id} className="grid max-w-[95%] gap-3 text-sm">
              <span className="sr-only">Assistant: </span>
              {m.parts.map((p, i) => {
                if (p.type === "text") return p.text ? <ChatMarkdown key={i} text={p.text} /> : null;
                if (!isToolPart(p)) return null;
                const view = toolView(p);
                return (
                  <ToolCard
                    key={p.toolCallId}
                    view={view}
                    busy={busy}
                    onApprove={() => {
                      if (view.kind === "pending") addToolApprovalResponse({ id: view.approvalId, approved: true });
                      composer.current?.focus();
                    }}
                    onChange={() => {
                      if (view.kind === "pending") addToolApprovalResponse({ id: view.approvalId, approved: false });
                      composer.current?.focus();
                    }}
                  />
                );
              })}
            </div>
          ),
        )}
        {status === "submitted" && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> Thinking…
          </p>
        )}
        <div ref={logEnd} />
      </div>

      {error && (
        <Alert>
          <AlertDescription>The assistant could not answer just now. Please try again in a moment.</AlertDescription>
        </Alert>
      )}

      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
      >
        <label htmlFor={`composer-${mode}`} className="sr-only">
          Message to the {info.label}
        </label>
        <Textarea
          id={`composer-${mode}`}
          ref={composer}
          rows={3}
          value={draft}
          placeholder={waiting ? "Approve the step above, or choose Change." : "Write a message"}
          aria-describedby={`composer-hint-${mode}`}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send(draft);
            }
          }}
        />
        <div className="flex items-center justify-between gap-3">
          <p id={`composer-hint-${mode}`} className="text-xs text-muted-foreground">
            {waiting ? "Waiting for you to approve or change the step above." : "Enter sends. Shift + Enter adds a new line."}
          </p>
          <Button type="submit" disabled={busy || waiting || !draft.trim()}>
            <SendHorizontal aria-hidden /> Send
          </Button>
        </div>
      </form>
    </section>
  );
}
