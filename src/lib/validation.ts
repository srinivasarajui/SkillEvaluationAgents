import type { Context } from "hono";
import { z } from "zod";
import { FOCUSES, QUESTION_TYPES } from "./types";
import { fail } from "./util";

/** Parse and validate a JSON request body; 400 for bad JSON, 422 with readable issues for invalid data. */
export async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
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

export const topicCreate = z.object({
  name: text(100).min(1),
  description: text(2000).default(""),
  parent_id: z.string().min(1).nullish(),
});
export const topicUpdate = z.object({ name: text(100).min(1).optional(), description: text(2000).optional() });

export const questionMeta = z.object({
  topic_id: z.string().min(1),
  subtopic_id: z.string().min(1).nullish(),
  status: z.enum(["draft", "active", "retired"]).default("active"),
});

export const questionStatusUpdate = z.object({ status: z.enum(["draft", "active", "retired"]) });

export const generateRequest = z.object({
  topic_id: z.string().min(1),
  subtopic_id: z.string().min(1).nullish(),
  type: z.enum(QUESTION_TYPES),
  difficulty: z.number().int().min(1).max(5).default(3),
  focus: z.enum(FOCUSES).optional(),
  count: z.number().int().min(1).max(10).default(3),
  language: text(40).optional(),
});

const testTopic = z.object({
  topic_id: z.string().min(1),
  weight: z.number().positive().max(100).default(1),
  subtopic_ids: z.array(z.string().min(1)).max(50).default([]),
});

/** Test fields without defaults: updates must only touch the keys they send. */
const testFields = z.object({
  title: text(200).min(1),
  description: text(5000),
  purpose: z.enum(["hiring", "internal"]),
  duration_minutes: z.number().int().min(5).max(300),
  start_difficulty: z.number().int().min(1).max(5),
  max_questions: z.number().int().min(1).max(200),
  question_types: z.array(z.enum(QUESTION_TYPES)).min(1),
  source_mode: z.enum(["hybrid", "bank_only", "ai_only"]),
  followups_enabled: z.boolean(),
  max_followups: z.number().int().min(0).max(3),
  report_visibility: z.enum(["evaluator", "candidate_summary", "candidate_full"]),
  topics: z.array(testTopic).min(1).max(20),
});

export const testCreate = testFields.extend({
  description: testFields.shape.description.default(""),
  purpose: testFields.shape.purpose.default("hiring"),
  duration_minutes: testFields.shape.duration_minutes.default(45),
  start_difficulty: testFields.shape.start_difficulty.default(3),
  max_questions: testFields.shape.max_questions.default(40),
  question_types: testFields.shape.question_types.default([...QUESTION_TYPES]),
  source_mode: testFields.shape.source_mode.default("hybrid"),
  followups_enabled: testFields.shape.followups_enabled.default(true),
  max_followups: testFields.shape.max_followups.default(1),
  report_visibility: testFields.shape.report_visibility.optional(),
});
export const testUpdate = testFields.partial();

export const inviteRequest = z.object({
  name: text(200).min(1),
  email: z.string().trim().toLowerCase().pipe(z.email()).pipe(z.string().max(320)),
  kind: z.enum(["candidate", "employee"]).optional(),
  expires_in_days: z.number().int().min(1).max(90).optional(),
});

export const itemOverride = z.object({
  score: z.number().min(0).max(1),
  feedback: text(5000).optional(),
});

/** Answer payload for the current item; which field is used depends on the item type. */
export const answerRequest = z.object({
  item_id: z.string().min(1),
  selected: z.union([z.number().int().min(0), z.array(z.number().int().min(0)).max(20)]).nullish(),
  matches: z.array(z.number().int().min(0).nullable()).max(20).nullish(),
  order: z.array(z.number().int().min(0)).max(20).nullish(),
  text: z.string().max(50000).nullish(),
  code: z.string().max(100000).nullish(),
});

export const sessionEvents = z.object({
  events: z
    .array(
      z.object({
        type: z.enum(["blur", "focus", "paste", "copy", "visibility_hidden", "fullscreen_exit"]),
        detail: text(500).default(""),
      }),
    )
    .min(1)
    .max(50),
});
