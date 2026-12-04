import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ALL_PERMISSIONS } from "../src/auth/permissions";
import { call, makeRole, makeUser, ORIGIN, req, setup, uniq } from "./helpers";

/** Every staff route and one permission that grants it. */
const ROUTES: [method: string, path: string, permission: string][] = [
  ["GET", "/api/admin/config/llm", "dashboard.view"],
  ["GET", "/api/admin/dashboard", "dashboard.view"],
  ["GET", "/api/admin/topics", "topics.manage"],
  ["POST", "/api/admin/topics", "topics.manage"],
  ["PATCH", "/api/admin/topics/x", "topics.manage"],
  ["DELETE", "/api/admin/topics/x", "topics.manage"],
  ["GET", "/api/admin/questions", "questions.manage"],
  ["POST", "/api/admin/questions", "questions.manage"],
  ["GET", "/api/admin/questions/x", "questions.manage"],
  ["PATCH", "/api/admin/questions/x", "questions.manage"],
  ["DELETE", "/api/admin/questions/x", "questions.manage"],
  ["POST", "/api/admin/questions/generate", "questions.manage"],
  ["GET", "/api/admin/tests", "tests.manage"],
  ["POST", "/api/admin/tests", "tests.manage"],
  ["GET", "/api/admin/tests/x", "tests.manage"],
  ["PATCH", "/api/admin/tests/x", "tests.manage"],
  ["DELETE", "/api/admin/tests/x", "tests.manage"],
  ["POST", "/api/admin/tests/x/publish", "tests.publish"],
  ["POST", "/api/admin/tests/x/archive", "tests.publish"],
  ["POST", "/api/admin/tests/x/invitations", "invitations.manage"],
  ["GET", "/api/admin/tests/x/sessions", "sessions.view"],
  ["GET", "/api/admin/sessions/x", "sessions.view"],
  ["POST", "/api/admin/sessions/x/revoke", "invitations.manage"],
  ["POST", "/api/admin/sessions/x/reevaluate", "sessions.review"],
  ["GET", "/api/admin/sessions/x/workflow", "sessions.view"],
  ["PATCH", "/api/admin/items/x", "sessions.review"],
  ["GET", "/api/admin/permissions", "roles.manage"],
  ["GET", "/api/admin/roles", "roles.manage"],
  ["POST", "/api/admin/roles", "roles.manage"],
  ["GET", "/api/admin/roles/x", "roles.manage"],
  ["PATCH", "/api/admin/roles/x", "roles.manage"],
  ["DELETE", "/api/admin/roles/x", "roles.manage"],
  ["GET", "/api/admin/users", "users.manage"],
  ["GET", "/api/admin/users/x", "users.manage"],
  ["PUT", "/api/admin/users/x/roles", "users.manage"],
  ["POST", "/api/admin/users/x/ban", "users.manage"],
  ["POST", "/api/admin/users/x/unban", "users.manage"],
  ["DELETE", "/api/admin/users/x", "users.manage"],
  ["GET", "/api/admin/invitations", "invitations.manage"],
  ["POST", "/api/admin/invitations", "invitations.manage"],
  ["POST", "/api/admin/invitations/x/revoke", "invitations.manage"],
  ["POST", "/api/admin/invitations/x/renew", "invitations.manage"],
  ["GET", "/api/admin/people", "invitations.manage"],
  ["POST", "/api/admin/people/x/account", "invitations.manage"],
];

const send = (method: string, path: string, cookie?: string) =>
  req(path, { method, cookie, headers: { Origin: ORIGIN }, ...(method === "GET" || method === "DELETE" ? {} : { body: {} }) });

