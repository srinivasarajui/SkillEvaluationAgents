import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  MAX_EVENTS_PER_MINUTE, purgeProctoringData, severityOf, summarize, uaChanged, type Consent,
} from "../src/services/proctoring";
import { call, makeUser, ORIGIN, req, setup, taker } from "./helpers";

const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const CHROME_NEWER = CHROME.replace("Chrome/120.0.0.0", "Chrome/121.0.0.0");
const FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);

const P = (token: string, sub = "") => `/api/proctoring/session/${token}${sub}`;
const client = (ip = "203.0.113.7", ua = CHROME) => ({ "cf-connecting-ip": ip, "user-agent": ua });

async function start(token: string, headers = client()) {
  const r = await req(`/api/session/${token}/start`, { body: {}, headers });
  expect(r.status).toBe(200);
  return r;
}

async function events(sessionId: string) {
  const { results } = await env.DB.prepare("SELECT type, severity, duration_ms, detail_json FROM proctor_events WHERE session_id = ? ORDER BY id")
    .bind(sessionId).all<{ type: string; severity: string; duration_ms: number | null; detail_json: string }>();
  return results;
}

/** A started, consented session at the given level. */
async function live(level: "off" | "browser" | "camera", opts: { camera?: "granted" | "refused"; test?: Record<string, unknown> } = {}) {
  const ids = await setup({ test: { proctoring_level: level, report_visibility: "candidate_full", ...opts.test } });
  if (level !== "off") {
    const c = await req(P(ids.token, "/consent"), { body: { agreed: true, camera: level === "camera" ? opts.camera ?? "granted" : "not_needed" } });
    expect(c.status).toBe(200);
  }
  await start(ids.token);
  return ids;
}

const ev = (type: string, severity = severityOf(type, null), duration_ms: number | null = null) => ({ type, severity, duration_ms, detail_json: "{}" });

describe("proctoring levels", () => {
  it("defaults to Browser for hiring and Off for internal tests, and can be set or changed on a draft", async () => {
    const hiring = await setup({ publish: false });
    expect((await call(`/api/admin/tests/${hiring.testId}`)).json.test.proctoring_level).toBe("browser");
    const internal = await setup({ publish: false, test: { purpose: "internal" } });
    expect((await call(`/api/admin/tests/${internal.testId}`)).json.test.proctoring_level).toBe("off");
    const camera = await setup({ publish: false, test: { proctoring_level: "camera" } });
    expect((await call(`/api/admin/tests/${camera.testId}`)).json.test.proctoring_level).toBe("camera");
    const patched = await call(`/api/admin/tests/${internal.testId}`, { method: "PATCH", body: { proctoring_level: "browser" } });
    expect(patched.json.test.proctoring_level).toBe("browser");
    expect((await call("/api/admin/tests", { body: { title: "x", topics: [{ topic_id: hiring.topicIds[0] }], proctoring_level: "live" } })).status).toBe(422);
  });

  it("fixes the level on the session at start, and records the network address and browser", async () => {
    const { token, sessionId } = await setup();
    await start(token);
    const s = await env.DB.prepare("SELECT proctoring_level, client_ip, client_user_agent FROM sessions WHERE id = ?").bind(sessionId).first();
    expect(s).toEqual({ proctoring_level: "browser", client_ip: "203.0.113.7", client_user_agent: CHROME });
  });

  it("takes a per-invitation override with a reason (e.g. an accommodation)", async () => {
    const { testId } = await setup({ test: { proctoring_level: "camera" } });
    const noReason = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "A", email: "acc1@example.com", proctoring_level: "off" } });
    expect(noReason.status).toBe(422);
    const inv = await call(`/api/admin/tests/${testId}/invitations`, {
      body: { name: "A", email: "acc2@example.com", proctoring_level: "browser", proctoring_override_reason: "No camera: accessibility accommodation" },
    });
    expect(inv.status).toBe(201);
    expect((await taker.get(inv.json.token)).status).toBe(200);
    const info = await req(P(inv.json.token));
    expect(info.json).toMatchObject({ level: "browser", consent: null, retention_days: 90 });
    const s = await env.DB.prepare("SELECT proctoring_level, proctoring_override_reason FROM sessions WHERE id = ?").bind(inv.json.session_id).first();
    expect(s).toEqual({ proctoring_level: "browser", proctoring_override_reason: "No camera: accessibility accommodation" });
  });
});

