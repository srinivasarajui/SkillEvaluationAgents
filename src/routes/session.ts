import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import type { ItemRow, SessionRow, TestRow } from "../lib/types";
import { addMs, fail, nowIso, parseJson, sha256Hex } from "../lib/util";
import { answerRequest, body, sessionEvents } from "../lib/validation";
import { loadReport } from "../services/results";
import {
  answerItem, endSession, GRACE_MS, listItems, loadCtx, openNextItem, remainingMs, type NextResult, type SessionCtx,
} from "../services/session";

/** Test-taker API, scoped to one session by its unguessable token. */
export const session = new Hono<AppEnv>();

const MAX_EVENTS = 500;

async function resolve(env: Env, token: string): Promise<SessionCtx> {
  if (!token || token.length < 20 || token.length > 100) fail(404, "Invitation not found");
  const s = await env.DB.prepare("SELECT * FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).first<SessionRow>();
  if (!s) fail(404, "Invitation not found");
  if (s.status === "invited" && Date.parse(s.invite_expires_at) < Date.now()) {
    await env.DB.prepare("UPDATE sessions SET status = 'expired' WHERE id = ? AND status = 'invited'").bind(s.id).run();
    s.status = "expired";
  }
  if (s.status === "in_progress" && s.deadline_at && Date.parse(s.deadline_at) + GRACE_MS < Date.now()) {
    await endSession(env, s, "time_up"); // FR-15: time is enforced server-side
  }
  return loadCtx(env.DB, s);
}

function requireInProgress(s: SessionRow) {
  if (s.status === "in_progress") return;
  if (s.status === "invited") fail(409, "The test has not been started");
  if (s.status === "revoked" || s.status === "expired") fail(410, `This invitation has ${s.status === "revoked" ? "been revoked" : "expired"}`);
  fail(409, "This test has ended");
}

/** Candidate-safe view of an item: never includes the answer key (FR-8). */
function publicItem(item: ItemRow, ctx: SessionCtx, number: number) {
  const content = parseJson<Record<string, unknown>>(item.content_json, {});
  return {
    id: item.id,
    number,
    is_followup: item.parent_item_id !== null,
    type: item.type,
    topic: ctx.topics.get(item.topic_id)?.name ?? "",
    subtopic: item.subtopic_id ? ctx.topics.get(item.subtopic_id)?.name ?? null : null,
    prompt: item.prompt,
    options: content.options ?? null,
    left: content.left ?? null,
    right: content.right ?? null,
    items: content.items ?? null,
    language: content.language ?? null,
    starter_code: content.starter_code ?? null,
  };
}

function state(ctx: SessionCtx) {
  const s = ctx.session;
  const ended = ["completed", "evaluating", "evaluated", "failed"].includes(s.status);
  return {
    status: ended ? "ended" : s.status,
    evaluated: s.status === "evaluated",
    end_reason: s.end_reason,
    started_at: s.started_at,
    deadline_at: s.deadline_at,
    remaining_seconds: s.status === "in_progress" ? Math.max(0, Math.floor(remainingMs(s) / 1000)) : null,
    server_time: nowIso(),
  };
}

async function respondNext(env: Env, ctx: SessionCtx, next: NextResult) {
  if ("end" in next) {
    await endSession(env, ctx.session, next.end);
    return { ...state(ctx), item: null };
  }
  const items = await listItems(env.DB, ctx.session.id);
  const number = items.filter((i) => i.parent_item_id === null && i.status !== "skipped").length;
  return { ...state(ctx), item: publicItem(next.item, ctx, number) };
}

session.get("/:token", async (c) => {
  const ctx = await resolve(c.env, c.req.param("token"));
  const person = await c.env.DB.prepare("SELECT name FROM people WHERE id = ?").bind(ctx.session.person_id).first<{ name: string }>();
  const t = ctx.test;
  return c.json({
    ...state(ctx),
    person_name: person?.name ?? "",
    test: {
      title: t.title,
      description: t.description,
      duration_minutes: t.duration_minutes,
      topics: ctx.plans.map((p) => ({
        name: ctx.topics.get(p.topicId)?.name ?? "",
        subtopics: p.subtopicIds.map((id) => ctx.topics.get(id)?.name ?? ""),
      })),
      question_types: parseJson<string[]>(t.question_types_json, []),
      followups: t.followups_enabled === 1,
      report_available_to_you: t.report_visibility !== "evaluator",
    },
  });
});

session.post("/:token/start", async (c) => {
  const ctx = await resolve(c.env, c.req.param("token"));
  const s = ctx.session;
  if (s.status === "invited") {
    if (ctx.test.status !== "published") fail(409, "This test is no longer available");
    const started = nowIso();
    const deadline = addMs(started, ctx.test.duration_minutes * 60_000);
    const res = await c.env.DB.prepare(
      "UPDATE sessions SET status = 'in_progress', started_at = ?, deadline_at = ? WHERE id = ? AND status = 'invited'",
    ).bind(started, deadline, s.id).run();
    if (res.meta.changes) Object.assign(s, { status: "in_progress", started_at: started, deadline_at: deadline });
    else Object.assign(s, await c.env.DB.prepare("SELECT * FROM sessions WHERE id = ?").bind(s.id).first<SessionRow>());
  }
  requireInProgress(s);
  return c.json(await respondNext(c.env, ctx, await openNextItem(c.env, ctx, await listItems(c.env.DB, s.id))));
});

session.get("/:token/current", async (c) => {
  const ctx = await resolve(c.env, c.req.param("token"));
  if (ctx.session.status !== "in_progress") return c.json({ ...state(ctx), item: null });
  return c.json(await respondNext(c.env, ctx, await openNextItem(c.env, ctx, await listItems(c.env.DB, ctx.session.id))));
});

session.post("/:token/answer", async (c) => {
  const ctx = await resolve(c.env, c.req.param("token"));
  requireInProgress(ctx.session);
  const input = await body(c, answerRequest);
  const next = await answerItem(c.env, ctx, input.item_id, input);
  return c.json(await respondNext(c.env, ctx, next));
});

session.post("/:token/finish", async (c) => {
  const ctx = await resolve(c.env, c.req.param("token"));
  if (ctx.session.status === "in_progress") await endSession(c.env, ctx.session, "finished_early");
  else requireInProgress(ctx.session);
  return c.json(state(ctx));
});

session.post("/:token/events", async (c) => {
  const ctx = await resolve(c.env, c.req.param("token"));
  requireInProgress(ctx.session);
  const input = await body(c, sessionEvents);
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM session_events WHERE session_id = ?").bind(ctx.session.id).first<{ n: number }>();
  const events = input.events.slice(0, Math.max(0, MAX_EVENTS - (n?.n ?? 0)));
  if (events.length) {
    await c.env.DB.batch(events.map((e) =>
      c.env.DB.prepare("INSERT INTO session_events (session_id, type, detail) VALUES (?, ?, ?)").bind(ctx.session.id, e.type, e.detail)));
  }
  return c.json({ recorded: events.length });
});

/** FR-33: the taker's own report, as the test's visibility allows. */
session.get("/:token/report", async (c) => {
  const ctx = await resolve(c.env, c.req.param("token"));
  const t: TestRow = ctx.test;
  if (t.report_visibility === "evaluator") fail(403, "Results for this test are shared by the evaluation team");
  if (ctx.session.status !== "evaluated") return c.json({ ...state(ctx), ready: false }, 202);
  const r = await loadReport(c.env.DB, ctx.session, t);
  const full = t.report_visibility === "candidate_full";
  return c.json({
    ...state(ctx),
    ready: true,
    overall_score: r.overall_score,
    overall_level: r.overall_level,
    topic_scores: r.topic_scores,
    report: r.report && {
      coverage: r.report.coverage,
      summary: r.report.summary,
      ...(full ? { topics: r.report.topics, learning_plan: r.report.learning_plan } : {}),
    },
  });
});
