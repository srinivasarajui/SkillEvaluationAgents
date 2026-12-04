import { env } from "cloudflare:workers";
import { getAgentByName } from "agents";
import { describe, expect, it } from "vitest";
import { STAFF_AGENT_PLACEHOLDER } from "../src/agents/staff/agent";
import { ALL_PERMISSIONS, PERMISSION_CATALOG } from "../src/auth/permissions";
import { call, makeUser, ORIGIN, req, uniq } from "./helpers";

/** Foundation for the feature wave: migration 0003, new permissions, bindings and route mounts. */

const columns = async (table: string) =>
  (await env.DB.prepare(`SELECT name FROM pragma_table_info('${table}')`).all<{ name: string }>()).results.map((r) => r.name);

async function seedSession() {
  const topicId = crypto.randomUUID();
  const testId = crypto.randomUUID();
  const personId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const questionId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO topics (id, name) VALUES (?, ?)").bind(topicId, uniq("Topic")),
    env.DB.prepare("INSERT INTO questions (id, topic_id, type, difficulty, prompt) VALUES (?, ?, 'text', 3, 'Explain.')").bind(questionId, topicId),
    env.DB.prepare("INSERT INTO tests (id, title, duration_minutes, question_types_json) VALUES (?, 'T', 30, '[\"text\"]')").bind(testId),
    env.DB.prepare("INSERT INTO people (id, name, email) VALUES (?, 'P', ?)").bind(personId, `${personId}@example.com`),
    env.DB.prepare("INSERT INTO sessions (id, test_id, person_id, token_hash, invite_expires_at) VALUES (?, ?, ?, ?, '2099-01-01')")
      .bind(sessionId, testId, personId, crypto.randomUUID()),
  ]);
  return { topicId, testId, personId, sessionId, questionId };
}

