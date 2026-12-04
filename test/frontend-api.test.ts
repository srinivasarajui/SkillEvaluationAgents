import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { answerFor, call, makeUser, req, setup, taker, uniq, waitForStatus } from "./helpers";

/** API additions the React app relies on. */
describe("sign-in options", () => {
  it("is public and reports which SSO providers are configured (none in tests)", async () => {
    const r = await req("/api/sign-in-options");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ password: true, sso: { google: false, microsoft: false }, configured: true, login_video: null, login_video_caption: null });
  });
});

describe("test-taker intro", () => {
  it("says whether the invited person already has an account", async () => {
    const { token } = await setup();
    expect((await taker.get(token)).json.has_account).toBe(false);

    const email = `${uniq("acct").replace(/\s/g, "")}@example.com`;
    await makeUser({ kind: "participant", email });
    const { testId } = await setup({ publish: true });
    const inv = await call(`/api/admin/tests/${testId}/invitations`, { body: { name: "Has Account", email, delivery: "link", notify: false } });
    expect(inv.status).toBe(201);
    expect((await taker.get(inv.json.token)).json.has_account).toBe(true);
  });
});

describe("dashboard", () => {
  it("reports this week's activity, sessions in progress, recent activity and review flags", async () => {
    const before = (await call("/api/admin/dashboard")).json;
    expect(before).toMatchObject({ this_week: expect.any(Object), in_progress: expect.any(Number), activity: expect.any(Array), flags: expect.any(Array) });

    // One finished session with integrity signals and a low-confidence AI grade.
    const { token, sessionId } = await setup({ test: { followups_enabled: false } });
    let res = await taker.post(token, "/start");
    await taker.post(token, "/events", { events: [{ type: "paste" }, { type: "blur" }, { type: "visibility_hidden" }] });
    while (res.json.item) res = await taker.post(token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, true) });
    await waitForStatus(sessionId, "evaluated");
    const ai = await env.DB.prepare("SELECT id FROM session_items WHERE session_id = ? LIMIT 1").bind(sessionId).first<{ id: string }>();
    await env.DB.prepare("UPDATE session_items SET graded_by = 'ai', confidence = 0.3 WHERE id = ?").bind(ai!.id).run();

    // And one in progress.
    const second = await setup();
    await taker.post(second.token, "/start");

    const d = (await call("/api/admin/dashboard")).json;
    expect(d.this_week.started).toBeGreaterThanOrEqual(before.this_week.started + 2);
    expect(d.this_week.evaluated).toBeGreaterThanOrEqual(before.this_week.evaluated + 1);
    expect(d.in_progress).toBeGreaterThanOrEqual(1);
    expect(d.activity.length).toBeGreaterThan(0);
    expect(d.activity[0]).toMatchObject({ id: expect.any(String), status: expect.any(String), test_title: expect.any(String), at: expect.any(String) });
    const mine = d.flags.filter((f: any) => f.session_id === sessionId);
    expect(mine.map((f: any) => f.kind).sort()).toEqual(["integrity", "low_confidence"]);
    expect(mine.find((f: any) => f.kind === "integrity").count).toBe(3);
    expect(mine.find((f: any) => f.kind === "low_confidence").detail).toMatch(/lowest 30%/);
  });

  it("is refused without dashboard.view", async () => {
    const u = await makeUser({ permissions: ["topics.manage"] });
    expect((await req("/api/admin/dashboard", { cookie: u.cookie })).status).toBe(403);
  });
});

describe("muggu data", () => {
  it("gives the take page a progress trail with no topics or scores", async () => {
    const { token } = await setup({ test: { followups_enabled: false } });
    let res = await taker.post(token, "/start");
    expect(res.json.progress).toEqual({ planned: expect.any(Number), trail: [{ followup: false, state: "current" }] });
    res = await taker.post(token, "/answer", { item_id: res.json.item.id, ...answerFor(res.json.item, true) });
    if (res.json.item) {
      expect(res.json.progress.trail.map((t: any) => t.state)).toEqual(["answered", "current"]);
      expect(Object.keys(res.json.progress.trail[0]).sort()).toEqual(["followup", "state"]);
    }
    const current = await taker.get(token, "/current");
    expect(current.json.progress === null || Array.isArray(current.json.progress.trail)).toBe(true);
  });

  it("gives the dashboard live sessions, an 8-week series and a trail per listed session", async () => {
    const { token, sessionId } = await setup();
    await taker.post(token, "/start");
    const d = (await call("/api/admin/dashboard")).json;
    expect(d.weekly).toHaveLength(8);
    const row = d.live.find((l: any) => l.id === sessionId);
    expect(row).toMatchObject({ test_title: expect.any(String), person_name: expect.any(String), max_questions: expect.any(Number) });
    expect(d.trails[sessionId]).toEqual([
      { topic_id: expect.any(String), topic: expect.any(String), difficulty: expect.any(Number), score: null, followup: false, state: "current" },
    ]);
  });
});
