import type { Context } from "hono";
import { z } from "zod";
import { fail } from "./util";

/** Parse and validate a JSON request body, returning a 422 with readable issues on failure. */
export async function body<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    fail(400, "Request body must be valid JSON");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    fail(422, parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  }
  return parsed.data;
}

const text = (max: number) => z.string().trim().max(max);

export const skillCreate = z.object({
  name: text(100).min(1),
  category: text(100).default("General"),
  description: text(2000).default(""),
});
export const skillUpdate = skillCreate.partial();

export const assessmentSkill = z.object({
  skill_id: z.string().min(1),
  weight: z.number().positive().max(100).default(1),
  target_difficulty: z.number().int().min(1).max(5).default(3),
});

export const assessmentCreate = z.object({
  title: text(200).min(1),
  description: text(5000).default(""),
  role: text(200).default(""),
  duration_minutes: z.number().int().min(1).max(600).default(60),
  pass_score: z.number().int().min(0).max(100).default(60),
  skills: z.array(assessmentSkill).min(1).max(20),
});
export const assessmentUpdate = assessmentCreate.partial();

export const questionType = z.enum(["mcq", "short_answer", "coding"]);

export const questionCreate = z
  .object({
    skill_id: z.string().min(1),
    type: questionType,
    difficulty: z.number().int().min(1).max(5).default(3),
    prompt: text(10000).min(5),
    options: z.array(text(1000).min(1)).min(2).max(6).nullish(),
    correct_option: z.number().int().min(0).nullish(),
    rubric: text(5000).default(""),
    reference_answer: text(20000).default(""),
    language: text(50).nullish(),
    points: z.number().int().min(1).max(100).default(1),
  })
  .superRefine((q, ctx) => {
    if (q.type === "mcq") {
      if (!q.options) ctx.addIssue({ code: "custom", path: ["options"], message: "required for mcq" });
      else if (q.correct_option == null || q.correct_option >= q.options.length)
        ctx.addIssue({ code: "custom", path: ["correct_option"], message: "must index one of the options" });
    } else if (!q.reference_answer && !q.rubric) {
      ctx.addIssue({ code: "custom", path: ["rubric"], message: "open questions need a rubric or reference answer" });
    }
  });

export const questionUpdate = z.object({
  difficulty: z.number().int().min(1).max(5).optional(),
  prompt: text(10000).min(5).optional(),
  options: z.array(text(1000).min(1)).min(2).max(6).nullish(),
  correct_option: z.number().int().min(0).nullish(),
  rubric: text(5000).optional(),
  reference_answer: text(20000).optional(),
  language: text(50).nullish(),
  points: z.number().int().min(1).max(100).optional(),
  position: z.number().int().min(0).optional(),
});

export const generateRequest = z.object({
  skill_id: z.string().min(1),
  type: questionType,
  difficulty: z.number().int().min(1).max(5).optional(),
  count: z.number().int().min(1).max(10).default(3),
  language: text(50).optional(),
  points: z.number().int().min(1).max(100).optional(),
});

export const inviteRequest = z.object({
  name: text(200).min(1),
  email: z.string().trim().toLowerCase().email().max(320),
  expires_in_days: z.number().int().min(1).max(90).optional(),
});

export const answerOverride = z.object({
  score: z.number().min(0).max(1),
  feedback: text(5000).optional(),
});

export const candidateAnswer = z.object({
  response: z.string().max(50000).default(""),
  selected_option: z.number().int().min(0).nullish(),
});

export const candidateEvents = z.object({
  events: z
    .array(z.object({ type: z.enum(["blur", "focus", "paste", "copy", "visibility_hidden", "fullscreen_exit"]), detail: text(500).default("") }))
    .min(1)
    .max(50),
});