describe("consent", () => {
  it("needs the person's agreement on Browser and Camera tests", async () => {
    const { token, sessionId } = await setup();
    expect((await req(P(token, "/consent"), { body: { agreed: false } })).status).toBe(422);
    const ok = await req(P(token, "/consent"), { body: { agreed: true } });
    expect(ok.status).toBe(200);
    expect(ok.json.consent).toMatchObject({ level: "browser", agreed: true, camera: "not_needed", face_checks_off: false });
    expect((await events(sessionId)).map((e) => e.type)).toEqual(["consent"]);
  });

  it("records a refused camera neutrally and lets the test continue; face checks can be turned off", async () => {
    const { token, sessionId } = await setup({ test: { proctoring_level: "camera" } });
    const r = await req(P(token, "/consent"), { body: { agreed: true, camera: "refused", camera_error: "denied", face_checks_off: true } });
    expect(r.json.consent).toMatchObject({ camera: "refused", camera_error: "denied", face_checks_off: true });
    const types = (await events(sessionId)).map((e) => [e.type, e.severity]);
    expect(types).toEqual([["consent", "info"], ["camera_unavailable", "info"], ["face_checks_off", "info"]]);
    await start(token);
    expect((await taker.get(token, "/current")).json.item).not.toBeNull();
  });

  it("is a no-op notice on Off tests", async () => {
    const { token, sessionId } = await setup({ test: { proctoring_level: "off" } });
    expect((await req(P(token, "/consent"), { body: { agreed: false } })).status).toBe(200);
    expect(await events(sessionId)).toEqual([]);
  });
});