describe("permissions per route", () => {
  it("anonymous callers get 401 on every staff route", async () => {
    for (const [method, path] of ROUTES) expect((await send(method, path)).status, `${method} ${path}`).toBe(401);
  });

  it("participants get 403 on every staff route", async () => {
    const p = await makeUser({ kind: "participant" });
    for (const [method, path] of ROUTES) expect((await send(method, path, p.cookie)).status, `${method} ${path}`).toBe(403);
  });

  it("staff without the permission get 403; with it they get past the check", async () => {
    const none = await makeUser({ permissions: [] });
    const users = new Map<string, string>();
    for (const perm of new Set(ROUTES.map((r) => r[2]))) users.set(perm, (await makeUser({ permissions: [perm] })).cookie);
    for (const [method, path, perm] of ROUTES) {
      expect((await send(method, path, none.cookie)).status, `${method} ${path} without permissions`).toBe(403);
      const allowed = await send(method, path, users.get(perm));
      expect([401, 403], `${method} ${path} with ${perm}: ${JSON.stringify(allowed.json)}`).not.toContain(allowed.status);
    }
  });

  it("a permission for one area does not open another", async () => {
    const topics = await makeUser({ permissions: ["topics.manage"] });
    expect((await send("GET", "/api/admin/users", topics.cookie)).status).toBe(403);
    expect((await send("POST", "/api/admin/tests", topics.cookie)).status).toBe(403);
    expect((await send("POST", "/api/admin/roles", topics.cookie)).status).toBe(403);
  });

  it("the Admin role has every permission", async () => {
    const a = await makeUser({ roleIds: ["role_admin"] });
    const me = await req("/api/me", { cookie: a.cookie });
    expect([...me.json.permissions].sort()).toEqual([...ALL_PERMISSIONS].sort());
  });

  it("a Reviewer (sessions.view + sessions.review + dashboard.view) can read and override results but not build tests", async () => {
    const { sessionId, testId } = await setup();
    const r = await makeUser({ permissions: ["sessions.view", "sessions.review", "dashboard.view"] });
    expect((await req(`/api/admin/sessions/${sessionId}`, { cookie: r.cookie })).status).toBe(200);
    expect((await req(`/api/admin/tests/${testId}/sessions`, { cookie: r.cookie })).status).toBe(200);
    expect((await req("/api/admin/dashboard", { cookie: r.cookie })).status).toBe(200);
    expect((await req("/api/admin/tests", { body: { title: "x", topics: [] }, cookie: r.cookie, headers: { Origin: ORIGIN } })).status).toBe(403);
  });

  it("users.manage alone can invite staff but not participants, and vice versa", async () => {
    const um = await makeUser({ permissions: ["users.manage"] });
    const im = await makeUser({ permissions: ["invitations.manage"] });
    const email = () => `${uniq("k").replace(/\s/g, "")}@example.com`;
    const inv = (cookie: string, kind: string) =>
      req("/api/admin/invitations", { body: { email: email(), kind, notify: false }, cookie, headers: { Origin: ORIGIN } });
    expect((await inv(um.cookie, "staff")).status).toBe(201);
    expect((await inv(um.cookie, "participant")).status).toBe(403);
    expect((await inv(im.cookie, "participant")).status).toBe(201);
    expect((await inv(im.cookie, "staff")).status).toBe(403);
  });
});

