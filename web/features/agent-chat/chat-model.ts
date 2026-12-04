/** Pure helpers for the assistants chat (no React), so they are easy to test. */

export type StaffMode = "test_builder" | "question_author";

export const MODE_INFO: Record<StaffMode, { label: string; intro: string; examples: string[]; permissionLabel: string }> = {
  test_builder: {
    label: "Test Builder",
    intro: "Tell it what the test is for. It asks for the details, shows you a summary, and creates a draft test when you approve.",
    examples: ["I need a hiring test for frontend developers", "Draft an internal refresher on TypeScript"],
    permissionLabel: "Manage tests",
  },
  question_author: {
    label: "Question Author",
    intro: "Tell it what the questions should cover. It asks a few questions, shows a build plan, and starts the build when you approve.",
    examples: ["I need questions for the React topic", "Build open text questions on state management"],
    permissionLabel: "Manage the question bank",
  },
};

export const isStaffMode = (m: unknown): m is StaffMode => m === "test_builder" || m === "question_author";

/** A tool part of a UIMessage, loosely typed (the tool names are known only at run time). */
export interface ToolPartLike {
  type: string;
  toolCallId: string;
  state: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  approval?: { id: string; approved?: boolean };
}

export const isToolPart = (p: { type: string }): p is ToolPartLike => p.type.startsWith("tool-") && "toolCallId" in p;

export type ToolView =
  | { kind: "pending"; title: string; lines: string[]; approvalId: string }
  | { kind: "working"; title: string; lines: string[] }
  | { kind: "done"; title: string; lines: string[]; link?: { to: string; label: string }; buildId?: string }
  | { kind: "failed"; title: string; message: string }
  | { kind: "changed"; title: string };

const TYPE_LABELS: Record<string, string> = {
  mcq_single: "single choice", mcq_multi: "multiple answers", text: "open text", coding: "coding", matching: "matching", ordering: "ordering",
};
const PROCTORING: Record<string, string> = { off: "off", browser: "browser signals", camera: "camera and browser signals" };

type Obj = Record<string, any>;
const asObj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});

/** The few lines an approval card shows: what will be written. */
export function inputLines(tool: string, raw: unknown): string[] {
  const i = asObj(raw);
  const types = Array.isArray(i.question_types) ? i.question_types.map((t: string) => TYPE_LABELS[t] ?? t).join(", ") : null;
  const topics = Array.isArray(i.topics)
    ? i.topics.map((t: Obj) => (t.subtopics?.length ? `${t.name} (${t.subtopics.join(", ")})` : t.name)).join("; ")
    : null;
  if (tool === "create_draft_test") {
    return [
      `Title: ${i.title ?? "—"}`,
      `Purpose: ${i.purpose === "internal" ? "internal learning" : "hiring"}`,
      topics && `Topics: ${topics}`,
      i.duration_minutes && `Time: ${i.duration_minutes} minutes`,
      i.proctoring_level && `Proctoring: ${PROCTORING[i.proctoring_level] ?? i.proctoring_level}`,
    ].filter(Boolean) as string[];
  }
  if (tool === "start_bank_build") {
    const subs = Array.isArray(i.subtopics) && i.subtopics.length ? ` (${i.subtopics.join(", ")})` : "";
    const levels = i.spread === "balanced" ? "balanced around level 3" : Array.isArray(i.levels) ? `levels ${i.levels.join(", ")}` : null;
    return [`Topic: ${i.topic ?? "—"}${subs}`, i.count && `Questions: ${i.count}`, levels && `Difficulty: ${levels}`, types && `Types: ${types}`]
      .filter(Boolean) as string[];
  }
  return [];
}

const TITLES: Record<string, { pending: string; working: string; done: string; failed: string }> = {
  create_draft_test: { pending: "Create this draft test?", working: "Creating the draft test", done: "Draft test created", failed: "The draft test was not created" },
  start_bank_build: { pending: "Start this question build?", working: "Starting the build", done: "Build started", failed: "The build did not start" },
};

export function toolView(part: ToolPartLike): ToolView {
  const tool = part.type.slice("tool-".length);
  const t = TITLES[tool] ?? { pending: "Approve this step?", working: "Working", done: "Done", failed: "That did not work" };
  const lines = inputLines(tool, part.input);
  switch (part.state) {
    case "approval-requested":
      return { kind: "pending", title: t.pending, lines, approvalId: part.approval?.id ?? "" };
    case "output-denied":
      return { kind: "changed", title: "You asked for changes. Nothing was created." };
    case "output-error":
      return { kind: "failed", title: t.failed, message: part.errorText ?? "Something went wrong. Nothing was changed." };
    case "output-available": {
      const o = asObj(part.output);
      if (o.ok === false) return { kind: "failed", title: t.failed, message: String(o.error ?? "Nothing was changed.") };
      if (tool === "create_draft_test" && o.test_id) {
        return { kind: "done", title: t.done, lines, link: { to: `/admin/tests/${o.test_id}`, label: "Open the draft test" } };
      }
      if (tool === "start_bank_build" && o.build_id) {
        return { kind: "done", title: t.done, lines, link: { to: "/admin/bank", label: "Open bank builds" }, buildId: String(o.build_id) };
      }
      return { kind: "done", title: t.done, lines };
    }
    default:
      if (part.approval?.approved === false) return { kind: "changed", title: "You asked for changes. Nothing was created." };
      return { kind: "working", title: t.working, lines };
  }
}

/** True while a write is waiting for Approve or Change: the composer waits too. */
export function hasPendingApproval(messages: { parts: { type: string }[] }[]): boolean {
  return messages.some((m) => m.parts.some((p) => isToolPart(p) && p.state === "approval-requested"));
}

/** Build progress as a sentence and a 0–1 fraction. */
export function buildProgress(b: { status: string; total: number; made: number; rejected?: number; error?: string | null }) {
  const fraction = b.total ? Math.min(1, (b.made + (b.rejected ?? 0)) / b.total) : 0;
  if (b.status === "completed") return { fraction: 1, text: `Done: ${b.made} draft question${b.made === 1 ? "" : "s"} ready for review.` };
  if (b.status === "failed") return { fraction, text: `The build stopped: ${b.error ?? "no questions were made"}.` };
  if (b.status === "cancelled") return { fraction, text: `The build was cancelled after ${b.made} question${b.made === 1 ? "" : "s"}.` };
  return { fraction, text: `Making questions: ${b.made} of ${b.total}.` };
}
