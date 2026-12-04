#!/usr/bin/env node
/**
 * Seed users (and, locally, sample content) into D1.
 *
 *   npm run db:seed:local    fixed local-dev users + a sample test, scope chips, a cohort and a team (credentials in docs/LOCAL_TESTING.md)
 *   npm run db:seed:remote   one Admin from SEED_ADMIN_* environment variables; no sample data
 *
 * Run the migrations first. The script is idempotent: existing users (same id, email or username) are
 * left alone, including their passwords. It writes a temporary .sql file and applies it with
 * `wrangler d1 execute`, so it works without the dev server running and without a Cloudflare login locally.
 *
 * Rows are written the way Better Auth's D1 adapter writes them: ISO-8601 dates, 0/1 booleans,
 * passwords hashed with Better Auth's own scrypt hash.
 *
 * Optional: SEED_D1_DATABASE (default skill-eval-db); SEED_PERSIST_TO (local only, same as wrangler --persist-to).
 */
import { hashPassword } from "better-auth/crypto";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DATABASE = process.env.SEED_D1_DATABASE || "skill-eval-db";
const mode = process.argv.includes("--remote") ? "remote" : process.argv.includes("--local") ? "local" : null;
if (!mode) {
  console.error("Usage: node scripts/seed.mjs --local | --remote");
  process.exit(2);
}

// ---- SQL helpers (values are validated first, then written as escaped SQL literals) ------------------
const lit = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const now = new Date().toISOString();
const USERNAME = /^[a-zA-Z0-9_.]{3,30}$/;
const EMAIL = /^[^\s@'"]+@[^\s@'"]+\.[^\s@'"]+$/;
// eslint-disable-next-line no-control-regex
const PLAIN = /^[^\u0000-\u001f]{1,200}$/;

function check(cond, message) {
  if (!cond) {
    console.error(`seed: ${message}`);
    process.exit(1);
  }
}

const sha256Hex = (s) => createHash("sha256").update(s).digest("hex");
const base64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * Statements that create a user with a username + password unless one with the same id, email or
 * username exists. Roles are granted only if the user was created by this seed (matching id).
 */
async function userSql({ id, name, email, username, password, kind, roleIds = [] }) {
  check(USERNAME.test(username), `invalid username "${username}" (3-30 letters, digits, '.', '_')`);
  check(EMAIL.test(email), `invalid email "${email}"`);
  check(PLAIN.test(name), "invalid name");
  check(typeof password === "string" && password.length >= 10 && password.length <= 128, "passwords need 10-128 characters");
  const hash = await hashPassword(password);
  const uname = username.toLowerCase();
  const mail = email.toLowerCase();
  const exists = `EXISTS (SELECT 1 FROM auth_user WHERE id = ${lit(id)})`;
  return [
    `INSERT INTO auth_user (id, name, email, emailVerified, image, createdAt, updatedAt, username, displayUsername, kind, banned)
     SELECT ${lit(id)}, ${lit(name)}, ${lit(mail)}, 1, NULL, ${lit(now)}, ${lit(now)}, ${lit(uname)}, ${lit(username)}, ${lit(kind)}, 0
     WHERE NOT EXISTS (SELECT 1 FROM auth_user WHERE id = ${lit(id)} OR email = ${lit(mail)} OR username = ${lit(uname)});`,
    `INSERT INTO auth_account (id, accountId, providerId, userId, password, createdAt, updatedAt)
     SELECT ${lit(randomUUID().replace(/-/g, ""))}, ${lit(id)}, 'credential', ${lit(id)}, ${lit(hash)}, ${lit(now)}, ${lit(now)}
     WHERE ${exists} AND NOT EXISTS (SELECT 1 FROM auth_account WHERE userId = ${lit(id)} AND providerId = 'credential');`,
    ...roleIds.map((r) => `INSERT OR IGNORE INTO user_roles (user_id, role_id) SELECT ${lit(id)}, ${lit(r)} WHERE ${exists};`),
  ];
}

// ---- Local: fixed, documented dev users + a small sample test ------------------------------------------
const LOCAL_USERS = {
  admin: { id: "seed_admin", name: "Ada Admin", email: "admin@vasista.test", username: "admin", password: "ardhamaindha-admin", kind: "staff", roleIds: ["role_admin"] },
  reviewer: { id: "seed_reviewer", name: "Ravi Reviewer", email: "reviewer@vasista.test", username: "reviewer", password: "ardhamaindha-reviewer", kind: "staff", roleIds: ["role_reviewer"] },
  employee: { id: "seed_asha", name: "Asha Employee", email: "asha@vasista.test", username: "asha", password: "ardhamaindha-asha", kind: "participant" },
};
/** Local only: a fixed private link for Asha's sample test, so it never changes between seeds. */
const LOCAL_SAMPLE_TOKEN = base64url(createHash("sha256").update("ardhamaindha-local-sample-asha").digest());

