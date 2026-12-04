import { z } from "zod";
import type { AgentRuntime, Env } from "../env";
import {
  analyse, checkGuardrails, codeDecision, engineDecision, resolveDecision, type Analysis, type CalibratorState, type Decision,
  type ResolvedTarget,
} from "../engine/calibrate";
import { resolveModel, runAgent } from "../llm/router";
import { QUESTION_TYPES, type TestRow } from "../lib/types";
import { newId } from "../lib/util";

/**
 * The Calibrator (FR-60..63): chooses the next target within the guardrails. With the agent runtime off
 * (the default) the code decision is used: the engine's recommendation plus seeded surprises. With it on,
 * the LLM proposes, code validates every rule, and any invalid answer, error or timeout falls back to the
 * engine. Scores never depend on this: they come only from the ability estimate.
 */
export const CALIBRATOR_PROMPT_VERSION = "calibrator-v1";
/** How long a real model may take before the engine's recommendation is used. */
export const CALIBRATOR_TIMEOUT_MS = 4000;

export interface CalibrationOutcome {
  source: "engine" | "agent";
  analysis: Analysis;
  decision: Decision;
  target: ResolvedTarget;
  /** The agent's raw proposal, when it ran. */
  agent: unknown;
  fallbackReason: string | null;
  violations: string[];
  model: string | null;
  latencyMs: number | null;
}

/** The test's setting wins; otherwise the AGENT_RUNTIME variable; "off" by default. "shadow" is not built yet and acts as "off". */
export function calibratorRuntime(env: Env, test: Pick<TestRow, "agent_runtime">): AgentRuntime {
  return test.agent_runtime ?? env.AGENT_RUNTIME ?? "off";
}

const proposal = z.object({
  topic_id: z.string(),
  subtopic_id: z.string().nullable(),
  type: z.enum(QUESTION_TYPES),
  rel: z.number().int().min(-2).max(2),
  surprise: z.enum(["harder", "easier"]).nullable(),
  reason: z.string().max(400),
});
type Proposal = z.infer<typeof proposal>;

const SYSTEM = `You are the Calibrator of an adaptive skill test. Choose the next question's topic, sub-topic, type and
difficulty, relative to the engine's recommended difficulty for the chosen topic (rel from -2 to +2).
Rules you must keep (code checks them, and rejects the whole answer if one fails):
- Keep topic, sub-topic and type balance within one item of the plan; when slots_left <= the number of unassessed topics, pick an unassessed topic.
- Without a surprise, rel is -1, 0 or +1. A surprise needs surprise_token = true and is "harder" (rel +1 or +2) or "easier" (rel -1 or -2).
- A step of 2 only when that topic's se <= 0.6. Never move more than 2 from the topic's previous difficulty.
- Spend a surprise where the outcome is least predictable from recent answers. You may decline it.
Reply with JSON only: {topic_id, subtopic_id, type, rel, surprise, reason}. The reason is one short sentence.`;

/** The agent's input: the plan and the measured state, with no identity, cohort, team or answer text (FR-62). */
export function calibratorInput(s: CalibratorState, a: Analysis) {
  return {
    plan: s.topics.map((t) => ({ topic_id: t.topicId, weight: t.weight, subtopic_ids: t.subtopicIds })),
    allowed_types: s.allowedTypes,
    topics: Object.values(a.stats).map((t) => ({
      topic_id: t.topicId, theta: t.theta, se: t.se, n: t.asked, rec_d: t.recD, prev_d: t.prevD,
      recent: s.asked.filter((x) => x.topicId === t.topicId && !x.isFollowup).slice(-5)
        .map((x) => ({ subtopic_id: x.subtopicId, type: x.type, difficulty: x.difficulty, score: x.score })),
    })),
    progress: { item: a.n, max_questions: s.maxQuestions, slots_left: a.slotsLeft, seconds_left: Math.floor(s.remainingMs / 1000), unassessed: a.unassessed },
    rec: a.rec,
    surprise_token: a.token && !a.lastWasSurprise && a.surprisesUsed + 1 <= a.surpriseCap,
    recent_surprises: s.pastSurprises.slice(-5),
  };
}

const toProposal = (d: Decision): Proposal => ({
  topic_id: d.topicId, subtopic_id: d.subtopicId, type: d.type, rel: d.rel, surprise: d.surprise, reason: d.reason,
});
const fromProposal = (p: Proposal): Decision => ({
  topicId: p.topic_id, subtopicId: p.subtopic_id, type: p.type, rel: p.rel, surprise: p.surprise, reason: p.reason,
});

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new CalibratorTimeout()), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}
class CalibratorTimeout extends Error {}

async function logRun(env: Env, sessionId: string, model: string, latency: number, outcome: string, error: string | null) {
  try {
    await env.DB.prepare(
      "INSERT INTO agent_runs (id, role, model, prompt_version, session_id, latency_ms, outcome, error) VALUES (?, 'calibrator', ?, ?, ?, ?, ?, ?)",
    ).bind(newId("ar"), model, CALIBRATOR_PROMPT_VERSION, sessionId, latency, outcome, error?.slice(0, 500) ?? null).run();
  } catch (e) {
    console.error("could not log calibrator run", e);
  }
}

/** Decide the next target. Returns null when no topic can supply an item. */
export async function calibrate(
  env: Env, s: CalibratorState, opts: { runtime: AgentRuntime; sessionId: string; timeoutMs?: number },
): Promise<CalibrationOutcome | null> {
  const a = analyse(s);
  if (!a) return null;
  const code = codeDecision(s, a);
  if (opts.runtime !== "on") {
    return {
      source: "engine", analysis: a, decision: code, target: resolveDecision(a, code), agent: null,
      fallbackReason: opts.runtime === "shadow" ? "flag_off" : null, violations: [], model: null, latencyMs: null,
    };
  }

  const model = resolveModel(env, "calibrator").spec;
  const started = Date.now();
  const fallback = (reason: string, violations: string[], agent: unknown): CalibrationOutcome => {
    const d = engineDecision(a, "Engine recommendation (the Calibrator's choice was not used).");
    return { source: "engine", analysis: a, decision: d, target: resolveDecision(a, d), agent, fallbackReason: reason, violations, model, latencyMs: Date.now() - started };
  };
  let raw: Proposal;
  try {
    raw = await withTimeout(
      runAgent(env, {
        role: "calibrator",
        system: SYSTEM,
        user: JSON.stringify(calibratorInput(s, a)),
        schemaName: "calibration_decision",
        schema: proposal,
        maxTokens: 600,
        effort: "low",
        mock: () => toProposal(code),
      }),
      opts.timeoutMs ?? CALIBRATOR_TIMEOUT_MS,
    );
  } catch (e) {
    const timeout = e instanceof CalibratorTimeout;
    await logRun(env, opts.sessionId, model, Date.now() - started, timeout ? "timeout" : "error", e instanceof Error ? e.message : String(e));
    return fallback(timeout ? "timeout" : "llm_error", [], null);
  }
  const decision = fromProposal(raw);
  const target = resolveDecision(a, decision);
  const violations = checkGuardrails(s, a, target);
  if (violations.length) {
    await logRun(env, opts.sessionId, model, Date.now() - started, "fallback", `guardrails: ${violations.join(",")}`);
    return fallback(`guardrail:${violations[0]}`, violations, raw);
  }
  await logRun(env, opts.sessionId, model, Date.now() - started, "ok", null);
  return { source: "agent", analysis: a, decision, target, agent: raw, fallbackReason: null, violations: [], model, latencyMs: Date.now() - started };
}
