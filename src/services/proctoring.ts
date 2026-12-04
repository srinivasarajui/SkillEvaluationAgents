import Bowser from "bowser";
import type { Env } from "../env";
import { addMs, newId, nowIso, parseJson } from "../lib/util";

/**
 * Online proctoring (docs/DECISIONS.md "Online proctoring", docs/PROCTORING_RESEARCH.md §3 and §5).
 *
 * Signals are recorded, never blocked. Proctoring never ends a test and never changes a score: it produces an
 * advisory integrity summary (low / medium / high concern) for a person to review. A single event never raises
 * the concern level; thresholds and durations do.
 */

export const PROCTORING_LEVELS = ["off", "browser", "camera"] as const;
export type ProctoringLevel = (typeof PROCTORING_LEVELS)[number];
export type Severity = "info" | "low" | "medium" | "high";
export type Concern = "low" | "medium" | "high";

/** Decision default: hiring tests Browser, internal tests Off. */
export const defaultLevelFor = (purpose: string): ProctoringLevel => (purpose === "hiring" ? "browser" : "off");

/** Snapshots and raw events are deleted after this many days (the text summary is kept). */
export const RETENTION_DAYS = 90;
/** A client lease lasts this long without a heartbeat (the browser sends one every 30 s). */
export const LEASE_TTL_MS = 75_000;
/** Ingest limits per session. */
export const MAX_EVENTS_PER_SESSION = 1000;
export const MAX_EVENTS_PER_MINUTE = 120;
export const MAX_SNAPSHOTS_PER_SESSION = 150;
export const MIN_SNAPSHOT_GAP_MS = 15_000;
export const MAX_SNAPSHOT_BYTES = 100_000;
/** Signed snapshot links work for this long. */
export const SNAPSHOT_URL_TTL_MS = 5 * 60_000;

/** Event types a test taker's browser may send. The server sets the severity, never the browser. */
export const CLIENT_EVENT_TYPES = [
  "tab_hidden", "window_blur", "fullscreen_exit", "copy", "cut", "paste", "context_menu", "second_tab", "idle",
  "camera_lost", "camera_off", "camera_unavailable", "no_face", "multiple_faces", "face_checks_off", "monitor_unavailable",
] as const;
export type ClientEventType = (typeof CLIENT_EVENT_TYPES)[number];
/** Recorded by the server only. */
export type ServerEventType = "consent" | "second_device" | "ip_change" | "ua_change";
export type EventType = ClientEventType | ServerEventType;

export function severityOf(type: string, durationMs: number | null): Severity {
  switch (type) {
    case "tab_hidden":
      return (durationMs ?? 0) >= 60_000 ? "medium" : "low";
    case "window_blur":
    case "fullscreen_exit":
    case "paste":
    case "ua_change":
    case "no_face":
      return "low";
    case "second_tab":
    case "multiple_faces":
      return "medium";
    case "second_device":
      return "high";
    default:
      // copy, cut, context_menu, idle, ip_change, consent, camera_*, face_checks_off, monitor_unavailable
      return "info";
  }
}

// ---- Rows ------------------------------------------------------------------------------------------------
export interface ProctorSessionRow {
  id: string;
  test_id: string;
  status: string;
  proctoring_level: ProctoringLevel | null;
  proctoring_override_reason: string | null;
  proctoring_consent_json: string | null;
  client_lease_id: string | null;
  client_lease_expires_at: string | null;
  client_ip: string | null;
  client_user_agent: string | null;
  test_level: ProctoringLevel;
  report_visibility: string;
  test_purpose: string;
}

export interface Consent {
  at: string;
  level: ProctoringLevel;
  agreed: boolean;
  /** Camera tests: what happened with the camera on the intro screen. */
  camera: "granted" | "refused" | "unavailable" | "not_needed";
  camera_error?: "denied" | "not_found" | "in_use" | "other";
  /** "My camera can't see me well": face flags are off, without penalty. */
  face_checks_off: boolean;
}