describe("event ingest", () => {
  it("stores valid events with server-set severities and builds a summary", async () => {
    const { token, sessionId } = await live("browser");
    const r = await req(P(token, "/events"), {
      body: { events: [{ type: "tab_hidden", duration_ms: 90_000 }, { type: "paste", detail: { chars: 120 } }, { type: "copy" }] },
    });
    expect(r.json).toEqual({ recorded: 3 });
    const rows = (await events(sessionId)).filter((e) => e.type !== "consent");
    expect(rows.map((e) => [e.type, e.severity])).toEqual([["tab_hidden", "medium"], ["paste", "low"], ["copy", "info"]]);
    const review = await env.DB.prepare("SELECT level, status FROM integrity_reviews WHERE session_id = ?").bind(sessionId).first();
    expect(review).toEqual({ level: "low", status: "open" }); // 90 s away is one point; medium needs two
  });

  it("rejects unknown types, client severities and oversized batches", async () => {
    const { token } = await live("browser");
    expect((await req(P(token, "/events"), { body: { events: [{ type: "cheating" }] } })).status).toBe(422);
    expect((await req(P(token, "/events"), { body: { events: [] } })).status).toBe(422);
    expect((await req(P(token, "/events"), { body: { events: Array.from({ length: 51 }, () => ({ type: "copy" })) } })).status).toBe(422);
    const sev = await req(P(token, "/events"), { body: { events: [{ type: "copy", severity: "high" }] } });
    expect(sev.status).toBe(200); // extra keys are ignored; the server decides the severity
  });

  it("rate limits per minute", async () => {
    const { token, sessionId } = await live("browser");
    let recorded = 0;
    for (let i = 0; i < 4; i++) recorded += (await req(P(token, "/events"), { body: { events: Array.from({ length: 50 }, () => ({ type: "copy" })) } })).json.recorded;
    expect(recorded).toBe(MAX_EVENTS_PER_MINUTE - 1); // the consent event counts too
    expect((await events(sessionId)).length).toBe(MAX_EVENTS_PER_MINUTE);
  });

  it("records nothing on Off tests, camera events only on Camera tests, and nothing after the test", async () => {
    const off = await live("off");
    expect((await req(P(off.token, "/events"), { body: { events: [{ type: "paste" }] } })).json).toEqual({ recorded: 0 });
    const browser = await live("browser");
    expect((await req(P(browser.token, "/events"), { body: { events: [{ type: "no_face", duration_ms: 20_000 }, { type: "paste" }] } })).json).toEqual({ recorded: 1 });
    await taker.post(browser.token, "/finish");
    expect((await req(P(browser.token, "/events"), { body: { events: [{ type: "paste" }] } })).status).toBe(409);
    const invited = await setup();
    expect((await req(P(invited.token, "/events"), { body: { events: [{ type: "paste" }] } })).status).toBe(409);
    expect((await req(P("x".repeat(30), "/events"), { body: { events: [{ type: "paste" }] } })).status).toBe(404);
  });

  it("keeps signals the page sends just after the end, if they happened before it", async () => {
    const ids = await live("browser");
    const before = new Date(Date.now() - 5_000).toISOString();
    await taker.post(ids.token, "/finish");
    const later = new Date(Date.now() + 5_000).toISOString();
    // The page flushes its queue as it closes: the tab switch from before the end is kept, the later one is not.
    const r = await req(P(ids.token, "/events"), { body: { events: [{ type: "tab_hidden", at: before, duration_ms: 3_000 }, { type: "paste", at: later }] } });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ recorded: 1 });
    expect((await events(ids.sessionId)).map((e) => e.type)).toContain("tab_hidden");
    expect((await events(ids.sessionId)).map((e) => e.type)).not.toContain("paste");
    // Only signals from after the end: refused.
    expect((await req(P(ids.token, "/events"), { body: { events: [{ type: "copy", at: later }] } })).status).toBe(409);
    // After the grace period nothing more is taken.
    await env.DB.prepare("UPDATE sessions SET ended_at = ? WHERE id = ?").bind(new Date(Date.now() - 60_000).toISOString(), ids.sessionId).run();
    expect((await req(P(ids.token, "/events"), { body: { events: [{ type: "copy", at: new Date(Date.now() - 90_000).toISOString() }] } })).status).toBe(409);
  });

  it("never ends the test or changes its state", async () => {
    const { token, sessionId } = await live("camera");
    await req(P(token, "/events"), { body: { events: Array.from({ length: 20 }, () => ({ type: "multiple_faces" })) } });
    const s = await env.DB.prepare("SELECT status, overall_score FROM sessions WHERE id = ?").bind(sessionId).first();
    expect(s).toEqual({ status: "in_progress", overall_score: null });
    expect((await taker.get(token, "/current")).json.item).not.toBeNull();
  });
});