describe("migration 0003", () => {
  it("creates every table the work packages use", async () => {
    const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>();
    const names = new Set(results.map((r) => r.name));
    for (const t of [
      "cohorts", "teams", "team_members", "exposures", "calibration_decisions", "proctor_events", "proctor_snapshots",
      "integrity_reviews", "scope_terms", "scope_items", "question_terms", "bank_builds", "bank_build_items", "question_stats",
      "steward_proposals", "question_relabels", "agent_runs", "agent_threads",
    ]) expect(names, t).toContain(t);
  });

  it("adds the new session, test and question columns", async () => {
    expect(await columns("sessions")).toEqual(expect.arrayContaining([
      "end_kind", "score_visibility", "seed", "scoring_version", "last_activity_at", "ended_item_id", "cohort_id", "team_id",
      "proctoring_level", "proctoring_override_reason", "proctoring_consent_json", "client_lease_id", "client_lease_expires_at",
      "client_ip", "client_user_agent",
    ]));
    expect(await columns("tests")).toEqual(expect.arrayContaining([
      "proctoring_level", "surprise_rate", "agent_runtime", "scope_snapshot_json", "scope_version", "default_cohort_id",
      "exposure_window_days", "exposure_soft_cap", "expected_sessions_90d",
    ]));
    expect(await columns("questions")).toEqual(expect.arrayContaining([
      "build_id", "scope_check", "scope_checked_version", "blind_solve", "est_difficulty", "difficulty_version", "rest_until",
      "minhash", "replaces_id", "retired_reason", "flags_json", "reviewed_by", "reviewed_at",
    ]));
    expect(await columns("session_items")).toContain("scoring_weight");
    expect(await columns("topics")).toContain("scope_version");
  });

  it("keeps defaults that leave existing behaviour unchanged", async () => {
    const { sessionId, testId } = await seedSession();
    const s = await env.DB.prepare("SELECT end_kind, score_visibility, scoring_version, proctoring_level FROM sessions WHERE id = ?").bind(sessionId).first();
    expect(s).toEqual({ end_kind: null, score_visibility: "default", scoring_version: 1, proctoring_level: null });
    const t = await env.DB.prepare("SELECT proctoring_level, surprise_rate, agent_runtime, exposure_window_days, exposure_soft_cap FROM tests WHERE id = ?").bind(testId).first();
    expect(t).toEqual({ proctoring_level: "off", surprise_rate: 0.15, agent_runtime: null, exposure_window_days: 90, exposure_soft_cap: 3 });
  });

  it("enforces the new constraints", async () => {
    const { sessionId, testId } = await seedSession();
    await expect(env.DB.prepare("UPDATE tests SET surprise_rate = 0.25 WHERE id = ?").bind(testId).run()).rejects.toThrow(/CHECK/);
    await expect(env.DB.prepare("UPDATE tests SET proctoring_level = 'live' WHERE id = ?").bind(testId).run()).rejects.toThrow(/CHECK/);
    await expect(env.DB.prepare("UPDATE sessions SET end_kind = 'abandoned' WHERE id = ?").bind(sessionId).run()).rejects.toThrow(/CHECK/);
    await expect(env.DB.prepare("UPDATE sessions SET score_visibility = 'public' WHERE id = ?").bind(sessionId).run()).rejects.toThrow(/CHECK/);
    for (const kind of ["completed", "ended_early", "time_up", "left_without_finishing"]) {
      await env.DB.prepare("UPDATE sessions SET end_kind = ? WHERE id = ?").bind(kind, sessionId).run();
    }
  });

  it("allows a question only once per person (exposures)", async () => {
    const { sessionId, personId, questionId, testId } = await seedSession();
    const insert = () =>
      env.DB.prepare("INSERT INTO exposures (question_id, person_id, session_id, test_id) VALUES (?, ?, ?, ?)").bind(questionId, personId, sessionId, testId).run();
    await insert();
    await expect(insert()).rejects.toThrow(/UNIQUE/);
  });

  it("deletes a session's proctoring rows with the session", async () => {
    const { sessionId } = await seedSession();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO proctor_events (session_id, type, severity) VALUES (?, 'tab_hidden', 'low')").bind(sessionId),
      env.DB.prepare("INSERT INTO proctor_snapshots (id, session_id, r2_key, reason, taken_at) VALUES (?, ?, ?, 'random', '2026-12-04T00:00:00Z')")
        .bind(crypto.randomUUID(), sessionId, `snapshots/${sessionId}/1.jpg`),
      env.DB.prepare("INSERT INTO integrity_reviews (session_id, level) VALUES (?, 'low')").bind(sessionId),
    ]);
    await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sessionId).run();
    for (const t of ["proctor_events", "proctor_snapshots", "integrity_reviews"]) {
      expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE session_id = ?`).bind(sessionId).first("n"), t).toBe(0);
    }
  });
});

describe("new permissions", () => {
  it("are in the catalog with a label and description, and the Admin role gets them", async () => {
    for (const id of ["proctoring.view", "questions.review", "cohorts.manage", "agents.use"]) {
      const p = PERMISSION_CATALOG.find((x) => x.id === id);
      expect(p, id).toBeDefined();
      expect(p!.label.length).toBeGreaterThan(0);
      expect(p!.description.length).toBeGreaterThan(0);
      expect(ALL_PERMISSIONS).toContain(id);
    }
  });
});

describe("feature route mounts", () => {
  const ROUTES: [path: string, permission: string, feature: string][] = [
    ["/api/proctoring/status", "proctoring.view", "proctoring"],
    ["/api/admin/scope/status", "topics.manage", "scope"],
    ["/api/admin/bank/status", "questions.review", "bank"],
    ["/api/agents/status", "agents.use", "agents"],
  ];

  it("answer the API key", async () => {
    for (const [path, , feature] of ROUTES) {
      const r = await call(path);
      expect(r.status, path).toBe(200);
      expect(r.json).toEqual({ feature, ready: false });
    }
  });

  it("are gated by sign-in and permission", async () => {
    const none = await makeUser({ permissions: [] });
    for (const [path, perm] of ROUTES) {
      expect((await req(path, { headers: { Origin: ORIGIN } })).status, `${path} anonymous`).toBe(401);
      expect((await req(path, { cookie: none.cookie, headers: { Origin: ORIGIN } })).status, `${path} no permission`).toBe(403);
      const ok = await makeUser({ permissions: [perm] });
      expect((await req(path, { cookie: ok.cookie, headers: { Origin: ORIGIN } })).status, `${path} with ${perm}`).toBe(200);
    }
  });

  it("leave the existing admin API in place", async () => {
    expect((await call("/api/admin/topics")).status).toBe(200);
    expect((await call("/api/admin/bank/nope")).status).toBe(404);
  });
});

describe("bindings", () => {
  it("AGENT_RUNTIME defaults to off", () => {
    expect(env.AGENT_RUNTIME).toBe("off");
  });

  it("SNAPSHOTS is an R2 bucket", async () => {
    const key = `test/${crypto.randomUUID()}.jpg`;
    await env.SNAPSHOTS.put(key, new Uint8Array([0xff, 0xd8, 0xff]), { httpMetadata: { contentType: "image/jpeg" } });
    const obj = await env.SNAPSHOTS.get(key);
    expect(obj?.httpMetadata?.contentType).toBe("image/jpeg");
    expect(new Uint8Array(await obj!.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
    await env.SNAPSHOTS.delete(key);
  });

  it("STAFF_AGENT is an Agents SDK chat agent addressed by name", async () => {
    const agent = await getAgentByName(env.STAFF_AGENT, "user-1:thread-1");
    expect(await agent.info()).toEqual({ name: "user-1:thread-1", messages: 0 });
  });

  it("STAFF_AGENT answers a chat turn with the placeholder (no model call)", async () => {
    const agent = await getAgentByName(env.STAFF_AGENT, `user-1:${crypto.randomUUID()}`);
    await agent.saveMessages([{ id: "m1", role: "user", parts: [{ type: "text", text: "Hello" }] }]);
    const messages = await agent.listMessages();
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(messages[1]!.text).toBe(STAFF_AGENT_PLACEHOLDER);
  });

  it("BANK_BUILD_WORKFLOW runs the stub and marks the build failed", async () => {
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO bank_builds (id, requested_by, status) VALUES (?, 'test', 'running')").bind(id).run();
    await env.BANK_BUILD_WORKFLOW.create({ id, params: { buildId: id } });
    const until = Date.now() + 10_000;
    let row: { status: string; error: string | null } | null = null;
    while (Date.now() < until) {
      row = await env.DB.prepare("SELECT status, error FROM bank_builds WHERE id = ?").bind(id).first();
      if (row?.status !== "running") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(row).toEqual({ status: "failed", error: "Question bank builds are not available yet." });
  });
});
