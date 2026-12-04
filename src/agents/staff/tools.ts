import { tool } from "ai";
import { z } from "zod";
import type { Env } from "../../env";
import { QUESTION_TYPES, type TopicRow } from "../../lib/types";
import type { Principal } from "../../auth/principal";
import { loadVocabulary, lookupTerm } from "../../services/scope";
import { requireStaffPermissions, adminRequest, scopeRequest, ToolRefusal } from "./access";
import { startStaffBankBuild } from "./bankBuild";
import { completeDraft, describeScope, emptyScope, planBuild, type Scope, type TestDraft } from "./modes";

/** Logged into agent_runs.tool_calls_json. */
export interface ToolCallLog {
  tool: string;
  tool_call_id: string;
  status: "approval_requested" | "ok" | "refused" | "error";
  detail?: string;
  result?: Record<string, unknown>;
}

export interface ToolContext {
  env: Env;
  userId: string;
  /** The agent instance name ("<userId>:<mode>"). */
  threadId: string;
  /**
   * Claim an approved call exactly once. False when the model never asked for it (a forged message)
   * or it has already run.
   */
  claimApproved: (toolCallId: string, tool: string, input: unknown) => boolean;
  log: (entry: ToolCallLog) => void;
  background: (work: Promise<unknown>) => void;
}

const scopeSchema = z.object({
  technologies: z.array(z.string().min(1).max(100)).max(30).describe("Technologies, frameworks or libraries, with versions if given"),
  concepts: z.array(z.string().min(1).max(100)).max(30).describe("Concepts in scope"),
  exclusions: z.array(z.string().min(1).max(100)).max(30).describe("Things to leave out"),
});

const topicChoice = z.object({
  name: z.string().min(1).max(100).describe("Topic name from the catalog"),
  subtopics: z.array(z.string().min(1).max(100)).max(50).describe("Sub-topic names from the catalog; empty means the whole topic"),
});

export const createDraftTestInput = z.object({
  title: z.string().min(1).max(200),
  purpose: z.enum(["hiring", "internal"]),
  topics: z.array(topicChoice).min(1).max(20),
  scope: scopeSchema.optional(),
  duration_minutes: z.number().int().min(5).max(300).optional(),
  max_questions: z.number().int().min(1).max(200).optional(),
  start_difficulty: z.number().int().min(1).max(5).optional(),
  question_types: z.array(z.enum(QUESTION_TYPES)).min(1).optional(),
  followups_enabled: z.boolean().optional(),
  max_followups: z.number().int().min(0).max(3).optional(),
  source_mode: z.enum(["hybrid", "bank_only", "ai_only"]).optional(),
  proctoring_level: z.enum(["off", "browser", "camera"]).optional(),
  surprise_rate: z.number().min(0).max(0.2).optional(),
  report_visibility: z.enum(["evaluator", "candidate_summary", "candidate_full"]).optional(),
});

export const startBankBuildInput = z.object({
  topic: z.string().min(1).max(100).describe("Top-level topic name from the catalog"),
  subtopics: z.array(z.string().min(1).max(100)).max(50).optional(),
  scope: scopeSchema.optional(),
  levels: z.array(z.number().int().min(1).max(5)).min(1).max(5),
  spread: z.enum(["range", "balanced"]).optional(),
  question_types: z.array(z.enum(QUESTION_TYPES)).min(1),
  count: z.number().int().min(1).max(200),
});

type Resolved = { topic: TopicRow; subtopics: TopicRow[] };

const norm = (s: string) => s.trim().toLowerCase();

/** Match topic and sub-topic names (or ids) against the catalog. Never creates topics. */
async function resolveTopics(env: Env, wanted: { name: string; subtopics: string[] }[]): Promise<Resolved[]> {
  const { results } = await env.DB.prepare("SELECT * FROM topics ORDER BY name").all<TopicRow>();
  const tops = results.filter((t) => !t.parent_id);
  const out: Resolved[] = [];
  for (const w of wanted) {
    const topic = tops.find((t) => t.id === w.name || norm(t.name) === norm(w.name));
    if (!topic) {
      const known = tops.slice(0, 15).map((t) => t.name).join(", ");
      throw new ToolRefusal(`I could not find the topic "${w.name}". Create it on the Topics page first${known ? `, or choose one of: ${known}` : ""}.`);
    }
    const subs = results.filter((t) => t.parent_id === topic.id);
    const subtopics: TopicRow[] = [];
    for (const s of w.subtopics) {
      const sub = subs.find((t) => t.id === s || norm(t.name) === norm(s));
      if (!sub) {
        const known = subs.map((t) => t.name).join(", ");
        throw new ToolRefusal(`"${s}" is not a sub-topic of ${topic.name}${known ? `. Its sub-topics are: ${known}` : ""}.`);
      }
      if (!subtopics.some((x) => x.id === sub.id)) subtopics.push(sub);
    }
    out.push({ topic, subtopics });
  }
  return out;
}

