import { Hono } from "hono";
import type { AppEnv } from "../env";
import { requirePermission } from "../auth/principal";
import { fail, newId } from "../lib/util";
import { cohortCreate, cohortUpdate, json, personTeam, teamCreate, teamUpdate } from "../lib/validation";

/**
 * Cohorts (a named drive or batch, chosen at invite) and teams (departments, set on the person). They are
 * the groups for exposure control (FR-56..58). Managing them needs cohorts.manage; inviting staff can
 * read them to pick one.
 */
export interface CohortRow {
  id: string;
  name: string;
  kind: "drive" | "batch" | "other";
  starts_on: string | null;
  ends_on: string | null;
  description: string;
  archived: number;
  created_at: string;
}

export interface TeamRow {
  id: string;
  name: string;
  parent_id: string | null;
  description: string;
  archived: number;
  created_at: string;
}

const READ = ["cohorts.manage", "invitations.manage", "sessions.view"] as const;

const isUnique = (e: unknown) => /UNIQUE/i.test(e instanceof Error ? e.message : String(e));

export const groups = new Hono<AppEnv>()
  .get("/cohorts", requirePermission(...READ), async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM sessions s WHERE s.cohort_id = c.id) AS session_count
       FROM cohorts c ORDER BY c.archived, c.created_at DESC`,
    ).all<CohortRow & { session_count: number }>();
    return c.json({ cohorts: results.map((r) => ({ ...r, archived: r.archived === 1 })) });
  })

  .post("/cohorts", requirePermission("cohorts.manage"), json(cohortCreate), async (c) => {
    const input = c.req.valid("json");
    const id = newId("co");
    try {
      await c.env.DB.prepare("INSERT INTO cohorts (id, name, kind, description, starts_on, ends_on) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(id, input.name, input.kind, input.description, input.starts_on ?? null, input.ends_on ?? null).run();
    } catch (e) {
      if (isUnique(e)) fail(409, "A cohort with this name already exists");
      throw e;
    }
    const row = (await c.env.DB.prepare("SELECT * FROM cohorts WHERE id = ?").bind(id).first<CohortRow>())!;
    return c.json({ cohort: { ...row, archived: row.archived === 1 } }, 201);
  })

  .patch("/cohorts/:id", requirePermission("cohorts.manage"), json(cohortUpdate), async (c) => {
    const cur = await c.env.DB.prepare("SELECT * FROM cohorts WHERE id = ?").bind(c.req.param("id")).first<CohortRow>();
    if (!cur) fail(404, "Cohort not found");
    const input = c.req.valid("json");
    try {
      await c.env.DB.prepare("UPDATE cohorts SET name = ?, kind = ?, description = ?, starts_on = ?, ends_on = ?, archived = ? WHERE id = ?")
        .bind(input.name ?? cur.name, input.kind ?? cur.kind, input.description ?? cur.description,
          input.starts_on === undefined ? cur.starts_on : input.starts_on, input.ends_on === undefined ? cur.ends_on : input.ends_on,
          input.archived === undefined ? cur.archived : input.archived ? 1 : 0, cur.id).run();
    } catch (e) {
      if (isUnique(e)) fail(409, "A cohort with this name already exists");
      throw e;
    }
    const row = (await c.env.DB.prepare("SELECT * FROM cohorts WHERE id = ?").bind(cur.id).first<CohortRow>())!;
    return c.json({ cohort: { ...row, archived: row.archived === 1 } });
  })

  .get("/teams", requirePermission(...READ), async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT t.*, (SELECT COUNT(*) FROM team_members m WHERE m.team_id = t.id) AS member_count
       FROM teams t ORDER BY t.archived, t.name COLLATE NOCASE`,
    ).all<TeamRow & { member_count: number }>();
    return c.json({ teams: results.map((r) => ({ ...r, archived: r.archived === 1 })) });
  })

  .post("/teams", requirePermission("cohorts.manage"), json(teamCreate), async (c) => {
    const input = c.req.valid("json");
    const id = newId("tm");
    try {
      await c.env.DB.prepare("INSERT INTO teams (id, name, description) VALUES (?, ?, ?)").bind(id, input.name, input.description).run();
    } catch (e) {
      if (isUnique(e)) fail(409, "A team with this name already exists");
      throw e;
    }
    const row = (await c.env.DB.prepare("SELECT * FROM teams WHERE id = ?").bind(id).first<TeamRow>())!;
    return c.json({ team: { ...row, archived: row.archived === 1 } }, 201);
  })

  .patch("/teams/:id", requirePermission("cohorts.manage"), json(teamUpdate), async (c) => {
    const cur = await c.env.DB.prepare("SELECT * FROM teams WHERE id = ?").bind(c.req.param("id")).first<TeamRow>();
    if (!cur) fail(404, "Team not found");
    const input = c.req.valid("json");
    try {
      await c.env.DB.prepare("UPDATE teams SET name = ?, description = ?, archived = ? WHERE id = ?")
        .bind(input.name ?? cur.name, input.description ?? cur.description,
          input.archived === undefined ? cur.archived : input.archived ? 1 : 0, cur.id).run();
    } catch (e) {
      if (isUnique(e)) fail(409, "A team with this name already exists");
      throw e;
    }
    const row = (await c.env.DB.prepare("SELECT * FROM teams WHERE id = ?").bind(cur.id).first<TeamRow>())!;
    return c.json({ team: { ...row, archived: row.archived === 1 } });
  })

  /** Put a person in one team (or none). A person has at most one team here; later sessions copy it. */
  .put("/people/:id/team", requirePermission("cohorts.manage"), json(personTeam), async (c) => {
    const person = await c.env.DB.prepare("SELECT id FROM people WHERE id = ?").bind(c.req.param("id")).first<{ id: string }>();
    if (!person) fail(404, "Person not found");
    const { team_id } = c.req.valid("json");
    if (team_id && !(await c.env.DB.prepare("SELECT 1 FROM teams WHERE id = ?").bind(team_id).first())) fail(422, "team_id must be an existing team");
    await setPersonTeam(c.env.DB, person.id, team_id);
    return c.json({ person_id: person.id, team_id });
  });

export async function setPersonTeam(db: D1Database, personId: string, teamId: string | null) {
  await db.batch([
    db.prepare("DELETE FROM team_members WHERE person_id = ?").bind(personId),
    ...(teamId ? [db.prepare("INSERT INTO team_members (team_id, person_id) VALUES (?, ?)").bind(teamId, personId)] : []),
  ]);
}

/** The person's team, if any (the earliest membership wins). */
export async function personTeamId(db: D1Database, personId: string): Promise<string | null> {
  const r = await db.prepare("SELECT team_id FROM team_members WHERE person_id = ? ORDER BY created_at, team_id LIMIT 1")
    .bind(personId).first<{ team_id: string }>();
  return r?.team_id ?? null;
}