describe("client lease and client changes", () => {
  it("flags a second live browser or device once per lease, without blocking either", async () => {
    const { token, sessionId } = await live("browser");
    expect((await req(P(token, "/lease"), { body: { lease_id: "lease-aaaaaaaa" } })).json.conflict).toBe(false);
    expect((await req(P(token, "/lease"), { body: { lease_id: "lease-aaaaaaaa" } })).json.conflict).toBe(false);
    expect((await req(P(token, "/lease"), { body: { lease_id: "lease-bbbbbbbb" } })).json.conflict).toBe(true);
    expect((await req(P(token, "/lease"), { body: { lease_id: "lease-bbbbbbbb" } })).json.conflict).toBe(true);
    const second = (await events(sessionId)).filter((e) => e.type === "second_device");
    expect(second).toHaveLength(1);
    expect(second[0]!.severity).toBe("high");
    // The first browser's lease lapses (closed): the other one takes over quietly.
    await env.DB.prepare("UPDATE sessions SET client_lease_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").bind(sessionId).run();
    expect((await req(P(token, "/lease"), { body: { lease_id: "lease-bbbbbbbb" } })).json.conflict).toBe(false);
    expect((await req(P(token, "/lease"), { body: { lease_id: "bad id!" } })).status).toBe(422);
  });

  it("records an IP change as a neutral fact and a browser change once; a version update is not a change", async () => {
    const { token, sessionId } = await live("browser");
    await req(P(token, "/lease"), { body: { lease_id: "lease-cccccccc" }, headers: client("203.0.113.7", CHROME_NEWER) });
    expect((await events(sessionId)).map((e) => e.type)).toEqual(["consent"]);
    await req(P(token, "/lease"), { body: { lease_id: "lease-cccccccc" }, headers: client("198.51.100.9", CHROME) });
    await req(P(token, "/lease"), { body: { lease_id: "lease-cccccccc" }, headers: client("198.51.100.9", FIREFOX) });
    await req(P(token, "/lease"), { body: { lease_id: "lease-cccccccc" }, headers: client("198.51.100.9", FIREFOX) });
    const rows = (await events(sessionId)).filter((e) => e.type !== "consent");
    expect(rows.map((e) => [e.type, e.severity])).toEqual([["ip_change", "info"], ["ua_change", "low"]]);
    expect(JSON.parse(rows[1]!.detail_json)).toMatchObject({ from: "Chrome 120 on macOS", to: "Firefox 121 on Windows" });
  });

  it("compares browsers by name and operating system", () => {
    expect(uaChanged(CHROME, CHROME_NEWER)).toBe(false);
    expect(uaChanged(CHROME, FIREFOX)).toBe(true);
    expect(uaChanged(null, FIREFOX)).toBe(false);
  });
});

describe("integrity summary thresholds", () => {
  const ctx = { level: "browser" as const, consent: null, snapshots: 0 };

  it("never raises concern from a single event", () => {
    for (const type of ["second_device", "multiple_faces", "tab_hidden", "ua_change"]) {
      expect(summarize([ev(type, severityOf(type, 600_000), 600_000)], ctx).concern, type).toBe("low");
    }
  });

  it("uses counts and durations", () => {
    const away = (n: number, ms = 2_000) => Array.from({ length: n }, () => ev("tab_hidden", "low", ms));
    expect(summarize(away(2), ctx).concern).toBe("low");
    expect(summarize(away(3), ctx)).toMatchObject({ concern: "low", points: 1 });
    expect(summarize(away(8), ctx)).toMatchObject({ concern: "medium", points: 2 });
    expect(summarize([...away(8), ev("second_device"), ev("second_device")], ctx)).toMatchObject({ concern: "high", points: 4 });
    expect(summarize([...away(3), ...Array.from({ length: 5 }, () => ev("paste"))], ctx).concern).toBe("medium");
    expect(summarize(away(2, 200_000), ctx)).toMatchObject({ concern: "medium", away_ms: 400_000 });
  });

  it("uses neutral wording and never weighs camera refusal, idle time or network changes", () => {
    const consent: Consent = { at: "", level: "camera", agreed: true, camera: "refused", face_checks_off: true };
    const s = summarize([ev("ip_change"), ev("idle", "info", 300_000), ev("ip_change"), ev("tab_hidden", "low", 5_000)], { level: "camera", consent, snapshots: 0 });
    expect(s.concern).toBe("low");
    expect(s.points).toBe(0);
    const text = s.lines.map((l) => l.text).join(" ");
    expect(text).toContain("The network address changed 2 times. This is often normal");
    expect(text).toContain("The camera was not used for this test. The test continued without it.");
    expect(text).toContain("Face checks were turned off at the person's request");
    expect(text).not.toMatch(/cheat|suspicious|violation/i);
  });
});

