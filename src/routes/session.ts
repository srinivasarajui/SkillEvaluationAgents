import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import { createAccountInvitation, findPendingInvitation, renewAccountInvitation } from "../auth/invitations";
import { acceptInviteUrl, appOrigin } from "../lib/links";
import { linkMail, sendMail } from "../lib/mailer";
import { evaluationState, type ItemRow, type SessionRow, type TestRow } from "../lib/types";
import { addMs, fail, nowIso, parseJson, sha256Hex } from "../lib/util";
import { answerRequest, json, sessionEvents } from "../lib/validation";
import { recordSessionStart } from "../services/proctoring";
import { takerReport } from "../services/results";
import { newSeed } from "../engine/rng";
import {
  answerItem, endSession, GRACE_MS, listItems, loadCtx, openNextItem, recordActivity, remainingMs, type NextResult, type SessionCtx,
} from "../services/session";

/** Test-taker API, scoped to one session by its unguessable token. */
const MAX_EVENTS = 500;

/** How soon a test taker may ask for another "create your account" email. */
const ACCOUNT_EMAIL_COOLDOWN_MS = 10 * 60_000;

async function resolve(env: Env, token: string): Promise<SessionCtx> {
  if (!token || token.length < 20 || token.length > 100) fail(404, "Invitation not found");
  const hash = await sha256Hex(token);
  // The private link token, or the account link token shown under "My tests" (see src/lib/links.ts).
  const s =
    (await env.DB.prepare("SELECT * FROM sessions WHERE token_hash = ?").bind(hash).first<SessionRow>()) ??
    (await env.DB.prepare("SELECT * FROM sessions WHERE account_token_hash = ?").bind(hash).first<SessionRow>());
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

/**
 * How the test ended, as the person sees it. Walking away and an active time-up both read "time_up": the
 * person sees the same calm "time is up" message, and only staff see the difference.
 */
function takerEndKind(s: SessionRow) {
  if (!s.end_kind) return null;
  return s.end_kind === "left_without_finishing" ? ("time_up" as const) : s.end_kind;
}

function state(ctx: SessionCtx) {
  const s = ctx.session;
  const ended = ["completed", "evaluating", "evaluated", "failed"].includes(s.status);
  return {
    status: ended ? "ended" : s.status,
    evaluated: s.status === "evaluated",
    evaluation: evaluationState(s.status),
    end_reason: s.end_reason,
    end_kind: takerEndKind(s),
    /** False when there is no score for the person to see (ended early) or it is for staff only (walked away). */
    results_shared: !ended || s.score_visibility === "default",
    started_at: s.started_at,
    deadline_at: s.deadline_at,
    remaining_seconds: s.status === "in_progress" ? Math.max(0, Math.floor(remainingMs(s) / 1000)) : null,
    server_time: nowIso(),
  };
}

async function respondNext(env: Env, ctx: SessionCtx, next: NextResult) {
  if ("end" in next) {
    await endSession(env, ctx.session, next.end);
    return { ...state(ctx), item: null, progress: null };
  }
  const items = await listItems(env.DB, ctx.session.id);
  const number = items.filter((i) => i.parent_item_id === null && i.status !== "skipped").length;
  return { ...state(ctx), item: publicItem(next.item, ctx, number), progress: progressOf(items, ctx.test.max_questions) };
}

/**
 * The shape of the test so far, for the take page's progress strip: the planned number of questions and, in
 * order, each question shown with whether it is answered or current and whether it is a follow-up. Carries
 * no topics, difficulties or scores.
 */
export function progressOf(items: ItemRow[], planned: number) {
  const trail = items
    .filter((i) => i.status !== "skipped")
    .map((i) => ({ followup: i.parent_item_id !== null, state: i.status === "presented" ? ("current" as const) : ("answered" as const) }));
  return { planned, trail };
}

export const session = new Hono<AppEnv>()
  .get("/:token", async (c) => {
    const ctx = await resolve(c.env, c.req.param("token"));
    const person = await c.env.DB.prepare(
      `SELECT p.name, (p.user_id IS NOT NULL OR EXISTS (SELECT 1 FROM auth_user u WHERE u.email = p.email)) AS has_account
       FROM people p WHERE p.id = ?`,
    ).bind(ctx.session.person_id).first<{ name: string; has_account: number }>();
    const t = ctx.test;
    return c.json({
      ...state(ctx),
      person_name: person?.name ?? "",
      /** Whether this person already has an account (the page then suggests signing in instead of creating one). */
      has_account: !!person?.has_account,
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
  })

  .post("/:token/start", async (c) => {
    const ctx = await resolve(c.env, c.req.param("token"));
    const s = ctx.session;
    if (s.status === "invited") {
      if (ctx.test.status !== "published") fail(409, "This test is no longer available");
      const started = nowIso();
      const deadline = addMs(started, ctx.test.duration_minutes * 60_000);
      const seed = newSeed();
      const res = await c.env.DB.prepare(
        `UPDATE sessions SET status = 'in_progress', started_at = ?, deadline_at = ?, seed = ?, last_activity_at = ?
         WHERE id = ? AND status = 'invited'`,
      ).bind(started, deadline, seed, started, s.id).run();
      if (res.meta.changes) {
        Object.assign(s, { status: "in_progress", started_at: started, deadline_at: deadline, seed, last_activity_at: started });
        await recordSessionStart(c.env, s.id, c.req.raw); // proctoring level, IP and browser at start
      }
      else Object.assign(s, await c.env.DB.prepare("SELECT * FROM sessions WHERE id = ?").bind(s.id).first<SessionRow>());
    }
    requireInProgress(s);
    return c.json(await respondNext(c.env, ctx, await openNextItem(c.env, ctx, await listItems(c.env.DB, s.id))));
  })

  .get("/:token/current", async (c) => {
    const ctx = await resolve(c.env, c.req.param("token"));
    if (ctx.session.status !== "in_progress") return c.json({ ...state(ctx), item: null, progress: null });
    return c.json(await respondNext(c.env, ctx, await openNextItem(c.env, ctx, await listItems(c.env.DB, ctx.session.id))));
  })

  .post("/:token/answer", json(answerRequest), async (c) => {
    const ctx = await resolve(c.env, c.req.param("token"));
    requireInProgress(ctx.session);
    const input = c.req.valid("json");
    const next = await answerItem(c.env, ctx, input.item_id, input);
    return c.json(await respondNext(c.env, ctx, next));
  })

  /** A light "still here" signal from the open take page; it decides whether a time-up counts as walking away. */
  .post("/:token/heartbeat", async (c) => {
    const ctx = await resolve(c.env, c.req.param("token"));
    requireInProgress(ctx.session);
    await recordActivity(c.env.DB, ctx.session);
    return c.json({ remaining_seconds: Math.max(0, Math.floor(remainingMs(ctx.session) / 1000)), server_time: nowIso() });
  })

  /** "End test": the session ends now, with no score (DECISIONS: ending a test early). */
  .post("/:token/finish", async (c) => {
    const ctx = await resolve(c.env, c.req.param("token"));
    if (ctx.session.status === "in_progress") await endSession(c.env, ctx.session, "finished_early");
    else requireInProgress(ctx.session);
    return c.json(state(ctx));
  })

  .post("/:token/events", json(sessionEvents), async (c) => {
    const ctx = await resolve(c.env, c.req.param("token"));
    requireInProgress(ctx.session);
    const input = c.req.valid("json");
    const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM session_events WHERE session_id = ?").bind(ctx.session.id).first<{ n: number }>();
    const events = input.events.slice(0, Math.max(0, MAX_EVENTS - (n?.n ?? 0)));
    if (events.length) {
      await c.env.DB.batch(events.map((e) =>
        c.env.DB.prepare("INSERT INTO session_events (session_id, type, detail) VALUES (?, ?, ?)").bind(ctx.session.id, e.type, e.detail)));
    }
    await recordActivity(c.env.DB, ctx.session);
    return c.json({ recorded: events.length });
  })

  /** FR-33: the taker's own report, as the test's visibility allows. */
  .get("/:token/report", async (c) => {
    const ctx = await resolve(c.env, c.req.param("token"));
    const t: TestRow = ctx.test;
    if (t.report_visibility === "evaluator") fail(403, "Results for this test are shared by the evaluation team");
    if (ctx.session.score_visibility === "none") fail(403, "You ended this test early, so there is no score or report.");
    if (ctx.session.score_visibility === "staff") fail(403, "The evaluation team will share the results with you.");
    if (ctx.session.status !== "evaluated") return c.json({ ...state(ctx), ready: false }, 202);
    return c.json({ ...state(ctx), ready: true, ...(await takerReport(c.env.DB, ctx.session, t)) });
  })

  /**
   * "Create an account to keep your results": emails the person a one-time link to create a participant
   * account for the email this invitation was sent to (holding the link alone is not enough).
   */
  .post("/:token/account", async (c) => {
    const ctx = await resolve(c.env, c.req.param("token"));
    const person = await c.env.DB.prepare("SELECT id, name, email, user_id FROM people WHERE id = ?").bind(ctx.session.person_id)
      .first<{ id: string; name: string; email: string; user_id: string | null }>();
    if (!person) fail(404, "Invitation not found");
    if (person.user_id || (await c.env.DB.prepare("SELECT 1 FROM auth_user WHERE email = ?").bind(person.email).first())) {
      fail(409, "You already have an account. Sign in to see your tests and results.");
    }
    const pending = await findPendingInvitation(c.env.DB, person.email);
    if (pending?.kind === "staff") fail(409, "You already have a pending invitation. Please check your inbox.");
    if (pending && Date.now() - Date.parse(pending.created_at) < ACCOUNT_EMAIL_COOLDOWN_MS) {
      fail(429, "We sent you a link a few minutes ago. Please check your inbox.");
    }
    const { row, token } = pending
      ? await renewAccountInvitation(c.env, pending)
      : await createAccountInvitation(c.env, { email: person.email, name: person.name, kind: "participant", personId: person.id, createdBy: "self" });
    if (pending) await c.env.DB.prepare("UPDATE account_invitations SET created_at = ? WHERE id = ?").bind(nowIso(), row.id).run();
    const mail = await sendMail(c.env, linkMail(person.email, "Create your Ardhamaindha? account",
      "You asked to create an account so you can keep your test results in one place.", "Create your account",
      acceptInviteUrl(appOrigin(c.env, c.req.url), token), `This link works until ${row.expires_at.slice(0, 10)} and can be used once.`));
    const [local = "", domain = ""] = person.email.split("@");
    return c.json({ sent: mail.sent, email_hint: `${local.slice(0, 1)}***@${domain}` }, 202);
  });
