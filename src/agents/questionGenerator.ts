import { z } from "zod";
import type { Env } from "../env";
import type { QuestionType } from "../lib/types";
import { callJson } from "./llm";

export interface GenerateRequest {
  skill: { name: string; category: string; description: string };
  type: QuestionType;
  difficulty: number;
  count: number;
  role?: string;
  /** Prompts already in the assessment, so the agent avoids duplicates. */
  avoid?: string[];
  language?: string;
}

export interface GeneratedQuestion {
  prompt: string;
  options: string[] | null;
  correct_option: number | null;
  rubric: string;
  reference_answer: string;
  language: string | null;
}

const mcqSchema = z
  .object({
    prompt: z.string().min(10),
    options: z.array(z.string().min(1)).min(2).max(6),
    correct_option: z.number().int().min(0),
    explanation: z.string().default(""),
  })
  .refine((q) => q.correct_option < q.options.length, { message: "correct_option out of range" })
  .refine((q) => new Set(q.options.map((o) => o.trim().toLowerCase())).size === q.options.length, {
    message: "options must be distinct",
  });

const openSchema = z.object({
  prompt: z.string().min(10),
  rubric: z.string().min(10),
  reference_answer: z.string().min(1),
});

const DIFFICULTY = ["", "very easy (fundamentals)", "easy", "intermediate", "hard", "expert-level"];

const mcqJsonSchema = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          prompt: { type: "string" },
          options: { type: "array", items: { type: "string" } },
          correct_option: { type: "integer" },
          explanation: { type: "string" },
        },
        required: ["prompt", "options", "correct_option"],
      },
    },
  },
  required: ["questions"],
};

const openJsonSchema = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          prompt: { type: "string" },
          rubric: { type: "string" },
          reference_answer: { type: "string" },
        },
        required: ["prompt", "rubric", "reference_answer"],
      },
    },
  },
  required: ["questions"],
};

const SYSTEM = `You are the Question Generator agent of a technical skill assessment platform.
You write clear, unambiguous, job-relevant questions that measure real skill rather than trivia.
Rules:
- Every question must be self-contained and answerable without external files.
- Never reveal the answer inside the question.
- Multiple-choice: exactly one correct option; distractors must be plausible; no "all of the above".
- Open questions: the rubric lists concrete, gradable criteria with how many of them earn full credit.
- Reply with JSON only.`;

function userPrompt(req: GenerateRequest): string {
  const kind =
    req.type === "mcq"
      ? "multiple-choice questions (4 options each)"
      : req.type === "coding"
        ? `coding exercises${req.language ? ` in ${req.language}` : ""} (the candidate writes code in a text box; the reference_answer is a correct solution)`
        : "short-answer conceptual questions (answerable in a few sentences)";
  const lines = [
    `Write ${req.count} ${kind}.`,
    `Skill: ${req.skill.name} (category: ${req.skill.category}).`,
    req.skill.description ? `Skill description: ${req.skill.description}` : "",
    req.role ? `Target role: ${req.role}.` : "",
    `Difficulty: ${req.difficulty}/5 — ${DIFFICULTY[req.difficulty] ?? "intermediate"}.`,
    req.avoid?.length
      ? `Do not repeat or closely paraphrase these existing questions:\n${req.avoid.slice(0, 30).map((p) => `- ${p.slice(0, 200)}`).join("\n")}`
      : "",
    `Return {"questions": [...]} with exactly ${req.count} items.`,
  ];
  return lines.filter(Boolean).join("\n");
}

export async function generateQuestions(env: Env, req: GenerateRequest): Promise<GeneratedQuestion[]> {
  const user = userPrompt(req);
  const maxTokens = Math.min(4096, 400 + req.count * (req.type === "coding" ? 700 : 350));

  if (req.type === "mcq") {
    const out = await callJson(env, {
      agent: "Question Generator",
      system: SYSTEM,
      user,
      schema: z.object({ questions: z.array(mcqSchema).min(1) }),
      jsonSchema: mcqJsonSchema,
      maxTokens,
      temperature: 0.7,
      mock: () => ({
        questions: Array.from({ length: req.count }, (_, i) => ({
          prompt: `[${req.skill.name} · difficulty ${req.difficulty}] Sample multiple-choice question #${i + 1}: which statement is correct?`,
          options: ["The correct statement", "A plausible distractor", "Another distractor", "A third distractor"],
          correct_option: 0,
          explanation: "Mock question",
        })),
      }),
    });
    return out.questions.slice(0, req.count).map((q) => ({
      prompt: q.prompt.trim(),
      options: q.options.map((o) => o.trim()),
      correct_option: q.correct_option,
      rubric: q.explanation ?? "",
      reference_answer: q.options[q.correct_option] ?? "",
      language: null,
    }));
  }

  const out = await callJson(env, {
    agent: "Question Generator",
    system: SYSTEM,
    user,
    schema: z.object({ questions: z.array(openSchema).min(1) }),
    jsonSchema: openJsonSchema,
    maxTokens,
    temperature: 0.7,
    mock: () => ({
      questions: Array.from({ length: req.count }, (_, i) => ({
        prompt:
          req.type === "coding"
            ? `[${req.skill.name} · difficulty ${req.difficulty}] Write a function sum(xs) that returns the sum of a list of numbers (#${i + 1}).`
            : `[${req.skill.name} · difficulty ${req.difficulty}] Explain a core concept of ${req.skill.name} (#${i + 1}).`,
        rubric: "Full credit: correct, complete and clearly explained. Partial: mostly correct. None: wrong or missing.",
        reference_answer:
          req.type === "coding"
            ? "function sum(xs) { return xs.reduce((a, b) => a + b, 0); }"
            : `A correct explanation of a core concept of ${req.skill.name}.`,
      })),
    }),
  });
  return out.questions.slice(0, req.count).map((q) => ({
    prompt: q.prompt.trim(),
    options: null,
    correct_option: null,
    rubric: q.rubric.trim(),
    reference_answer: q.reference_answer.trim(),
    language: req.type === "coding" ? (req.language ?? null) : null,
  }));
}