describe("snapshots", () => {
  const upload = (token: string, body: BodyInit, type = "image/jpeg", q = "reason=random&faces=1&w=320&h=240") =>
    exports.default.fetch(`${ORIGIN}${P(token, `/snapshots?${q}`)}`, { method: "POST", headers: { "Content-Type": type }, body });

  it("stores consented Camera snapshots in R2 and serves them to staff through short-lived signed links", async () => {
    const { token, sessionId } = await live("camera");
    const up = await upload(token, JPEG);
    expect(up.status).toBe(201);
    const { id } = (await up.json()) as { id: string };
    expect((await upload(token, JPEG)).status).toBe(429); // too soon after the last one

    const staff = await call(`/api/proctoring/sessions/${sessionId}`);
    expect(staff.status).toBe(200);
    const snap = staff.json.snapshots.find((x: any) => x.id === id);
    expect(snap).toMatchObject({ reason: "random", face_count: 1, width: 320, height: 240, deleted_at: null });
    const img = await call(snap.url);
    expect(img.status).toBe(200);
    const raw = await exports.default.fetch(`${ORIGIN}${snap.url}`, { headers: { Authorization: "Bearer test-admin-key" } });
    expect(raw.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await raw.arrayBuffer())).toEqual(JPEG);

    expect((await call(`/api/proctoring/snapshots/${id}?exp=${Date.now() + 60_000}&sig=forged`)).status).toBe(403);
    expect((await call(`/api/proctoring/snapshots/${id}?exp=${Date.now() - 1}&sig=${new URL(snap.url, ORIGIN).searchParams.get("sig")}`)).status).toBe(403);
    expect((await req(snap.url)).status).toBe(401);
  });

  it("refuses non-JPEG, oversized and unconsented snapshots", async () => {
    const cam = await live("camera");
    expect((await upload(cam.token, new Uint8Array([1, 2, 3, 4]))).status).toBe(415);
    expect((await upload(cam.token, JPEG, "image/png")).status).toBe(415);
    const big = new Uint8Array(150_000);
    big.set([0xff, 0xd8, 0xff]);
    expect((await upload(cam.token, big)).status).toBe(413);
    const refused = await live("camera", { camera: "refused" });
    expect((await upload(refused.token, JPEG)).status).toBe(409);
    const browser = await live("browser");
    expect((await upload(browser.token, JPEG)).status).toBe(409);
  });
});

describe("staff integrity view", () => {
  it("is gated by proctoring.view", async () => {
    const { sessionId } = await live("browser");
    const path = `/api/proctoring/sessions/${sessionId}`;
    expect((await req(path)).status).toBe(401);
    const viewer = await makeUser({ permissions: ["sessions.view"] });
    expect((await req(path, { cookie: viewer.cookie })).status).toBe(403);
    const proctor = await makeUser({ permissions: ["proctoring.view"] });
    expect((await req(path, { cookie: proctor.cookie })).status).toBe(200);
    expect((await req(`${path}/review`, { cookie: viewer.cookie, body: { note: "x" }, headers: { Origin: ORIGIN } })).status).toBe(403);
  });

  it("shows the summary and timeline, and can be marked reviewed with a note", async () => {
    const { token, sessionId } = await live("browser");
    await req(P(token, "/events"), { body: { events: Array.from({ length: 8 }, () => ({ type: "window_blur", duration_ms: 3_000 })) } });
    const view = await call(`/api/proctoring/sessions/${sessionId}`);
    expect(view.json).toMatchObject({ level: "browser", concern: "medium", review: { status: "open", note: "" } });
    expect(view.json.events.map((e: any) => e.type)).toContain("window_blur");
    expect(view.json.summary.lines[0].text).toBe("Left the test tab or window 8 times, 24 s in total.");

    const dash = await call("/api/admin/dashboard");
    expect(dash.json.flags.some((f: any) => f.session_id === sessionId && f.kind === "integrity")).toBe(true);

    const reviewed = await call(`/api/proctoring/sessions/${sessionId}/review`, { body: { note: "Talked to the candidate: their dog." } });
    expect(reviewed.json.review).toMatchObject({ status: "reviewed", note: "Talked to the candidate: their dog.", reviewed_by: "api-key" });
    // New events refresh the level but keep the review.
    await req(P(token, "/events"), { body: { events: [{ type: "paste" }] } });
    expect((await call(`/api/proctoring/sessions/${sessionId}`)).json.review.status).toBe("reviewed");
    const after = await call("/api/admin/dashboard");
    expect(after.json.flags.some((f: any) => f.session_id === sessionId)).toBe(false);
  });
});