const scopeText = (s: Scope) => (s.technologies.length || s.concepts.length || s.exclusions.length ? `Scope: ${describeScope(s)}.` : "");

/** Create a draft test through the admin API (never publishes). */
export async function createDraftTest(ctx: Pick<ToolContext, "env" | "userId" | "threadId">, raw: z.infer<typeof createDraftTestInput>) {
  const p = await requireStaffPermissions(ctx.env, ctx.userId, "tests.manage");
  const d: TestDraft = completeDraft({ ...raw, scope: raw.scope ?? emptyScope() } as TestDraft);
  if (d.purpose === "hiring" && d.source_mode === "ai_only") throw new ToolRefusal("Hiring tests cannot use live AI questions only. Choose bank only or hybrid.");
  const topics = await resolveTopics(ctx.env, d.topics);
  const r = await adminRequest(ctx.env, p, "POST", "/tests", {
    title: d.title,
    description: [scopeText(d.scope), "Drafted with the Test Builder assistant."].filter(Boolean).join("\n\n"),
    purpose: d.purpose,
    duration_minutes: d.duration_minutes,
    start_difficulty: d.start_difficulty,
    max_questions: d.max_questions,
    question_types: d.question_types,
    source_mode: d.source_mode,
    followups_enabled: d.followups_enabled,
    max_followups: d.followups_enabled ? d.max_followups : 0,
    report_visibility: d.report_visibility,
    proctoring_level: d.proctoring_level,
    surprise_rate: d.surprise_rate,
    topics: topics.map((t) => ({ topic_id: t.topic.id, subtopic_ids: t.subtopics.map((s) => s.id) })),
  });
  if (r.status !== 201) throw new ToolRefusal(String(r.json?.error ?? `The test could not be created (${r.status}).`));
  const testId = r.json!.test.id as string;
  // Proctoring level and surprise rate go through the create endpoint; scope chips through the scope API.
  const scoped = await applyTestScope(ctx.env, p, testId, d.scope);
  await ctx.env.DB.prepare("UPDATE agent_threads SET test_id = ? WHERE id = ?").bind(testId, ctx.threadId).run();
  return {
    ok: true as const, test_id: testId, title: d.title, status: "draft", url: `/admin/tests/${testId}`,
    proctoring_level: r.json!.test.proctoring_level ?? d.proctoring_level, surprise_rate: r.json!.test.surprise_rate ?? d.surprise_rate,
    scope: scoped,
  };
}

/** "React 19" → { name: "React", version: "19" }; a name without a trailing version is returned as is. */
export function splitVersion(raw: string): { name: string; version: string | null } {
  const m = /^(.*?)\s+v?(\d+(?:\.[\w-]+)*)$/i.exec(raw.trim());
  return m ? { name: m[1]!, version: m[2]! } : { name: raw.trim(), version: null };
}

/**
 * Turn the collected scope into test scope chips (FR-43): exclusions become "leave out" chips, and technologies
 * with a version pin that version. A test can only narrow its topics' scope, so names the topics do not include
 * (or that the vocabulary does not know) stay in the description text only.
 */