async function localSql() {
  const sql = [
    // Example custom role.
    `INSERT OR IGNORE INTO roles (id, name, description) VALUES ('role_reviewer', 'Reviewer', 'Reads results and reviews scores.');`,
    ...["sessions.view", "sessions.review", "dashboard.view"].map(
      (p) => `INSERT OR IGNORE INTO role_permissions (role_id, permission) VALUES ('role_reviewer', ${lit(p)});`,
    ),
  ];
  for (const u of Object.values(LOCAL_USERS)) sql.push(...(await userSql(u)));

  // Sample topics and a published internal test.
  const topics = [
    ["tp_seed_js", "JavaScript", "Language fundamentals and the runtime.", [["st_seed_js_closures", "Closures"], ["st_seed_js_async", "Async and promises"]]],
    ["tp_seed_sql", "SQL", "Querying and modelling relational data.", [["st_seed_sql_joins", "Joins"], ["st_seed_sql_indexes", "Indexes"]]],
  ];
  for (const [id, name, description, subs] of topics) {
    sql.push(`INSERT OR IGNORE INTO topics (id, parent_id, name, description) VALUES (${lit(id)}, NULL, ${lit(name)}, ${lit(description)});`);
    for (const [sid, sname] of subs) {
      sql.push(`INSERT OR IGNORE INTO topics (id, parent_id, name, description) SELECT ${lit(sid)}, ${lit(id)}, ${lit(sname)}, '' WHERE EXISTS (SELECT 1 FROM topics WHERE id = ${lit(id)});`);
    }
  }
  sql.push(...(await scopeSql()));

  // A sample cohort (a hiring drive) and a team, for exposure control. Asha belongs to the team.
  sql.push(
    `INSERT OR IGNORE INTO cohorts (id, name, kind, description) VALUES ('co_seed_drive', 'Sample campus drive', 'drive', 'A sample hiring drive for trying cohorts.');`,
    `INSERT OR IGNORE INTO teams (id, name, description) VALUES ('tm_seed_platform', 'Platform team', 'A sample team for trying teams.');`,
  );

  const types = JSON.stringify(["mcq_single", "mcq_multi", "text", "coding", "matching", "ordering"]);
  sql.push(
    `INSERT OR IGNORE INTO tests (id, title, description, purpose, duration_minutes, start_difficulty, max_questions, question_types_json,
       source_mode, followups_enabled, max_followups, report_visibility, status, proctoring_level, default_cohort_id)
     VALUES ('ts_seed_sample', 'Sample: JavaScript and SQL basics', 'A short sample test to try the app.', 'internal', 10, 3, 6, ${lit(types)},
       'hybrid', 1, 1, 'candidate_full', 'published', 'browser', 'co_seed_drive');`,
    // Databases seeded before proctoring existed: move the sample test to Browser proctoring once.
    `UPDATE tests SET proctoring_level = 'browser' WHERE id = 'ts_seed_sample' AND proctoring_level = 'off';`,
    ...topics.map(([id], i) =>
      `INSERT OR IGNORE INTO test_topics (test_id, topic_id, weight, subtopic_ids_json, position)
       SELECT 'ts_seed_sample', ${lit(id)}, 1, '[]', ${i} WHERE EXISTS (SELECT 1 FROM topics WHERE id = ${lit(id)});`),
    // The employee's test-taker record, linked to their account, with an invitation to the sample test.
    `INSERT OR IGNORE INTO people (id, name, email, kind) VALUES ('pp_seed_asha', 'Asha Employee', 'asha@vasista.test', 'employee');`,
    `UPDATE people SET user_id = 'seed_asha' WHERE email = 'asha@vasista.test' AND user_id IS NULL AND EXISTS (SELECT 1 FROM auth_user WHERE id = 'seed_asha');`,
    `INSERT OR IGNORE INTO team_members (team_id, person_id) SELECT 'tm_seed_platform', p.id FROM people p WHERE p.email = 'asha@vasista.test';`,
    `INSERT OR IGNORE INTO sessions (id, test_id, person_id, token_hash, invite_expires_at, delivery, cohort_id, team_id)
     SELECT 'ss_seed_asha', 'ts_seed_sample', p.id, ${lit(sha256Hex(LOCAL_SAMPLE_TOKEN))}, ${lit(new Date(Date.now() + 365 * 86_400_000).toISOString())}, 'account',
       'co_seed_drive', 'tm_seed_platform'
     FROM people p WHERE p.email = 'asha@vasista.test';`,
  );
  return sql;
}

