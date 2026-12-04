import { z } from "zod";
import { FOCUSES, type QuestionRow } from "./types";

const str = (min: number, max: number) => z.string().trim().min(min).max(max);
const distinct = (xs: string[]) => new Set(xs.map((x) => x.trim().toLowerCase())).size === xs.length;

const common = {
  prompt: str(5, 10000),
  difficulty: z.number().int().min(1).max(5),
  focus: z.enum(FOCUSES).default("knowledge"),
};

/**
 * Canonical bank-question body, per type (FR-3, FR-7).
 * matching: right[i] is the correct match for left[i]; any extra right items are distractors.
 * ordering: items are listed in the correct order.
 */
export const questionBody = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("mcq_single"),
    ...common,
    options: z.array(str(1, 1000)).min(2).max(6).refine(distinct, "options must be distinct"),
    correct: z.number().int().min(0),
    explanation: z.string().max(5000).default(""),
  }).refine((q) => q.correct < q.options.length, { message: "correct must index an option", path: ["correct"] }),
  z.object({
    type: z.literal("mcq_multi"),
    ...common,
    options: z.array(str(1, 1000)).min(3).max(8).refine(distinct, "options must be distinct"),
    correct: z.array(z.number().int().min(0)).min(1),
    explanation: z.string().max(5000).default(""),
  }).refine((q) => new Set(q.correct).size === q.correct.length && q.correct.every((c) => c < q.options.length) && q.correct.length < q.options.length, {
    message: "correct must list distinct option indexes, and not all options",
    path: ["correct"],
  }),
  z.object({
    type: z.literal("matching"),
    ...common,
    left: z.array(str(1, 500)).min(3).max(8).refine(distinct, "left items must be distinct"),
    right: z.array(str(1, 500)).min(3).max(11).refine(distinct, "right items must be distinct"),
  }).refine((q) => q.right.length >= q.left.length && q.right.length <= q.left.length + 3, {
    message: "right needs one match per left item (aligned by index) plus at most 3 distractors",
    path: ["right"],
  }),
  z.object({
    type: z.literal("ordering"),
    ...common,
    items: z.array(str(1, 500)).min(3).max(8).refine(distinct, "items must be distinct"),
  }),
  z.object({
    type: z.literal("text"),
    ...common,
    rubric: str(10, 5000),
    reference_answer: str(1, 20000),
  }),
  z.object({
    type: z.literal("coding"),
    ...common,
    language: str(1, 40),
    starter_code: z.string().max(20000).default(""),
    rubric: str(10, 5000),
    reference_answer: str(1, 20000),
  }),
]);
export type QuestionBody = z.infer<typeof questionBody>;

/** Split a body into candidate-safe content and the server-only answer key. */
export function splitBody(q: QuestionBody): { content: Record<string, unknown>; key: Record<string, unknown> } {
  switch (q.type) {
    case "mcq_single":
      return { content: { options: q.options }, key: { correct: q.correct, explanation: q.explanation } };
    case "mcq_multi":
      return { content: { options: q.options }, key: { correct: q.correct, explanation: q.explanation } };
    case "matching":
      return { content: { left: q.left, right: q.right }, key: {} };
    case "ordering":
      return { content: { items: q.items }, key: {} };
    case "text":
      return { content: {}, key: { rubric: q.rubric, reference_answer: q.reference_answer } };
    case "coding":
      return {
        content: { language: q.language, starter_code: q.starter_code },
        key: { rubric: q.rubric, reference_answer: q.reference_answer },
      };
  }
}

/** Bank row → editable body (admin view). Stored rows were validated by questionBody on the way in. */
export function rowToBody(row: QuestionRow): QuestionBody {
  const content = JSON.parse(row.content_json) as Record<string, unknown>;
  const key = JSON.parse(row.answer_key_json) as Record<string, unknown>;
  return { type: row.type, prompt: row.prompt, difficulty: row.difficulty, focus: row.focus, ...content, ...key } as QuestionBody;
}
