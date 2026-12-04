import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { principal, requirePermission, requireUser } from "../auth/principal";
import { fail, nowIso, parseJson, sha256Hex } from "../lib/util";
import { json, query } from "../lib/validation";

/** Events that do not show the person is at the test (they can happen while nobody is there). */
const PASSIVE_EVENTS = new Set(["idle", "no_face", "camera_lost", "camera_off", "camera_unavailable", "monitor_unavailable", "face_checks_off"]);
import {
  checkClientChange, CLIENT_EVENT_TYPES, consentOf, effectiveLevel, eventAllowance, loadProctorSession, recordEvents, refreshSummary,
  RETENTION_DAYS, snapshotUrl, storeSnapshot, summarize, touchLease, verifySnapshotSignature, type Consent, type EventRow,
  type IntegritySummary, type ProctorSessionRow,
} from "../services/proctoring";

/**
 * Proctoring API, mounted at /api/proctoring (docs/DECISIONS.md "Online proctoring").
 *  - Test taker, by the session link token (no sign-in): /session/:token/... consent, lease heartbeat, events,
 *    snapshots, and the plain "what was recorded" summary. Nothing here blocks the test or changes a score.
 *  - Staff with `proctoring.view`: /sessions/:id (summary, timeline, signed snapshot links), /sessions/:id/review,
 *    /snapshots/:id (the image, with a short-lived signature).
 */

const GRACE_MS = 30_000;
const ENDED = ["completed", "evaluating", "evaluated", "failed"];

async function byToken(env: Env, token: string): Promise<ProctorSessionRow> {
  if (!token || token.length < 20 || token.length > 100) fail(404, "Invitation not found");
  const hash = await sha256Hex(token);
  const row = await env.DB.prepare("SELECT id FROM sessions WHERE token_hash = ?1 OR account_token_hash = ?1").bind(hash).first<{ id: string }>();
  const s = row && (await loadProctorSession(env.DB, row.id));
  if (!s) fail(404, "Invitation not found");
  return s;
}

/** Live: in progress and within time (the session routes and the cron close it afterwards). */
async function requireLive(env: Env, s: ProctorSessionRow) {
  if (s.status !== "in_progress") fail(409, "This test is not in progress");
  const d = await env.DB.prepare("SELECT deadline_at FROM sessions WHERE id = ?").bind(s.id).first<{ deadline_at: string | null }>();
  if (d?.deadline_at && Date.parse(d.deadline_at) + GRACE_MS < Date.now()) fail(409, "This test has ended");
}

/**
 * Events may arrive just after the test ends: the page sends what it queued (up to FLUSH_INTERVAL_MS of
 * signals) as it closes, which is after "End test" or the last answer has already ended the session.
 * Accept those for a short grace period, keeping only events from before the end. Returns the end time
 * when the session has ended (null while it is live).
 */
async function requireLiveOrJustEnded(env: Env, s: ProctorSessionRow): Promise<string | null> {
  if (s.status === "in_progress") {
    await requireLive(env, s);
    return null;
  }
  const d = await env.DB.prepare("SELECT ended_at FROM sessions WHERE id = ?").bind(s.id).first<{ ended_at: string | null }>();
  if (!d?.ended_at || Date.parse(d.ended_at) + GRACE_MS < Date.now()) fail(409, "This test is not in progress");
  return d.ended_at;
}

const leaseId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "Invalid lease id");

const consentBody = z.object({
  agreed: z.boolean(),
  camera: z.enum(["granted", "refused", "unavailable", "not_needed"]).default("not_needed"),
  camera_error: z.enum(["denied", "not_found", "in_use", "other"]).optional(),
  face_checks_off: z.boolean().default(false),
});

const detailValue = z.union([z.string().max(200), z.number(), z.boolean()]);
const eventsBody = z.object({
  lease_id: leaseId.optional(),
  events: z
    .array(
      z.object({
        type: z.enum(CLIENT_EVENT_TYPES),
        at: z.iso.datetime().optional(),
        duration_ms: z.number().int().min(0).max(86_400_000).optional(),
        item_id: z.string().max(100).optional(),
        detail: z.record(z.string().max(40), detailValue).refine((d) => Object.keys(d).length <= 8, "Too many detail fields").optional(),
      }),
    )
    .min(1)
    .max(50),
});