/**
 * The scope vocabulary (the same seed the app writes on first use, src/services/scopeVocab.ts) and sample
 * scope chips: the JavaScript topic is plain JavaScript (TypeScript left out), the SQL topic is standard SQL
 * (vendor dialects PostgreSQL and MySQL left out).
 */
async function scopeSql() {
  const { SEED_TERMS } = await import(new URL("../src/services/scopeVocab.ts", import.meta.url).href);
  const byName = new Map(SEED_TERMS.map((t) => [t.name, t.id]));
  const term = (name) => {
    const id = byName.get(name);
    check(id, `scope term "${name}" is missing from the vocabulary`);
    return id;
  };
  const sql = SEED_TERMS.map((t) =>
    `INSERT OR IGNORE INTO scope_terms (id, kind, name, aliases_json, versions_json, parent_id, relation, implies_json, detect, description, status)
     VALUES (${lit(t.id)}, ${lit(t.kind)}, ${lit(t.name)}, ${lit(JSON.stringify([...t.aliases]))}, ${lit(JSON.stringify(t.versions))},
       (SELECT id FROM scope_terms WHERE id = ${lit(t.parent)}), ${lit(t.parent ? t.relation : null)}, ${lit(JSON.stringify(t.implies))}, ${lit(t.detect)},
       ${lit(t.description)}, 'active');`);
  const chips = [
    ["tp_seed_js", "JavaScript", "include", "ES2022"],
    ["tp_seed_js", "TypeScript", "exclude", null],
    ["tp_seed_sql", "SQL", "include", null],
    ["tp_seed_sql", "PostgreSQL", "exclude", null],
    ["tp_seed_sql", "MySQL", "exclude", null],
  ];
  chips.forEach(([topic, name, mode, version], i) => {
    sql.push(`INSERT OR IGNORE INTO scope_items (id, owner_kind, owner_id, term_id, version, mode, position)
      SELECT ${lit(`si_seed_${i}`)}, 'topic', ${lit(topic)}, ${lit(term(name))}, ${lit(version)}, ${lit(mode)}, ${i}
      WHERE EXISTS (SELECT 1 FROM topics WHERE id = ${lit(topic)});`);
  });
  return sql;
}

// ---- Remote: one Admin from environment variables -------------------------------------------------------
async function remoteSql() {
  const { SEED_ADMIN_EMAIL: email, SEED_ADMIN_USERNAME: username, SEED_ADMIN_PASSWORD: password } = process.env;
  const name = process.env.SEED_ADMIN_NAME || username;
  check(email && username && password, "set SEED_ADMIN_EMAIL, SEED_ADMIN_USERNAME and SEED_ADMIN_PASSWORD (and optionally SEED_ADMIN_NAME)");
  check(password.length >= 12, "SEED_ADMIN_PASSWORD needs at least 12 characters");
  const id = randomUUID().replace(/-/g, "");
  return userSql({ id, name, email, username, password, kind: "staff", roleIds: ["role_admin"] });
}

// ---- Apply ----------------------------------------------------------------------------------------------
const statements = mode === "local" ? await localSql() : await remoteSql();
const dir = mkdtempSync(join(tmpdir(), "ardhamaindha-seed-"));
const file = join(dir, "seed.sql");
try {
  writeFileSync(file, statements.join("\n") + "\n", { mode: 0o600 });
  const args = ["wrangler", "d1", "execute", DATABASE, mode === "remote" ? "--remote" : "--local", "--file", file, "--yes"];
  if (mode === "local" && process.env.SEED_PERSIST_TO) args.push("--persist-to", process.env.SEED_PERSIST_TO);
  execFileSync("npx", args, { stdio: ["ignore", "ignore", "inherit"] });
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (mode === "local") {
  console.log("Seeded local users (existing users are left unchanged):");
  for (const [role, u] of Object.entries({ Admin: LOCAL_USERS.admin, Reviewer: LOCAL_USERS.reviewer, "Employee (participant)": LOCAL_USERS.employee })) {
    console.log(`  ${role.padEnd(24)} username ${u.username.padEnd(9)} password ${u.password}`);
  }
  console.log("Sample test: 'Sample: JavaScript and SQL basics' (published, Browser proctoring), with an invitation for Asha.");
  console.log("Also: scope chips on the sample topics, the cohort 'Sample campus drive' and the team 'Platform team'.");
  console.log(`Asha's private link: http://localhost:8787/take#${LOCAL_SAMPLE_TOKEN}`);
} else {
  console.log(`Seeded the Admin user "${process.env.SEED_ADMIN_USERNAME}" in the remote database (skipped if that email or username already existed).`);
}
