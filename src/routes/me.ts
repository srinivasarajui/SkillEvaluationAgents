import { Hono } from "hono";
import type { AppEnv } from "../env";
import { PERMISSION_CATALOG } from "../auth/permissions";
import { principal, requireUser } from "../auth/principal";
import { levelFor } from "../engine/ability";
import { accountSessionToken, appOrigin, takeUrl } from "../lib/links";
import { evaluationState, type SessionRow, type TestRow } from "../lib/types";
import { fail, sha256Hex } from "../lib/util";
import { takerReport } from "../services/results";

const ENDED = ["completed", "evaluating", "evaluated", "failed"];

interface MySessionRow {
  id: string;
  status: SessionRow["status"];
  delivery: SessionRow["delivery"];
  invite_expires_at: string;
  started_at: string | null;
  deadline_at: string | null;
  ended_at: string | null;
  end_reason: string | null;
  end_kind: SessionRow["end_kind"];
  score_visibility: SessionRow["score_visibility"];
  overall_score: number | null;
  evaluated_at: string | null;
  created_at: string;
  account_token_hash: string | null;
  test_id: string;
  title: string;
  description: string;
  purpose: TestRow["purpose"];
  duration_minutes: number;
  report_visibility: TestRow["report_visibility"];
  test_status: TestRow["status"];
}

/** The signed-in user: who they are, and (for participants) their own tests. */
export const me = new Hono<AppEnv>()
  .use("*", requireUser)

  .get("/", (c) => {
    const p = principal(c);
    const granted = new Set(p.permissions);
    return c.json({
      via: p.via,
      user: p.user,
      kind: p.kind,
      roles: p.roles,
      permissions: PERMISSION_CATALOG.filter((x) => granted.has(x.id)).map((x) => x.id),
    });
  })

  /** "My tests": every session of the test-taker record linked to this account, with a working link. */
  .get("/sessions", async (c) => {
    const p = principal(c);
    if (!p.user) return c.json({ sessions: [] });
    const { results } = await c.env.DB.prepare(
      `SELECT s.id, s.status, s.delivery, s.invite_expires_at, s.started_at, s.deadline_at, s.ended_at, s.end_reason, s.end_kind, s.score_visibility, s.overall_score,
         s.evaluated_at, s.created_at, s.account_token_hash,
         t.id AS test_id, t.title, t.description, t.purpose, t.duration_minutes, t.report_visibility, t.status AS test_status
       FROM sessions s JOIN people pp ON pp.id = s.person_id JOIN tests t ON t.id = s.test_id
       WHERE pp.user_id = ? ORDER BY s.created_at DESC`,
    ).bind(p.user.id).all<MySessionRow>();
    const origin = appOrigin(c.env, c.req.url);
    const now = Date.now();
    const updates: D1PreparedStatement[] = [];
    const sessions = [];
    for (const s of results) {
      const status = s.status === "invited" && Date.parse(s.invite_expires_at) < now ? "expired" : s.status;
      const open = status === "invited" || status === "in_progress";
      const ended = ENDED.includes(status);
      // Ended early: no score exists. Walked away: the score is for staff only (DECISIONS, ending a test early).
      const shared = s.score_visibility === "default";
      const reportVisible = s.report_visibility !== "evaluator" && shared;
      let url: string | null = null;
      if (open || (ended && reportVisible)) {
        const token = await accountSessionToken(c.env, s.id);
        if (token) {
          const hash = await sha256Hex(token);
          if (hash !== s.account_token_hash) updates.push(c.env.DB.prepare("UPDATE sessions SET account_token_hash = ? WHERE id = ?").bind(hash, s.id));
          url = takeUrl(origin, token);
        }
      }
      const showScore = reportVisible && status === "evaluated" && s.overall_score !== null;
      sessions.push({
        id: s.id,
        status: ended ? ("ended" as const) : status,
        evaluated: status === "evaluated",
        evaluation: evaluationState(status),
        delivery: s.delivery,
        test: { id: s.test_id, title: s.title, description: s.description, purpose: s.purpose, duration_minutes: s.duration_minutes },
        invite_expires_at: s.invite_expires_at,
        started_at: s.started_at,
        deadline_at: s.deadline_at,
        ended_at: s.ended_at,
        end_reason: s.end_reason,
        /** As the person sees it: walking away reads as "time_up". */
        end_kind: s.end_kind === "left_without_finishing" ? ("time_up" as const) : s.end_kind,
        results_shared: !ended || shared,
        /** What the person can do now. */
        action: status === "invited" && s.test_status === "published" ? ("start" as const) : status === "in_progress" ? ("continue" as const)
          : ended && reportVisible ? ("view_report" as const) : null,
        url,
        report_available_to_you: s.report_visibility !== "evaluator" && (!ended || shared),
        overall_score: showScore ? s.overall_score : null,
        overall_level: showScore ? levelFor(s.overall_score!) : null,
        created_at: s.created_at,
      });
    }
    if (updates.length) await c.env.DB.batch(updates);
    return c.json({ sessions });
  })

  /** The signed-in person's report for one of their sessions, as the test's visibility allows. */
  .get("/sessions/:id/report", async (c) => {
    const p = principal(c);
    if (!p.user) fail(404, "Session not found");
    const s = await c.env.DB.prepare(
      "SELECT s.* FROM sessions s JOIN people pp ON pp.id = s.person_id WHERE s.id = ? AND pp.user_id = ?",
    ).bind(c.req.param("id"), p.user.id).first<SessionRow>();
    if (!s) fail(404, "Session not found");
    const test = (await c.env.DB.prepare("SELECT * FROM tests WHERE id = ?").bind(s.test_id).first<TestRow>())!;
    if (test.report_visibility === "evaluator") fail(403, "Results for this test are shared by the evaluation team");
    if (s.score_visibility === "none") fail(403, "You ended this test early, so there is no score or report.");
    if (s.score_visibility === "staff") fail(403, "The evaluation team will share the results with you.");
    if (s.status !== "evaluated") return c.json({ session_id: s.id, ready: false as const, evaluation: evaluationState(s.status) }, 202);
    return c.json({ session_id: s.id, ready: true as const, test: { id: test.id, title: test.title }, ...(await takerReport(c.env.DB, s, test)) });
  });