const snapshotQuery = z.object({
  reason: z.enum(["random", "event", "check"]).default("random"),
  faces: z.coerce.number().int().min(0).max(20).optional(),
  w: z.coerce.number().int().min(1).max(4096).optional(),
  h: z.coerce.number().int().min(1).max(4096).optional(),
});

const reviewBody = z.object({
  status: z.enum(["reviewed", "open"]).default("reviewed"),
  note: z.string().trim().max(5000).default(""),
});

interface ReviewRow {
  level: "low" | "medium" | "high";
  summary_json: string;
  computed_at: string;
  status: "open" | "reviewed";
  reviewed_by: string | null;
  reviewed_at: string | null;
  note: string;
}

/** The plain summary a test taker may see: what was recorded, without a concern level. */
function takerView(summary: IntegritySummary) {
  return { level: summary.level, lines: summary.lines.map((l) => l.text), snapshots: summary.snapshots };
}

async function currentSummary(env: Env, s: ProctorSessionRow): Promise<{ summary: IntegritySummary; review: ReviewRow | null }> {
  const review = await env.DB.prepare("SELECT * FROM integrity_reviews WHERE session_id = ?").bind(s.id).first<ReviewRow>();
  if (review) return { summary: parseJson<IntegritySummary>(review.summary_json, summarize([], { level: effectiveLevel(s), consent: consentOf(s), snapshots: 0 })), review };
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM proctor_events WHERE session_id = ?").bind(s.id).first<{ n: number }>();
  if (n?.n) {
    await refreshSummary(env, s);
    return currentSummary(env, s);
  }
  return { summary: summarize([], { level: effectiveLevel(s), consent: consentOf(s), snapshots: 0 }), review: null };
}

