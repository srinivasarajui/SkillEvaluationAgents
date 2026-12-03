import { z } from "zod";
import type { Env } from "../env";
import type { Level, Recommendation } from "../lib/types";
import { callJson } from "./llm";

export interface ReportRequest {
  assessmentTitle: string;
  role: string;
  passScore: number;
  overall: number;
  skills: { name: string; score: number; level: Level }[];
  /** Per-question outcomes; no candidate identity is sent to the model. */
  items: { skill: string; type: string; difficulty: number; score: number; feedback: string }[];
}

export interface Report {
  summary: string;
  strengths: string[];
  gaps: string[];
  recommendation: Recommendation;
}

const schema = z.object({
  summary: z.string().min(1),
  strengths: z.array(z.string()).max(8),
  gaps: z.array(z.string()).max(8),
  recommendation: z.enum(["strong_yes", "yes", "lean_no", "no"]),
});

const jsonSchema = {
  type: "object",
  properties: {
    summary: { type: "string" },
    strengths: { type: "array", items: { type: "string" } },
    gaps: { type: "array", items: { type: "string" } },
    recommendation: { type: "string", enum: ["strong_yes", "yes", "lean_no", "no"] },
  },
  required: ["summary", "strengths", "gaps", "recommendation"],
};

const SYSTEM = `You are the Report Writer agent of a technical skill assessment platform.
Given graded results, write a concise, evidence-based report for the hiring team.
- summary: 3-5 sentences on overall skill profile, grounded only in the results given.
- strengths / gaps: short bullet phrases (max 5 each), each tied to a skill.
- recommendation: strong_yes | yes | lean_no | no for the target role, consistent with the scores and pass mark.
Do not speculate about the person's background, personality or identity. Reply with JSON only.`;

export function mockReport(req: ReportRequest): Report {
  const sorted = [...req.skills].sort((a, b) => b.score - a.score);
  const recommendation: Recommendation =
    req.overall >= Math.max(85, req.passScore + 15) ? "strong_yes"
    : req.overall >= req.passScore ? "yes"
    : req.overall >= req.passScore - 15 ? "lean_no"
    : "no";
  return {
    summary: `Overall score ${req.overall}% against a pass mark of ${req.passScore}% for "${req.assessmentTitle}".`,
    strengths: sorted.filter((s) => s.score >= 60).map((s) => `${s.name}: ${s.level} (${s.score}%)`),
    gaps: sorted.filter((s) => s.score < 60).map((s) => `${s.name}: ${s.level} (${s.score}%)`),
    recommendation,
  };
}

export async function writeReport(env: Env, req: ReportRequest): Promise<Report> {
  const user = [
    `Assessment: ${req.assessmentTitle}${req.role ? ` (role: ${req.role})` : ""}`,
    `Pass mark: ${req.passScore}%. Overall score: ${req.overall}%.`,
    `Skill scores:\n${req.skills.map((s) => `- ${s.name}: ${s.score}% (${s.level})`).join("\n")}`,
    `Graded items:\n${req.items
      .map((i, n) => `${n + 1}. [${i.skill}, ${i.type}, difficulty ${i.difficulty}] score ${Math.round(i.score * 100)}% — ${i.feedback.slice(0, 300)}`)
      .join("\n")}`,
  ].join("\n\n");

  return callJson(env, {
    agent: "Report Writer",
    system: SYSTEM,
    user,
    schema,
    jsonSchema,
    maxTokens: 1000,
    temperature: 0.3,
    mock: () => mockReport(req),
  });
}