export async function applyTestScope(env: Env, p: Principal, testId: string, s: Scope) {
  const vocab = await loadVocabulary(env.DB);
  const items: { term_id: string; mode: "include" | "exclude"; version?: string | null }[] = [];
  const unknown: string[] = [];
  for (const name of s.exclusions) {
    const id = lookupTerm(vocab, name);
    if (id) items.push({ term_id: id, mode: "exclude" });
    else unknown.push(name);
  }
  const pins: (typeof items[number] & { raw: string })[] = [];
  for (const raw of s.technologies) {
    const { name, version } = splitVersion(raw);
    const id = lookupTerm(vocab, name);
    if (!id) unknown.push(raw);
    else if (version && !items.some((i) => i.term_id === id) && !pins.some((i) => i.term_id === id)) pins.push({ term_id: id, mode: "include", version, raw });
  }
  if (!items.length && !pins.length) return { excluded: [], pinned: [], text_only: unknown };
  const nameOf = (id: string) => vocab.terms.get(id)?.name ?? id;
  // A pin the topics do not include would widen the scope (422 names it): drop that one and try again.
  let r: { status: number; json: Record<string, any> | null } = { status: 200, json: null };
  for (let tries = 0; tries <= pins.length; tries++) {
    if (!items.length && !pins.length) break;
    r = await scopeRequest(env, p, "PUT", `/tests/${testId}`, { items: [...items, ...pins.map(({ raw: _raw, ...i }) => i)] });
    if (r.status !== 422) break;
    const message = String(r.json?.error ?? "");
    const widening = pins.findIndex((i) => message.includes(`"${nameOf(i.term_id)}"`));
    if (widening < 0) break;
    unknown.push(pins[widening]!.raw);
    pins.splice(widening, 1);
  }
  if (r.status !== 200) {
    console.warn("test scope chips not saved", r.status, r.json?.error);
    return { excluded: [], pinned: [], text_only: [...s.exclusions, ...s.technologies] };
  }
  return {
    excluded: items.map((i) => nameOf(i.term_id)),
    pinned: pins.map((i) => `${nameOf(i.term_id)} ${i.version}`),
    text_only: unknown,
  };
}

/** Plan and start a question bank build (drafts only). */
export async function startBankBuild(ctx: Pick<ToolContext, "env" | "userId" | "threadId" | "background">, raw: z.infer<typeof startBankBuildInput>) {
  const p = await requireStaffPermissions(ctx.env, ctx.userId, "questions.manage");
  const [resolved] = await resolveTopics(ctx.env, [{ name: raw.topic, subtopics: raw.subtopics ?? [] }]);
  const { topic, subtopics } = resolved!;
  const byName = new Map(subtopics.map((s) => [s.name, s.id]));
  const spread = raw.spread ?? "range";
  // Re-plan on the server; never trust counts from the conversation.
  const cells = planBuild({ subtopics: subtopics.map((s) => s.name), question_types: raw.question_types, levels: raw.levels, spread, count: raw.count })
    .map((c) => ({ topic_id: topic.id, subtopic_id: c.subtopic ? byName.get(c.subtopic)! : null, type: c.type, level: c.level, count: c.count }));
  const total = cells.reduce((a, c) => a + c.count, 0);
  const { buildId } = await startStaffBankBuild(
    ctx.env,
    { topicId: topic.id, subtopicIds: subtopics.map((s) => s.id), scope: raw.scope ?? emptyScope(), spread: { mode: spread, levels: raw.levels }, cells, total },
    { principal: p, threadId: ctx.threadId },
  );
  return { ok: true as const, build_id: buildId, topic: topic.name, total, url: "/admin/bank" };
}

/**
 * The AI SDK tool set for one turn. Both write tools need the person's approval first. The agent records
 * the approval requests the model's own steps produced (not `needsApproval`, which the SDK also calls when
 * it runs an already approved call), and `claimApproved` lets a call run only if it was recorded.
 */
export function staffTools(ctx: ToolContext) {
  const guarded = <I, O extends Record<string, unknown>>(name: string, run: (input: I) => Promise<O>) =>
    async (input: I, { toolCallId }: { toolCallId: string }) => {
      if (!ctx.claimApproved(toolCallId, name, input)) {
        ctx.log({ tool: name, tool_call_id: toolCallId, status: "refused", detail: "not an approved request" });
        return { ok: false as const, error: "This request was not approved here, so nothing was changed." };
      }
      try {
        const result = await run(input);
        ctx.log({ tool: name, tool_call_id: toolCallId, status: "ok", result });
        return result;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        ctx.log({ tool: name, tool_call_id: toolCallId, status: e instanceof ToolRefusal ? "refused" : "error", detail: message });
        if (e instanceof ToolRefusal) return { ok: false as const, error: message };
        console.error("staff tool failed", name, e);
        return { ok: false as const, error: "Something went wrong on our side. Nothing was changed; please try again." };
      }
    };
  return {
    create_draft_test: tool({
      description: "Create a DRAFT test from the collected details. Only call after showing the summary. Never publishes.",
      inputSchema: createDraftTestInput,
      needsApproval: true,
      execute: guarded("create_draft_test", (input: z.infer<typeof createDraftTestInput>) => createDraftTest(ctx, input)),
    }),
    start_bank_build: tool({
      description: "Start a question bank build from the agreed plan. New questions are drafts for review.",
      inputSchema: startBankBuildInput,
      needsApproval: true,
      execute: guarded("start_bank_build", (input: z.infer<typeof startBankBuildInput>) => startBankBuild(ctx, input)),
    }),
  };
}