export interface EventRow {
  id: number;
  type: string;
  severity: Severity;
  duration_ms: number | null;
  detail_json: string;
  item_id: string | null;
  client_at: string | null;
  occurred_at: string;
}

const SESSION_SQL = `SELECT s.id, s.test_id, s.status, s.proctoring_level, s.proctoring_override_reason, s.proctoring_consent_json,
    s.client_lease_id, s.client_lease_expires_at, s.client_ip, s.client_user_agent,
    t.proctoring_level AS test_level, t.report_visibility, t.purpose AS test_purpose
  FROM sessions s JOIN tests t ON t.id = s.test_id`;

export const loadProctorSession = (db: D1Database, id: string) =>
  db.prepare(`${SESSION_SQL} WHERE s.id = ?`).bind(id).first<ProctorSessionRow>();

/** The level in force: the per-invitation override (fixed at start), else the test's level. */
export const effectiveLevel = (s: Pick<ProctorSessionRow, "proctoring_level" | "test_level">): ProctoringLevel =>
  s.proctoring_level ?? s.test_level ?? "off";

export const consentOf = (s: Pick<ProctorSessionRow, "proctoring_consent_json">) => parseJson<Consent | null>(s.proctoring_consent_json, null);

// ---- Request facts -----------------------------------------------------------------------------------------
export function clientFacts(req: Request) {
  return {
    ip: req.headers.get("cf-connecting-ip") ?? req.headers.get("x-real-ip") ?? null,
    ua: (req.headers.get("user-agent") ?? "").slice(0, 400) || null,
  };
}

/**
 * Called when a session starts: fixes the proctoring level for the session (the invitation's override or the
 * test's level) and keeps the network address and browser seen at start for later comparison.
 */
export async function recordSessionStart(env: Env, sessionId: string, req: Request) {
  const { ip, ua } = clientFacts(req);
  await env.DB.prepare(
    `UPDATE sessions SET
       proctoring_level = COALESCE(proctoring_level, (SELECT proctoring_level FROM tests WHERE tests.id = sessions.test_id)),
       client_ip = COALESCE(client_ip, ?), client_user_agent = COALESCE(client_user_agent, ?)
     WHERE id = ?`,
  ).bind(ip, ua, sessionId).run();
}

/** "Chrome 120 on macOS" (for neutral wording); also the parts compared for a browser change. */
export function describeUa(ua: string | null) {
  if (!ua) return { browser: "", os: "", label: "an unknown browser" };
  const p = Bowser.getParser(ua);
  const browser = p.getBrowserName() || "";
  const os = p.getOSName() || "";
  const major = (p.getBrowserVersion() ?? "").split(".")[0];
  return { browser, os, label: `${browser || "an unknown browser"}${major ? ` ${major}` : ""}${os ? ` on ${os}` : ""}` };
}

/** True when the browser or operating system differs (a version update alone is not a change). */
export function uaChanged(a: string | null, b: string | null): boolean {
  if (!a || !b || a === b) return false;
  const x = describeUa(a);
  const y = describeUa(b);
  return x.browser !== y.browser || x.os !== y.os;
}

// ---- Recording events ----------------------------------------------------------------------------------------
export interface IncomingEvent {
  type: string;
  duration_ms?: number | null;
  item_id?: string | null;
  at?: string | null;
  detail?: Record<string, unknown>;
}