describe("the taker's own summary", () => {
  it("is shown after the test when the report is visible to them, without a concern level", async () => {
    const { token } = await live("browser");
    await req(P(token, "/events"), { body: { events: [{ type: "tab_hidden", duration_ms: 4_000 }] } });
    expect((await req(P(token, "/summary"))).status).toBe(409);
    await taker.post(token, "/finish");
    const r = await req(P(token, "/summary"));
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ level: "browser", lines: ["Left the test tab or window once, 4 s in total."], snapshots: 0 });
  });

  it("is shown to the signed-in person under My tests, and to nobody else", async () => {
    const { token, sessionId } = await live("browser");
    await taker.post(token, "/finish");
    const owner = await makeUser({ kind: "participant" });
    const other = await makeUser({ kind: "participant" });
    await env.DB.prepare("UPDATE sessions SET person_id = (SELECT id FROM people WHERE user_id = ?) WHERE id = ?").bind(owner.id, sessionId).run();
    const path = `/api/proctoring/me/sessions/${sessionId}/summary`;
    expect((await req(path)).status).toBe(401);
    expect((await req(path, { cookie: other.cookie })).status).toBe(404);
    const mine = await req(path, { cookie: owner.cookie });
    expect(mine.status).toBe(200);
    expect(mine.json).toEqual({ level: "browser", lines: [], snapshots: 0 });
  });

  it("is not shown when the evaluation team shares results", async () => {
    const { token } = await live("browser", { test: { report_visibility: "evaluator" } });
    await taker.post(token, "/finish");
    expect((await req(P(token, "/summary"))).status).toBe(403);
  });
});

describe("retention purge", () => {
  it("deletes snapshots and raw events older than 90 days, keeping the summary", async () => {
    const { token, sessionId } = await live("camera");
    await req(P(token, "/events"), { body: { events: [{ type: "paste" }, { type: "paste" }] } });
    const old = new Date(Date.now() - 91 * 86_400_000).toISOString();
    const key = `sessions/${sessionId}/old.jpg`;
    await env.SNAPSHOTS.put(key, JPEG);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO proctor_snapshots (id, session_id, r2_key, reason, taken_at, created_at) VALUES (?, ?, ?, 'random', ?, ?)")
        .bind(`old-${sessionId}`, sessionId, key, old, old),
      env.DB.prepare("UPDATE proctor_events SET occurred_at = ? WHERE session_id = ? AND type = 'paste'").bind(old, sessionId),
    ]);
    const r = await purgeProctoringData(env);
    expect(r.snapshots).toBeGreaterThanOrEqual(1);
    expect(r.events).toBeGreaterThanOrEqual(2);
    expect(await env.SNAPSHOTS.get(key)).toBeNull();
    const row = await env.DB.prepare("SELECT deleted_at FROM proctor_snapshots WHERE id = ?").bind(`old-${sessionId}`).first<{ deleted_at: string | null }>();
    expect(row?.deleted_at).not.toBeNull();
    expect((await events(sessionId)).map((e) => e.type)).toEqual(["consent"]);
    const review = await env.DB.prepare("SELECT summary_json FROM integrity_reviews WHERE session_id = ?").bind(sessionId).first<{ summary_json: string }>();
    expect(JSON.parse(review!.summary_json).counts.paste).toBe(2);
    const view = await call(`/api/proctoring/sessions/${sessionId}`);
    expect(view.json.snapshots.find((x: any) => x.id === `old-${sessionId}`)).toMatchObject({ url: null });
  });
});