export const proctoring = new Hono<AppEnv>()
  /** Placeholder kept for the foundation mount test. */
  .get("/status", requirePermission("proctoring.view"), (c) => c.json({ feature: "proctoring", ready: false }))

  // ---- Test taker ------------------------------------------------------------------------------------------
  /** What the intro screen needs: the level in force and what the person already agreed to. */
  .get("/session/:token", async (c) => {
    const s = await byToken(c.env, c.req.param("token"));
    return c.json({
      level: effectiveLevel(s),
      consent: consentOf(s),
      retention_days: RETENTION_DAYS,
      status: ENDED.includes(s.status) ? "ended" : s.status,
    });
  })

  /** Consent from the intro screen (before Start). Withdrawing the camera later is a "camera_off" event. */
  .post("/session/:token/consent", json(consentBody), async (c) => {
    const s = await byToken(c.env, c.req.param("token"));
    if (s.status !== "invited" && s.status !== "in_progress") fail(409, "This test has ended");
    const input = c.req.valid("json");
    const level = effectiveLevel(s);
    if (level !== "off" && !input.agreed) fail(422, "agreed: Please confirm that you have read how this test is proctored");
    const consent: Consent = {
      at: nowIso(),
      level,
      agreed: input.agreed,
      camera: level === "camera" ? (input.camera === "not_needed" ? "unavailable" : input.camera) : "not_needed",
      ...(level === "camera" && input.camera_error ? { camera_error: input.camera_error } : {}),
      face_checks_off: level === "camera" && input.face_checks_off,
    };
    await c.env.DB.prepare(
      `UPDATE sessions SET proctoring_consent_json = ?,
         proctoring_level = COALESCE(proctoring_level, (SELECT proctoring_level FROM tests WHERE tests.id = sessions.test_id))
       WHERE id = ?`,
    ).bind(JSON.stringify(consent), s.id).run();
    s.proctoring_consent_json = JSON.stringify(consent);
    s.proctoring_level ??= level;
    if (level !== "off") {
      const events: { type: string; detail: Record<string, unknown> }[] = [{ type: "consent", detail: { level, camera: consent.camera } }];
      if (level === "camera" && consent.camera !== "granted") events.push({ type: "camera_unavailable", detail: { reason: consent.camera_error ?? consent.camera } });
      if (consent.face_checks_off) events.push({ type: "face_checks_off", detail: {} });
      await recordEvents(c.env, s.id, events);
      await refreshSummary(c.env, s);
    }
    return c.json({ level, consent });
  })

  /** Heartbeat every ~30 s: renews this browser's lease; a second live browser or device is recorded. */
  .post("/session/:token/lease", json(z.object({ lease_id: leaseId })), async (c) => {
    const s = await byToken(c.env, c.req.param("token"));
    await requireLive(c.env, s);
    if (effectiveLevel(s) === "off") return c.json({ conflict: false, level: "off" as const });
    const { conflict, recorded } = await touchLease(c.env, s, c.req.valid("json").lease_id);
    const changed = await checkClientChange(c.env, s, c.req.raw);
    if (recorded || changed) await refreshSummary(c.env, s);
    return c.json({ conflict, level: effectiveLevel(s) });
  })

  /** Batched browser signals (sent with keepalive). Validated and rate limited; the server sets severities. */
  .post("/session/:token/events", json(eventsBody), async (c) => {
    const s = await byToken(c.env, c.req.param("token"));
    const endedAt = await requireLiveOrJustEnded(c.env, s);
    const level = effectiveLevel(s);
    if (level === "off") return c.json({ recorded: 0 });
    const input = c.req.valid("json");
    const cameraOnly = new Set(["no_face", "multiple_faces", "camera_lost", "camera_off", "camera_unavailable", "face_checks_off", "monitor_unavailable"]);
    const beforeEnd = (e: { at?: string }) => !endedAt || (!!e.at && Date.parse(e.at) <= Date.parse(endedAt));
    const wanted = input.events.filter((e) => (level === "camera" || !cameraOnly.has(e.type)) && beforeEnd(e));
    const allowed = await eventAllowance(c.env.DB, s.id, wanted.length);
    const events = wanted.slice(0, allowed);
    if (endedAt && !events.length) fail(409, "This test has ended");
    await recordEvents(c.env, s.id, events.map((e) => ({ ...e, detail: e.detail ?? {} })));
    // Browser signals show the person is still at the test (walk-away rule); idle and camera notices do not.
    if (events.some((e) => !PASSIVE_EVENTS.has(e.type))) {
      await c.env.DB.prepare("UPDATE sessions SET last_activity_at = ? WHERE id = ? AND status = 'in_progress'").bind(nowIso(), s.id).run();
    }
    if (endedAt) {
      // After the end only signals from before it count; there is no lease or client left to check.
      await refreshSummary(c.env, s);
      return c.json({ recorded: events.length });
    }
    const lease = input.lease_id ? await touchLease(c.env, s, input.lease_id) : null;
    const changed = await checkClientChange(c.env, s, c.req.raw);
    if (events.length || lease?.recorded || changed) await refreshSummary(c.env, s);
    return c.json({ recorded: events.length });
  })

  /** One low-resolution JPEG (Camera level, with consent). Body: the image bytes (Content-Type: image/jpeg). */
  .post("/session/:token/snapshots", query(snapshotQuery), async (c) => {
    const s = await byToken(c.env, c.req.param("token"));
    await requireLive(c.env, s);
    if (effectiveLevel(s) !== "camera" || consentOf(s)?.camera !== "granted") fail(409, "Camera snapshots are not part of this test");
    if (!/^image\/jpeg\b/i.test(c.req.header("Content-Type") ?? "")) fail(415, "Send the snapshot as image/jpeg");
    const len = Number(c.req.header("Content-Length") ?? 0);
    if (len > 100_000) throw new HTTPException(413, { message: "The snapshot is too large" });
    const q = c.req.valid("query");
    const r = await storeSnapshot(c.env, s.id, await c.req.arrayBuffer(), { reason: q.reason, face_count: q.faces ?? null, width: q.w ?? null, height: q.h ?? null });
    if ("error" in r) throw new HTTPException(r.status, { message: r.error });
    return c.json({ id: r.id }, 201);
  })

  /** After the test: a plain summary of what was recorded, when the person may see their report. */
  .get("/session/:token/summary", async (c) => {
    const s = await byToken(c.env, c.req.param("token"));
    if (s.report_visibility === "evaluator") fail(403, "Results for this test are shared by the evaluation team");
    if (!ENDED.includes(s.status)) fail(409, "The summary is available after the test");
    return c.json(takerView((await currentSummary(c.env, s)).summary));
  })

  /** The signed-in person's own summary (My tests → report), with the same visibility rule. */
  .get("/me/sessions/:id/summary", requireUser, async (c) => {
    const p = principal(c);
    if (!p.user) fail(404, "Session not found");
    const own = await c.env.DB.prepare("SELECT s.id FROM sessions s JOIN people pp ON pp.id = s.person_id WHERE s.id = ? AND pp.user_id = ?")
      .bind(c.req.param("id"), p.user.id).first<{ id: string }>();
    const s = own && (await loadProctorSession(c.env.DB, own.id));
    if (!s) fail(404, "Session not found");
    if (s.report_visibility === "evaluator") fail(403, "Results for this test are shared by the evaluation team");
    if (!ENDED.includes(s.status)) fail(409, "The summary is available after the test");
    return c.json(takerView((await currentSummary(c.env, s)).summary));
  })

  // ---- Staff (proctoring.view) ---------------------------------------------------------------------------------
  .get("/sessions/:id", requirePermission("proctoring.view"), async (c) => {
    const s = await loadProctorSession(c.env.DB, c.req.param("id"));
    if (!s) fail(404, "Session not found");
    const { summary, review } = await currentSummary(c.env, s);
    const [{ results: events }, { results: snaps }] = await Promise.all([
      c.env.DB.prepare(
        "SELECT id, type, severity, duration_ms, detail_json, item_id, client_at, occurred_at FROM proctor_events WHERE session_id = ? ORDER BY occurred_at, id LIMIT 1000",
      ).bind(s.id).all<EventRow>(),
      c.env.DB.prepare(
        "SELECT id, reason, face_count, width, height, taken_at, deleted_at FROM proctor_snapshots WHERE session_id = ? ORDER BY taken_at",
      ).bind(s.id).all<{ id: string; reason: string; face_count: number | null; width: number | null; height: number | null; taken_at: string; deleted_at: string | null }>(),
    ]);
    const snapshots = await Promise.all(snaps.map(async (x) => ({ ...x, url: x.deleted_at ? null : await snapshotUrl(c.env, x.id) })));
    return c.json({
      session_id: s.id,
      level: effectiveLevel(s),
      test_level: s.test_level,
      override_reason: s.proctoring_override_reason,
      consent: consentOf(s),
      concern: summary.concern,
      summary,
      review: review
        ? { status: review.status, note: review.note, reviewed_by: review.reviewed_by, reviewed_at: review.reviewed_at, computed_at: review.computed_at }
        : null,
      events: events.map(({ detail_json, ...e }) => ({ ...e, detail: parseJson<Record<string, unknown>>(detail_json, {}) })),
      snapshots,
      retention_days: RETENTION_DAYS,
    });
  })

  /** Mark the integrity summary reviewed (or reopen it), with a note. */
  .post("/sessions/:id/review", requirePermission("proctoring.view"), json(reviewBody), async (c) => {
    const s = await loadProctorSession(c.env.DB, c.req.param("id"));
    if (!s) fail(404, "Session not found");
    const input = c.req.valid("json");
    const { summary } = await currentSummary(c.env, s);
    const reviewed = input.status === "reviewed";
    await c.env.DB.prepare(
      `INSERT INTO integrity_reviews (session_id, level, summary_json, status, reviewed_by, reviewed_at, note) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET status = excluded.status, reviewed_by = excluded.reviewed_by, reviewed_at = excluded.reviewed_at, note = excluded.note`,
    ).bind(s.id, summary.concern, JSON.stringify(summary), input.status, reviewed ? principal(c).actorId : null, reviewed ? nowIso() : null, input.note).run();
    const review = (await c.env.DB.prepare("SELECT * FROM integrity_reviews WHERE session_id = ?").bind(s.id).first<ReviewRow>())!;
    return c.json({ review: { status: review.status, note: review.note, reviewed_by: review.reviewed_by, reviewed_at: review.reviewed_at, computed_at: review.computed_at } });
  })

  /** A snapshot image: staff with proctoring.view and a signature that expires within minutes. */
  .get("/snapshots/:id", requirePermission("proctoring.view"), async (c) => {
    const id = c.req.param("id");
    if (!(await verifySnapshotSignature(c.env, id, c.req.query("exp"), c.req.query("sig")))) fail(403, "This snapshot link has expired. Reload the page.");
    const row = await c.env.DB.prepare("SELECT r2_key, deleted_at FROM proctor_snapshots WHERE id = ?").bind(id).first<{ r2_key: string; deleted_at: string | null }>();
    if (!row || row.deleted_at) fail(404, "Snapshot not found");
    const obj = await c.env.SNAPSHOTS.get(row.r2_key);
    if (!obj) fail(404, "Snapshot not found");
    console.log(`proctoring: snapshot ${id} viewed by ${principal(c).actorId}`);
    return new Response(obj.body, {
      headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  });