function eventStmt(db: D1Database, sessionId: string, e: IncomingEvent) {
  const duration = e.duration_ms ?? null;
  return db.prepare(
    "INSERT INTO proctor_events (session_id, item_id, type, severity, duration_ms, detail_json, client_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(sessionId, e.item_id ?? null, e.type, severityOf(e.type, duration), duration, JSON.stringify(e.detail ?? {}), e.at ?? null);
}

export async function recordEvents(env: Env, sessionId: string, events: IncomingEvent[]) {
  if (!events.length) return;
  await env.DB.batch(events.map((e) => eventStmt(env.DB, sessionId, e)));
}

/** Ingest limits: total per session and per minute. Returns how many of `wanted` may be stored. */
export async function eventAllowance(db: D1Database, sessionId: string, wanted: number) {
  const since = addMs(nowIso(), -60_000);
  const r = await db.prepare(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN occurred_at >= ? THEN 1 ELSE 0 END) AS recent FROM proctor_events WHERE session_id = ?`,
  ).bind(since, sessionId).first<{ total: number; recent: number | null }>();
  const total = r?.total ?? 0;
  const recent = r?.recent ?? 0;
  return Math.max(0, Math.min(wanted, MAX_EVENTS_PER_SESSION - total, MAX_EVENTS_PER_MINUTE - recent));
}

/** Server-recorded signals (another device, a new address or browser): at most this many of each type per session. */
export const MAX_SERVER_EVENTS_PER_TYPE = 5;

/**
 * Whether one more server-recorded event of `type` may be stored. These come from requests anyone holding the
 * take link can repeat, so they share the browser ingest limits and have a small cap of their own.
 */
async function serverEventAllowed(db: D1Database, sessionId: string, type: string) {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM proctor_events WHERE session_id = ? AND type = ?").bind(sessionId, type).first<{ n: number }>();
  if ((r?.n ?? 0) >= MAX_SERVER_EVENTS_PER_TYPE) return false;
  return (await eventAllowance(db, sessionId, 1)) > 0;
}

async function hasEvent(db: D1Database, sessionId: string, type: string, key: string, value: string) {
  return !!(await db.prepare(
    `SELECT 1 FROM proctor_events WHERE session_id = ? AND type = ? AND json_extract(detail_json, '$.' || ?) = ? LIMIT 1`,
  ).bind(sessionId, type, key, value).first());
}

/**
 * Network address and browser compared with the start of the session. An IP change is a neutral fact (mobile
 * networks change it for normal reasons); each new address or browser is recorded once.
 */
export async function checkClientChange(env: Env, s: ProctorSessionRow, req: Request) {
  const { ip, ua } = clientFacts(req);
  const out: IncomingEvent[] = [];
  if (s.client_ip && ip && ip !== s.client_ip && !(await hasEvent(env.DB, s.id, "ip_change", "ip", ip))
    && (await serverEventAllowed(env.DB, s.id, "ip_change"))) {
    out.push({ type: "ip_change", detail: { ip } });
  }
  if (s.client_user_agent && ua && uaChanged(s.client_user_agent, ua) && !(await hasEvent(env.DB, s.id, "ua_change", "ua", ua))
    && (await serverEventAllowed(env.DB, s.id, "ua_change"))) {
    out.push({ type: "ua_change", detail: { ua, from: describeUa(s.client_user_agent).label, to: describeUa(ua).label } });
  }
  await recordEvents(env, s.id, out);
  return out.length;
}

/**
 * One live browser per session. The holder renews its lease with each heartbeat; a different lease id while the
 * lease is live is a second browser or device, recorded once per lease id. Nobody is blocked.
 */
export async function touchLease(env: Env, s: ProctorSessionRow, leaseId: string): Promise<{ conflict: boolean; recorded: boolean }> {
  const now = nowIso();
  const free = !s.client_lease_id || s.client_lease_id === leaseId || !s.client_lease_expires_at || s.client_lease_expires_at < now;
  if (free) {
    const res = await env.DB.prepare(
      `UPDATE sessions SET client_lease_id = ?, client_lease_expires_at = ?
       WHERE id = ? AND (client_lease_id IS NULL OR client_lease_id = ? OR client_lease_expires_at IS NULL OR client_lease_expires_at < ?)`,
    ).bind(leaseId, addMs(now, LEASE_TTL_MS), s.id, leaseId, now).run();
    if (res.meta.changes) {
      s.client_lease_id = leaseId;
      return { conflict: false, recorded: false };
    }
  }
  if (!(await hasEvent(env.DB, s.id, "second_device", "lease", leaseId)) && (await serverEventAllowed(env.DB, s.id, "second_device"))) {
    await recordEvents(env, s.id, [{ type: "second_device", detail: { lease: leaseId } }]);
    return { conflict: true, recorded: true };
  }
  return { conflict: true, recorded: false };
}

/** Recompute the advisory summary after new events; keeps the review status and note. */
export async function refreshSummary(env: Env, s: ProctorSessionRow) {
  const { results } = await env.DB.prepare(
    "SELECT id, type, severity, duration_ms, detail_json, item_id, client_at, occurred_at FROM proctor_events WHERE session_id = ? ORDER BY occurred_at, id",
  ).bind(s.id).all<EventRow>();
  const snaps = await env.DB.prepare("SELECT COUNT(*) AS n FROM proctor_snapshots WHERE session_id = ?").bind(s.id).first<{ n: number }>();
  const summary = summarize(results, { level: effectiveLevel(s), consent: consentOf(s), snapshots: snaps?.n ?? 0 });
  await env.DB.prepare(
    `INSERT INTO integrity_reviews (session_id, level, summary_json, computed_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET level = excluded.level, summary_json = excluded.summary_json, computed_at = excluded.computed_at`,
  ).bind(s.id, summary.concern, JSON.stringify(summary), nowIso()).run();
  return summary;
}

// ---- Integrity summary (pure) ------------------------------------------------------------------------------
export interface SummaryLine {
  key: string;
  text: string;
  count: number;
  /** Whether this line counted towards the concern level. */
  weighs: boolean;
}

export interface IntegritySummary {
  concern: Concern;
  points: number;
  level: ProctoringLevel;
  lines: SummaryLine[];
  counts: Record<string, number>;
  /** Total time away from the test tab or window, in ms. */
  away_ms: number;
  snapshots: number;
}

export function formatDuration(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m} min ${r} s` : `${m} min`;
}

const times = (n: number) => (n === 1 ? "once" : `${n} times`);

/**
 * Thresholds (docs/PROCTORING_RESEARCH.md §5: never from a single event):
 *  - away from the tab/window: 3+ times or 60 s+ in total → 1 point; 8+ times or 5 min+ → 2 points
 *  - left full screen 3+ times → 1; copy/cut/paste 5+ times → 1
 *  - second tab 2+ times → 1; another browser or device: 1 time → 1, 2+ times → 2
 *  - no face 3+ periods or 60 s+ → 1, 5 min+ → 2; more than one face: 1 time → 1, 2+ times → 2
 *  - browser or operating system changed → 1
 * Concern: medium at 2 points, high at 4. Fewer than two non-informational events is always low.
 * Camera refused or unavailable, idle time and network address changes are shown but never weigh.
 */
export function summarize(
  events: Pick<EventRow, "type" | "severity" | "duration_ms" | "detail_json">[],
  ctx: { level: ProctoringLevel; consent: Consent | null; snapshots: number },
): IntegritySummary {
  const counts: Record<string, number> = {};
  const dur: Record<string, number> = {};
  for (const e of events) {
    counts[e.type] = (counts[e.type] ?? 0) + 1;
    dur[e.type] = (dur[e.type] ?? 0) + (e.duration_ms ?? 0);
  }
  const n = (t: string) => counts[t] ?? 0;
  const lines: SummaryLine[] = [];
  let points = 0;
  const add = (key: string, text: string, count: number, p: number) => {
    lines.push({ key, text, count, weighs: p > 0 });
    points += p;
  };

  const awayN = n("tab_hidden") + n("window_blur");
  const awayMs = (dur.tab_hidden ?? 0) + (dur.window_blur ?? 0);
  if (awayN) {
    const p = awayN >= 8 || awayMs >= 300_000 ? 2 : awayN >= 3 || awayMs >= 60_000 ? 1 : 0;
    add("away", `Left the test tab or window ${times(awayN)}, ${formatDuration(awayMs)} in total.`, awayN, p);
  }
  if (n("fullscreen_exit")) add("fullscreen_exit", `Left full screen ${times(n("fullscreen_exit"))}.`, n("fullscreen_exit"), n("fullscreen_exit") >= 3 ? 1 : 0);
  const clip = n("copy") + n("cut") + n("paste");
  if (clip) {
    const parts = [["copy", "copied"], ["cut", "cut"], ["paste", "pasted"]].filter(([t]) => n(t!)).map(([t, w]) => `${w} ${times(n(t!))}`);
    add("clipboard", `Clipboard: ${parts.join(", ")}.`, clip, clip >= 5 ? 1 : 0);
  }
  if (n("context_menu")) add("context_menu", `Opened the right-click menu ${times(n("context_menu"))}.`, n("context_menu"), 0);
  if (n("second_tab")) add("second_tab", `The test was open in another tab of the same browser ${times(n("second_tab"))}.`, n("second_tab"), n("second_tab") >= 2 ? 1 : 0);
  if (n("second_device")) add("second_device", `The test was opened in another browser or on another device ${times(n("second_device"))}.`, n("second_device"), n("second_device") >= 2 ? 2 : 1);
  if (n("ua_change")) add("ua_change", `The browser or operating system changed during the test ${times(n("ua_change"))}.`, n("ua_change"), 1);
  if (n("ip_change")) add("ip_change", `The network address changed ${times(n("ip_change"))}. This is often normal, for example on mobile networks.`, n("ip_change"), 0);
  if (n("idle")) add("idle", `No keyboard or mouse activity for a while ${times(n("idle"))}, ${formatDuration(dur.idle ?? 0)} in total. This is only noted.`, n("idle"), 0);
  if (n("no_face")) {
    const ms = dur.no_face ?? 0;
    add("no_face", `No face was visible to the camera ${times(n("no_face"))}, ${formatDuration(ms)} in total.`, n("no_face"), ms >= 300_000 ? 2 : n("no_face") >= 3 || ms >= 60_000 ? 1 : 0);
  }
  if (n("multiple_faces")) add("multiple_faces", `More than one face was visible ${times(n("multiple_faces"))}.`, n("multiple_faces"), n("multiple_faces") >= 2 ? 2 : 1);

  if (ctx.level === "camera") {
    const c = ctx.consent;
    if (c && c.camera !== "granted") add("camera_unavailable", "The camera was not used for this test. The test continued without it.", 1, 0);
    else if (n("camera_unavailable")) add("camera_unavailable", "The camera was not available. The test continued without it.", n("camera_unavailable"), 0);
    if (n("camera_off")) add("camera_off", `The camera was turned off during the test ${times(n("camera_off"))}.`, n("camera_off"), 0);
    if (n("camera_lost")) add("camera_lost", `The camera stopped during the test ${times(n("camera_lost"))}.`, n("camera_lost"), 0);
    if (c?.face_checks_off || n("face_checks_off")) add("face_checks_off", "Face checks were turned off at the person's request (\"my camera can't see me well\").", 1, 0);
    if (n("monitor_unavailable")) add("monitor_unavailable", "Face checks could not run in this browser.", 1, 0);
  }

  const weighty = events.filter((e) => e.severity !== "info").length;
  const concern: Concern = weighty < 2 ? "low" : points >= 4 ? "high" : points >= 2 ? "medium" : "low";
  return { concern, points, level: ctx.level, lines, counts, away_ms: awayMs, snapshots: ctx.snapshots };
}

// ---- Snapshots ---------------------------------------------------------------------------------------------
const isJpeg = (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

export async function storeSnapshot(
  env: Env,
  sessionId: string,
  body: ArrayBuffer,
  meta: { reason: "random" | "event" | "check"; face_count: number | null; width: number | null; height: number | null; taken_at?: string },
): Promise<{ id: string } | { error: string; status: 409 | 413 | 415 | 429 }> {
  const bytes = new Uint8Array(body);
  if (bytes.byteLength > MAX_SNAPSHOT_BYTES) return { error: "The snapshot is too large", status: 413 };
  if (!isJpeg(bytes)) return { error: "Snapshots must be JPEG images", status: 415 };
  const r = await env.DB.prepare("SELECT COUNT(*) AS n, MAX(created_at) AS last FROM proctor_snapshots WHERE session_id = ?")
    .bind(sessionId).first<{ n: number; last: string | null }>();
  if ((r?.n ?? 0) >= MAX_SNAPSHOTS_PER_SESSION) return { error: "No more snapshots are needed for this session", status: 429 };
  if (r?.last && Date.now() - Date.parse(r.last) < MIN_SNAPSHOT_GAP_MS) return { error: "Too many snapshots; try again shortly", status: 429 };
  const id = newId("sn");
  const key = `sessions/${sessionId}/${id}.jpg`;
  await env.SNAPSHOTS.put(key, bytes, { httpMetadata: { contentType: "image/jpeg" }, customMetadata: { session: sessionId } });
  await env.DB.prepare(
    "INSERT INTO proctor_snapshots (id, session_id, r2_key, reason, face_count, width, height, bytes, taken_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(id, sessionId, key, meta.reason, meta.face_count, meta.width, meta.height, bytes.byteLength, meta.taken_at ?? nowIso()).run();
  return { id };
}

// Short-lived signed links for staff (HMAC over id + expiry). The image route also checks proctoring.view.
let ephemeralKey: string | null = null;
function signingSecret(env: Env) {
  const s = env.BETTER_AUTH_SECRET || env.ADMIN_API_KEY;
  if (s) return `snapshots:${s}`;
  ephemeralKey ??= crypto.randomUUID();
  return ephemeralKey;
}

async function hmac(env: Env, data: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(signingSecret(env)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function snapshotUrl(env: Env, id: string, now = Date.now()) {
  const exp = now + SNAPSHOT_URL_TTL_MS;
  return `/api/proctoring/snapshots/${id}?exp=${exp}&sig=${await hmac(env, `${id}.${exp}`)}`;
}

export async function verifySnapshotSignature(env: Env, id: string, exp: string | undefined, sig: string | undefined) {
  if (!exp || !sig || !/^\d+$/.test(exp) || Number(exp) < Date.now()) return false;
  const want = await hmac(env, `${id}.${exp}`);
  if (want.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}

// ---- Retention ---------------------------------------------------------------------------------------------
/**
 * Cron: delete snapshot images and raw events older than RETENTION_DAYS. Snapshot rows are kept with deleted_at
 * so the timeline still shows a snapshot existed; the integrity summary (integrity_reviews) is kept.
 */
export async function purgeProctoringData(env: Env, now = new Date()) {
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * 86_400_000).toISOString();
  let snapshots = 0;
  for (let round = 0; round < 10; round++) {
    const { results } = await env.DB.prepare(
      "SELECT id, r2_key FROM proctor_snapshots WHERE deleted_at IS NULL AND created_at < ? ORDER BY created_at LIMIT 500",
    ).bind(cutoff).all<{ id: string; r2_key: string }>();
    if (!results.length) break;
    await env.SNAPSHOTS.delete(results.map((r) => r.r2_key));
    const stamp = now.toISOString();
    await env.DB.batch(results.map((r) => env.DB.prepare("UPDATE proctor_snapshots SET deleted_at = ? WHERE id = ?").bind(stamp, r.id)));
    snapshots += results.length;
    if (results.length < 500) break;
  }
  const ev = await env.DB.prepare("DELETE FROM proctor_events WHERE occurred_at < ?").bind(cutoff).run();
  // The network address and browser string are proctoring data too: clear them once the session is past retention.
  const cl = await env.DB.prepare(
    `UPDATE sessions SET client_ip = NULL, client_user_agent = NULL
     WHERE (client_ip IS NOT NULL OR client_user_agent IS NOT NULL) AND COALESCE(ended_at, deadline_at, started_at, created_at) < ?`,
  ).bind(cutoff).run();
  return { snapshots, events: ev.meta.changes ?? 0, clients: cl.meta.changes ?? 0 };
}
