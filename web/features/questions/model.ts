import { z } from "zod";
import type { Question } from "@/lib/queries";
import { FOCUSES, QUESTION_TYPES, type QuestionType } from "@/lib/format";

/** Editable form shape for every question type (all text inputs are strings; converted on submit). */
export interface QuestionFormValues {
  topic_id: string;
  subtopic_id: string;
  status: "draft" | "active" | "retired";
  type: QuestionType;
  prompt: string;
  difficulty: string;
  focus: (typeof FOCUSES)[number];
  options: { value: string }[];
  correct: number[];
  explanation: string;
  pairs: { left: string; right: string }[];
  distractors: { value: string }[];
  items: { value: string }[];
  rubric: string;
  reference_answer: string;
  language: string;
  starter_code: string;
}

const blank = (n: number) => Array.from({ length: n }, () => ({ value: "" }));

export function emptyQuestion(type: QuestionType = "mcq_single", topic_id = "", subtopic_id = ""): QuestionFormValues {
  return {
    topic_id,
    subtopic_id,
    status: "active",
    type,
    prompt: "",
    difficulty: "3",
    focus: type === "text" ? "design" : type === "coding" || type === "ordering" ? "application" : "knowledge",
    options: blank(type === "mcq_multi" ? 5 : 4),
    correct: type === "mcq_multi" ? [] : [],
    explanation: "",
    pairs: Array.from({ length: 3 }, () => ({ left: "", right: "" })),
    distractors: [],
    items: blank(4),
    rubric: "",
    reference_answer: "",
    language: "python",
    starter_code: "",
  };
}

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : []);

/** A bank question (admin view, with its answer key) as form values. */
export function fromQuestion(q: Question): QuestionFormValues {
  const r = q as unknown as Record<string, unknown>;
  const base = emptyQuestion(q.type as QuestionType, q.topic_id, q.subtopic_id ?? "");
  const options = strings(r.options);
  const left = strings(r.left);
  const right = strings(r.right);
  return {
    ...base,
    status: q.status,
    prompt: String(r.prompt ?? ""),
    difficulty: String(r.difficulty ?? 3),
    focus: (FOCUSES as readonly string[]).includes(String(r.focus)) ? (r.focus as QuestionFormValues["focus"]) : "knowledge",
    options: options.length ? options.map((value) => ({ value })) : base.options,
    correct: Array.isArray(r.correct) ? r.correct.map(Number) : typeof r.correct === "number" ? [r.correct] : [],
    explanation: String(r.explanation ?? ""),
    pairs: left.length ? left.map((l, i) => ({ left: l, right: right[i] ?? "" })) : base.pairs,
    distractors: right.slice(left.length).map((value) => ({ value })),
    items: strings(r.items).length ? strings(r.items).map((value) => ({ value })) : base.items,
    rubric: String(r.rubric ?? ""),
    reference_answer: String(r.reference_answer ?? ""),
    language: String(r.language ?? "python"),
    starter_code: String(r.starter_code ?? ""),
  };
}

const filled = (xs: { value: string }[]) => xs.map((x) => x.value.trim()).filter(Boolean);
const distinct = (xs: string[]) => new Set(xs.map((x) => x.toLowerCase())).size === xs.length;

/** Client-side checks that mirror the server's (src/lib/questions.ts), with friendlier messages. */
export const questionFormSchema = z
  .object({
    topic_id: z.string().min(1, "Choose a topic"),
    subtopic_id: z.string(),
    status: z.enum(["draft", "active", "retired"]),
    type: z.enum(QUESTION_TYPES),
    prompt: z.string().trim().min(5, "Write the question (at least 5 characters)").max(10000),
    difficulty: z.string().regex(/^[1-5]$/, "Choose a difficulty from 1 to 5"),
    focus: z.enum(FOCUSES),
    options: z.array(z.object({ value: z.string() })),
    correct: z.array(z.number()),
    explanation: z.string().max(5000),
    pairs: z.array(z.object({ left: z.string(), right: z.string() })),
    distractors: z.array(z.object({ value: z.string() })),
    items: z.array(z.object({ value: z.string() })),
    rubric: z.string(),
    reference_answer: z.string(),
    language: z.string(),
    starter_code: z.string().max(20000),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (v.type === "mcq_single" || v.type === "mcq_multi") {
      const opts = filled(v.options);
      const [min, max] = v.type === "mcq_single" ? [2, 6] : [3, 8];
      if (opts.length !== v.options.length) issue("options", "Fill in every option, or remove the empty ones");
      else if (opts.length < min || opts.length > max) issue("options", `Give ${min} to ${max} options`);
      else if (!distinct(opts)) issue("options", "Options must be different from each other");
      if (v.type === "mcq_single" && v.correct.length !== 1) issue("correct", "Mark the correct option");
      if (v.type === "mcq_multi" && (v.correct.length < 1 || v.correct.length >= v.options.length)) issue("correct", "Mark at least one correct option, but not all of them");
    }
    if (v.type === "matching") {
      if (v.pairs.some((p) => !p.left.trim() || !p.right.trim())) issue("pairs", "Fill in both sides of every pair");
      else if (v.pairs.length < 3 || v.pairs.length > 8) issue("pairs", "Give 3 to 8 pairs");
      else if (!distinct(v.pairs.map((p) => p.left.trim())) || !distinct([...v.pairs.map((p) => p.right.trim()), ...filled(v.distractors)]))
        issue("pairs", "Items on each side must be different from each other");
      if (filled(v.distractors).length > 3) issue("distractors", "At most 3 extra answers");
    }
    if (v.type === "ordering") {
      const items = filled(v.items);
      if (items.length !== v.items.length) issue("items", "Fill in every step, or remove the empty ones");
      else if (items.length < 3 || items.length > 8) issue("items", "Give 3 to 8 steps");
      else if (!distinct(items)) issue("items", "Steps must be different from each other");
    }
    if (v.type === "text" || v.type === "coding") {
      if (v.rubric.trim().length < 10) issue("rubric", "Describe what a good answer covers (at least 10 characters)");
      if (!v.reference_answer.trim()) issue("reference_answer", "Give a model answer");
    }
    if (v.type === "coding" && !v.language.trim()) issue("language", "Name the language, e.g. python");
  });

/** Form values → the question body the API expects. */
export function toBody(v: QuestionFormValues) {
  const common = { prompt: v.prompt.trim(), difficulty: Number(v.difficulty), focus: v.focus };
  switch (v.type) {
    case "mcq_single":
      return { type: v.type, ...common, options: filled(v.options), correct: v.correct[0] ?? 0, explanation: v.explanation };
    case "mcq_multi":
      return { type: v.type, ...common, options: filled(v.options), correct: [...v.correct].sort((a, b) => a - b), explanation: v.explanation };
    case "matching":
      return { type: v.type, ...common, left: v.pairs.map((p) => p.left.trim()), right: [...v.pairs.map((p) => p.right.trim()), ...filled(v.distractors)] };
    case "ordering":
      return { type: v.type, ...common, items: filled(v.items) };
    case "text":
      return { type: v.type, ...common, rubric: v.rubric.trim(), reference_answer: v.reference_answer.trim() };
    case "coding":
      return { type: v.type, ...common, language: v.language.trim(), starter_code: v.starter_code, rubric: v.rubric.trim(), reference_answer: v.reference_answer.trim() };
  }
}
