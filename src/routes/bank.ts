import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { principal, requirePermission } from "../auth/principal";
import { QUESTION_TYPES } from "../lib/types";
import { fail } from "../lib/util";
import { json, query } from "../lib/validation";
import {
  buildRequest, bulkRequest, bulkReview, cancelBuild, coverage, draftsQuery, getBuild, listBuilds, listDrafts, previewBuild,
  recheckQuestion, REVIEW_ACTIONS, startBankBuild,
} from "../services/bank";
import { decideProposals, listProposals, questionStats, runSteward } from "../services/steward";

const coverageQuery = z.object({
  test_id: z.string().optional(),
  topic_id: z.string().optional(),
  types: z.string().optional(),
});

const proposalsQuery = z.object({
  status: z.enum(["pending", "approved", "rejected", "applied", "superseded", "any"]).optional(),
  kind: z.string().optional(),
});

const proposalDecision = z.object({
  ids: z.array(z.string().min(1)).min(1).max(500),
  action: z.enum(["approve", "reject"]),
  note: z.string().trim().max(1000).default(""),
});

const VIEW = ["questions.manage", "questions.review"] as const;

/**
 * Question bank API (WP D), mounted at /api/admin/bank: builds (plan preview, start, progress, cancel),
 * drafts and bulk review, the coverage matrix, question statistics and Bank Steward proposals.
 */
export const bank = new Hono<AppEnv>()
  /** Foundation placeholder (kept for the mount tests). */
  .get("/status", requirePermission(...VIEW), (c) => c.json({ feature: "bank", ready: false }))

  // ---- Builds ----------------------------------------------------------------------------------------
  .post("/builds/preview", requirePermission("questions.manage"), json(buildRequest), async (c) =>
    c.json({ plan: await previewBuild(c.env.DB, c.req.valid("json")) }))

  .post("/builds", requirePermission("questions.manage"), json(buildRequest), async (c) => {
    const build = await startBankBuild(c.env, c.req.valid("json"), principal(c).actorId);
    return c.json({ build }, 201);
  })

  .get("/builds", requirePermission(...VIEW), async (c) => c.json({ builds: await listBuilds(c.env.DB) }))

  .get("/builds/:id", requirePermission(...VIEW), async (c) => {
    const build = await getBuild(c.env.DB, c.req.param("id"));
    if (!build) fail(404, "Build not found");
    const { results: items } = await c.env.DB.prepare(
      "SELECT id, batch_no, topic_id, subtopic_id, type, difficulty, status, question_id, reason FROM bank_build_items WHERE build_id = ? ORDER BY batch_no, id",
    ).bind(build.id).all<{ id: string; batch_no: number; topic_id: string; subtopic_id: string | null; type: string; difficulty: number; status: string; question_id: string | null; reason: string | null }>();
    return c.json({ build, items });
  })

  .post("/builds/:id/cancel", requirePermission("questions.manage"), async (c) => {
    const id = c.req.param("id");
    if (!(await getBuild(c.env.DB, id))) fail(404, "Build not found");
    if (!(await cancelBuild(c.env, id))) fail(409, "This build has already finished");
    return c.json({ build: (await getBuild(c.env.DB, id))! });
  })

  // ---- Drafts and bulk review ------------------------------------------------------------------------
  .get("/drafts", requirePermission(...VIEW), query(draftsQuery), async (c) =>
    c.json({ questions: await listDrafts(c.env.DB, c.req.valid("query")) }))

  .post("/questions/bulk", requirePermission(...VIEW), json(bulkRequest), async (c) => {
    const req = c.req.valid("json");
    const p = principal(c);
    if (REVIEW_ACTIONS.has(req.action)) {
      if (!p.permissions.has("questions.review")) fail(403, 'You need the "questions.review" permission');
    } else if (!p.permissions.has("questions.manage")) fail(403, 'You need the "questions.manage" permission');
    return c.json(await bulkReview(c.env.DB, req, p.actorId));
  })

  .post("/questions/:id/recheck", requirePermission(...VIEW), async (c) => c.json(await recheckQuestion(c.env, c.req.param("id"))))

  .get("/questions/:id/stats", requirePermission(...VIEW), async (c) => c.json(await questionStats(c.env.DB, c.req.param("id"))))

  // ---- Coverage ---------------------------------------------------------------------------------------
  .get("/coverage", requirePermission(...VIEW), query(coverageQuery), async (c) => {
    const q = c.req.valid("query");
    const types = (q.types ?? "").split(",").filter((t): t is (typeof QUESTION_TYPES)[number] => (QUESTION_TYPES as readonly string[]).includes(t));
    return c.json({ coverage: await coverage(c.env.DB, { testId: q.test_id || null, topicId: q.topic_id || null, types: types.length ? types : undefined }) });
  })

  // ---- Bank Steward -----------------------------------------------------------------------------------
  .get("/proposals", requirePermission(...VIEW), query(proposalsQuery), async (c) => {
    const q = c.req.valid("query");
    return c.json({ proposals: await listProposals(c.env.DB, { status: q.status ?? "pending", kind: q.kind }) });
  })

  .post("/proposals/bulk", requirePermission("questions.review"), json(proposalDecision), async (c) => {
    const req = c.req.valid("json");
    return c.json(await decideProposals(c.env, req.ids, req.action, principal(c).actorId, req.note));
  })

  .post("/steward/run", requirePermission(...VIEW), async (c) => c.json({ run: await runSteward(c.env, "manual") }));