describe("roles", () => {
  it("lists the permission catalog with labels", async () => {
    const r = await call("/api/admin/permissions");
    expect(r.json.permissions.map((p: any) => p.id)).toEqual([...ALL_PERMISSIONS]);
    expect(r.json.permissions[0]).toMatchObject({ label: expect.any(String), description: expect.any(String) });
  });

  it("create, read, update and delete a role", async () => {
    const name = uniq("Reviewer");
    const created = await call("/api/admin/roles", { body: { name, description: "Reads results", permissions: ["sessions.view", "dashboard.view"] } });
    expect(created.status).toBe(201);
    const id = created.json.role.id;
    expect(created.json.role).toMatchObject({ name, is_system: false, permissions: ["dashboard.view", "sessions.view"], user_count: 0 });
    expect((await call("/api/admin/roles")).json.roles.some((r: any) => r.id === id)).toBe(true);
    const upd = await call(`/api/admin/roles/${id}`, { method: "PATCH", body: { permissions: ["sessions.view", "sessions.review"] } });
    expect(upd.status).toBe(200);
    expect(upd.json.role.permissions).toEqual(["sessions.review", "sessions.view"]);
    expect((await call(`/api/admin/roles/${id}`, { method: "DELETE" })).status).toBe(204);
    expect((await call(`/api/admin/roles/${id}`)).status).toBe(404);
  });

  it("editing a role changes what its holders can do immediately", async () => {
    const roleId = await makeRole(["topics.manage"]);
    const u = await makeUser({ roleIds: [roleId] });
    expect((await req("/api/admin/topics", { cookie: u.cookie })).status).toBe(200);
    await call(`/api/admin/roles/${roleId}`, { method: "PATCH", body: { permissions: ["dashboard.view"] } });
    expect((await req("/api/admin/questions", { cookie: u.cookie })).status).toBe(403);
    expect((await req("/api/admin/dashboard", { cookie: u.cookie })).status).toBe(200);
    await call(`/api/admin/roles/${roleId}`, { method: "DELETE" });
    expect((await req("/api/admin/dashboard", { cookie: u.cookie })).status).toBe(403);
  });

  it("rejects unknown permissions and duplicate names", async () => {
    expect((await call("/api/admin/roles", { body: { name: uniq("R"), permissions: ["everything.root"] } })).status).toBe(422);
    const name = uniq("Dup");
    await call("/api/admin/roles", { body: { name, permissions: [] } });
    expect((await call("/api/admin/roles", { body: { name: name.toUpperCase(), permissions: [] } })).status).toBe(409);
    expect((await call("/api/admin/roles", { body: { name: "admin", permissions: [] } })).status).toBe(409);
  });

  it("the Admin role can't be edited or deleted", async () => {
    expect((await call("/api/admin/roles/role_admin", { method: "PATCH", body: { name: "Root" } })).status).toBe(409);
    expect((await call("/api/admin/roles/role_admin", { method: "DELETE" })).status).toBe(409);
    const r = (await call("/api/admin/roles/role_admin")).json.role;
    expect(r).toMatchObject({ name: "Admin", is_system: true });
    expect(r.permissions).toHaveLength(ALL_PERMISSIONS.length);
  });

  it("no escalation: you can't create roles, or grant roles, with permissions you don't have", async () => {
    const rm = await makeUser({ permissions: ["roles.manage", "users.manage"] });
    const post = (path: string, body: unknown, method = "POST") => req(path, { method, body, cookie: rm.cookie, headers: { Origin: ORIGIN } });
    expect((await post("/api/admin/roles", { name: uniq("Esc"), permissions: ["topics.manage"] })).status).toBe(403);
    expect((await post("/api/admin/roles", { name: uniq("Ok"), permissions: ["users.manage"] })).status).toBe(201);
    const target = await makeUser({ permissions: [] });
    expect((await post(`/api/admin/users/${target.id}/roles`, { role_ids: ["role_admin"] }, "PUT")).status).toBe(403);
    expect((await post("/api/admin/invitations", { email: `${uniq("e").replace(/\s/g, "")}@example.com`, kind: "staff", role_ids: ["role_admin"], notify: false })).status).toBe(403);
  });
});

