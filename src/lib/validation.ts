import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { questionBody } from "./questions";
import { FOCUSES, QUESTION_TYPES } from "./types";
import { fail } from "./util";

export const formatIssues = (issues: readonly z.core.$ZodIssue[]) =>
  issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");

const JSON_TYPE = /^application\/([a-z0-9.+-]*\+)?json(\s*;|$)/i;

/** True when the request carries a body (Content-Length > 0, or a streamed body). */
function hasBody(req: Request): boolean {
  const len = req.headers.get("content-length");
  if (len !== null) return Number(len) > 0;
  return req.body !== null;
}

/**
 * Typed request validation (feeds hc<AppType>): 400 for malformed JSON, 422 "path: message; ..." for invalid data,
 * 415 for a body that isn't sent as JSON (the validator would otherwise silently read it as {}).
 * A request with no body validates as {} (so all-default schemas need no body).
 */
export const json = <T extends z.ZodType>(schema: T) => {
  const validate = zValidator("json", schema, (r) => {
    if (!r.success) fail(422, formatIssues(r.error.issues));
  });
  return (async (c, next) => {
    const type = c.req.header("Content-Type") ?? "";
    if (!JSON_TYPE.test(type) && hasBody(c.req.raw)) fail(415, "Send the request body as JSON (Content-Type: application/json)");
    return validate(c, next);
  }) as typeof validate;
};

export const query = <T extends z.ZodType>(schema: T) =>
  zValidator("query", schema, (r) => {
    if (!r.success) fail(422, formatIssues(r.error.issues));
  });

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

/** New bank question: placement (topic, sub-topic, status) plus the typed question body. */
export const questionCreate = z.intersection(questionMeta, questionBody);

/** Question edit: only `status` (status change), or any body fields to merge into the stored question. */
export const questionPatch = z.looseObject({ status: z.enum(["draft", "active", "retired"]).optional() });

export const questionListQuery = z.object({
  topic_id: z.string().optional(),
  subtopic_id: z.string().optional(),
  type: z.string().optional(),
  status: z.string().optional(),
  source: z.string().optional(),
  limit: z.string().optional(),
});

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
  /** Share of items (from the 5th on) that may be a deliberate surprise; at most 20% (FR-61). */
  surprise_rate: z.number().min(0).max(0.2),
  /** LLM Calibrator for this test; null follows the AGENT_RUNTIME setting. */
  agent_runtime: z.enum(["off", "on"]).nullable(),
  /** Cohort used for invitations that don't name one. */
  default_cohort_id: z.string().min(1).max(100).nullable(),
  exposure_window_days: z.number().int().min(1).max(3650),
  exposure_soft_cap: z.number().int().min(1).max(1000),
  /** Online proctoring. Create default: hiring "browser", internal "off". */
  proctoring_level: z.enum(["off", "browser", "camera"]),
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
  surprise_rate: testFields.shape.surprise_rate.default(0.15),
  agent_runtime: testFields.shape.agent_runtime.default(null),
  default_cohort_id: testFields.shape.default_cohort_id.default(null),
  exposure_window_days: testFields.shape.exposure_window_days.default(90),
  exposure_soft_cap: testFields.shape.exposure_soft_cap.default(3),
  proctoring_level: testFields.shape.proctoring_level.optional(),
});
export const testUpdate = testFields.partial();

export const inviteRequest = z.object({
  name: text(200).min(1),
  email: z.string().trim().toLowerCase().pipe(z.email()).pipe(z.string().max(320)),
  kind: z.enum(["candidate", "employee"]).optional(),
  expires_in_days: z.number().int().min(1).max(90).optional(),
  /** "account": the person takes the test from their account (My tests); "link": a private link only.
   *  Default: employee → account, candidate → link. */
  delivery: z.enum(["account", "link"]).optional(),
  /** Email the invitation (default true). The link is always returned to the admin as well. */
  notify: z.boolean().default(true),
  /** Cohort (named drive or batch) for exposure control; defaults to the test's default cohort. */
  cohort_id: z.string().min(1).max(100).nullish(),
  /** Team for employees; defaults to the person's team. Setting it also records the person in that team. */
  team_id: z.string().min(1).max(100).nullish(),
  /** Per-invitation proctoring override (e.g. an accessibility accommodation), with the reason. Omit to use the test's level. */
  proctoring_level: z.enum(["off", "browser", "camera"]).optional(),
  proctoring_override_reason: text(500).optional(),
}).refine((v) => !v.proctoring_level || !!v.proctoring_override_reason, {
  path: ["proctoring_override_reason"],
  message: "Give a reason for changing the proctoring level",
});

// ---- Cohorts and teams (exposure groups, FR-56..58) ------------------------------------------------
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");
export const cohortCreate = z.object({
  name: text(120).min(1),
  kind: z.enum(["drive", "batch", "other"]).default("drive"),
  description: text(1000).default(""),
  starts_on: isoDay.nullish(),
  ends_on: isoDay.nullish(),
});
export const cohortUpdate = z.object({
  name: text(120).min(1).optional(),
  kind: z.enum(["drive", "batch", "other"]).optional(),
  description: text(1000).optional(),
  starts_on: isoDay.nullish(),
  ends_on: isoDay.nullish(),
  archived: z.boolean().optional(),
});
export const teamCreate = z.object({
  name: text(120).min(1),
  description: text(1000).default(""),
});
export const teamUpdate = z.object({
  name: text(120).min(1).optional(),
  description: text(1000).optional(),
  archived: z.boolean().optional(),
});
export const personTeam = z.object({ team_id: z.string().min(1).max(100).nullable() });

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

// ---- Accounts, roles and users ------------------------------------------------------------------
export const emailField = z.string().trim().toLowerCase().pipe(z.email()).pipe(z.string().max(320));

const idList = z.array(z.string().min(1).max(100)).max(50);

export const accountInviteRequest = z.object({
  email: emailField,
  name: text(200).default(""),
  kind: z.enum(["staff", "participant"]),
  /** Staff only: roles granted when the invitation is accepted. */
  role_ids: idList.default([]),
  expires_in_days: z.number().int().min(1).max(90).optional(),
  notify: z.boolean().default(true),
});

export const renewInviteRequest = z.object({
  expires_in_days: z.number().int().min(1).max(90).optional(),
  notify: z.boolean().default(true),
});

export const acceptInviteRequest = z.object({
  username: z.string().trim().min(3).max(30).regex(/^[a-zA-Z0-9_.]+$/, "use letters, digits, '.' and '_' only"),
  password: z.string().min(10).max(128),
  name: text(200).min(1).optional(),
});

export const roleCreate = z.object({
  name: text(60).min(1),
  description: text(500).default(""),
  permissions: z.array(z.string().min(1)).max(100).default([]),
});
export const roleUpdate = z.object({
  name: text(60).min(1).optional(),
  description: text(500).optional(),
  permissions: z.array(z.string().min(1)).max(100).optional(),
});

export const userRolesUpdate = z.object({ role_ids: idList });
export const banRequest = z.object({ reason: text(500).optional() });
export const userListQuery = z.object({
  kind: z.enum(["staff", "participant"]).optional(),
  q: z.string().max(200).optional(),
});
export const invitationListQuery = z.object({
  kind: z.enum(["staff", "participant"]).optional(),
  state: z.enum(["pending", "accepted", "revoked", "expired", "all"]).default("pending"),
});
export const convertToAccountRequest = z.object({
  expires_in_days: z.number().int().min(1).max(90).optional(),
  notify: z.boolean().default(true),
});
