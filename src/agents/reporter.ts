import { z } from "zod";
import type { Env } from "../env";
import { runAgent } from "../llm/router";
import type { Recommendation } from "../lib/types";

export interface ReportInput {
  testTitle: string;
  purpose: "hiring" | "internal";
  overall: number | null;
  topics: {
    name: string;
    score: number | null;
    level: string | null;
    stdError: number | null;
    subtopics: string[];
    items: { subtopic: string | null; type: string; focus: string; difficulty: number; score: number; feedback: string; followup: boolean }[];
  }[];
}

export interface ReportOutput {
  summary: string;
  topics: { topic: string; assessment: string; strengths: string[]; gaps: string[]; design_and_best_practices: string }[];
  recommendation: Recommendation | null;
  learning_plan: string[];
}

const schema = z.object({
  summary: z.string().min(1),
  topics: z.array(
    z.object({
      topic: z.string(),
      assessment: z.string(),
      strengths: z.array(z.string()),
      gaps: z.array(z.string()),
      design_and_best_practices: z.string(),
    }),
  ),
  recommendation: z.enum(["strong_yes", "yes", "lean_no", "no"]).nullable(),
  learning_plan: z.array(z.string()),
});

const SYSTEM = `You are the Report Writer agent of an adaptive technical assessment.
Write an evidence-based report for the evaluator from the graded results. Scores are 0–10 per topic, from an adaptive test: the difficulty (1–5) of items rose when the person did well, so consider both scores and the difficulty reached.
- summary: 3–6 sentences on the overall skill profile.
- topics: one entry per topic — assessment (2–4 sentences), strengths and gaps (short phrases, ≤ 5 each, cite sub-topics), and design_and_best_practices: how well they understand WHY things are done (design choices, trade-offs, best practices), based on design/best_practice/follow-up items.
- recommendation: for purpose "hiring" one of strong_yes | yes | lean_no | no (advisory, consistent with the scores); for "internal" null.
- learning_plan: 3–6 prioritised, concrete next steps (for hiring: what to probe in the next interview).
Ground every statement in the data given. Do not speculate about the person's identity, background or personality. Reply with JSON only.`;

export function mockReport(input: ReportInput): ReportOutput {
  const overall = input.overall ?? 0;
  return {
    summary: `Overall ${overall}/10 across ${input.topics.length} topic(s) in "${input.testTitle}".`,
    topics: input.topics.map((t) => ({
      topic: t.name,
      assessment: t.score === null ? "Not assessed." : `Scored ${t.score}/10 (${t.level}).`,
      strengths: t.items.filter((i) => i.score >= 0.7).slice(0, 3).map((i) => `${i.subtopic ?? t.name}: ${i.type} at difficulty ${i.difficulty}`),
      gaps: t.items.filter((i) => i.score < 0.5).slice(0, 3).map((i) => `${i.subtopic ?? t.name}: ${i.type} at difficulty ${i.difficulty}`),
      design_and_best_practices: "Mock assessment of design understanding.",
    })),
    recommendation: input.purpose === "hiring" ? (overall >= 8 ? "strong_yes" : overall >= 6 ? "yes" : overall >= 4 ? "lean_no" : "no") : null,
    learning_plan: input.topics.filter((t) => (t.score ?? 0) < 6).map((t) => `Strengthen ${t.name}`),
  };
}

export async function writeReport(env: Env, input: ReportInput): Promise<ReportOutput> {
  const user = [
    `Test: ${input.testTitle} (purpose: ${input.purpose}). Overall score: ${input.overall ?? "n/a"}/10.`,
    ...input.topics.map((t) =>
      [
        `## ${t.name}: ${t.score ?? "not assessed"}/10${t.level ? ` (${t.level}, ±${t.stdError})` : ""}; sub-topics in scope: ${t.subtopics.join(", ") || "—"}`,
        ...t.items.map(
          (i, n) =>
            `${n + 1}. [${i.subtopic ?? "general"} · ${i.followup ? "follow-up" : i.type} · ${i.focus} · d${i.difficulty}] ${Math.round(i.score * 100)}% — ${i.feedback.slice(0, 280)}`,
        ),
      ].join("\n"),
    ),
  ].join("\n\n");

  const out = await runAgent(env, {
    role: "reporter",
    system: SYSTEM,
    user,
    schemaName: "report",
    schema,
    maxTokens: 6000,
    effort: "medium",
    mock: () => mockReport(input),
  });
  return { ...out, recommendation: input.purpose === "hiring" ? out.recommendation : null };
}