describe("users and the last Admin", () => {
  /** Make `keep` the only active Admin (other tests in this file create admins too). */
  async function onlyAdmin(keep: string) {
    await env.DB.prepare("DELETE FROM user_roles WHERE role_id = 'role_admin' AND user_id != ?").bind(keep).run();
  }

  it("lists users with their roles and sign-in methods", async () => {
    const u = await makeUser({ permissions: ["dashboard.view"] });
    const list = await call(`/api/admin/users?q=${encodeURIComponent(u.username)}`);
    expect(list.status).toBe(200);
    expect(list.json.users).toHaveLength(1);
    expect(list.json.users[0]).toMatchObject({ id: u.id, kind: "staff", banned: false, sign_in_methods: ["credential"] });
    expect(list.json.users[0].roles).toHaveLength(1);
    expect(JSON.stringify(list.json)).not.toMatch(/password|token/i);
  });

  it("changes a user's roles", async () => {
    const u = await makeUser({ permissions: [] });
    const roleId = await makeRole(["topics.manage"]);
    const r = await call(`/api/admin/users/${u.id}/roles`, { method: "PUT", body: { role_ids: [roleId] } });
    expect(r.status).toBe(200);
    expect(r.json.user.roles.map((x: any) => x.id)).toEqual([roleId]);
    expect((await req("/api/admin/topics", { cookie: u.cookie })).status).toBe(200);
    expect((await call(`/api/admin/users/${u.id}/roles`, { method: "PUT", body: { role_ids: ["role_missing"] } })).status).toBe(422);
  });

  it("never demotes, suspends or deletes the last active Admin", async () => {
    const a = await makeUser({ roleIds: ["role_admin"] });
    await onlyAdmin(a.id);
    expect((await call(`/api/admin/users/${a.id}/roles`, { method: "PUT", body: { role_ids: [] } })).status).toBe(409);
    expect((await call(`/api/admin/users/${a.id}/ban`, { body: {} })).status).toBe(409);
    expect((await call(`/api/admin/users/${a.id}`, { method: "DELETE" })).status).toBe(409);
    const still = await env.DB.prepare("SELECT banned FROM auth_user WHERE id = ?").bind(a.id).first<any>();
    expect(still.banned).toBe(0);
    expect(await env.DB.prepare("SELECT 1 FROM user_roles WHERE user_id = ? AND role_id = 'role_admin'").bind(a.id).first()).not.toBeNull();

    // With a second Admin, the first can be demoted.
    const b = await makeUser({ roleIds: ["role_admin"] });
    expect((await call(`/api/admin/users/${a.id}/roles`, { method: "PUT", body: { role_ids: [] } })).status).toBe(200);
    // Now b is the last Admin again.
    expect((await call(`/api/admin/users/${b.id}`, { method: "DELETE" })).status).toBe(409);
  });

  it("an Admin can't suspend or delete themselves", async () => {
    const a = await makeUser({ roleIds: ["role_admin"] });
    await makeUser({ roleIds: ["role_admin"] });
    const self = (path: string, method = "POST") => req(path, { method, cookie: a.cookie, headers: { Origin: ORIGIN }, ...(method === "POST" ? { body: {} } : {}) });
    expect((await self(`/api/admin/users/${a.id}/ban`)).status).toBe(409);
    expect((await self(`/api/admin/users/${a.id}`, "DELETE")).status).toBe(409);
  });

  it("a user manager without Admin can't touch an Admin", async () => {
    const admin = await makeUser({ roleIds: ["role_admin"] });
    const um = await makeUser({ permissions: ["users.manage"] });
    const r = await req(`/api/admin/users/${admin.id}/ban`, { body: {}, cookie: um.cookie, headers: { Origin: ORIGIN } });
    expect(r.status).toBe(403);
  });

  it("deleting a user removes their sessions, roles and sign-in", async () => {
    const u = await makeUser({ permissions: ["topics.manage"] });
    expect((await call(`/api/admin/users/${u.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await req("/api/me", { cookie: u.cookie })).status).toBe(401);
    expect(await env.DB.prepare("SELECT 1 FROM user_roles WHERE user_id = ?").bind(u.id).first()).toBeNull();
  });

  it("participants can't hold roles", async () => {
    const p = await makeUser({ kind: "participant" });
    expect((await call(`/api/admin/users/${p.id}/roles`, { method: "PUT", body: { role_ids: ["role_admin"] } })).status).toBe(409);
  });
});
