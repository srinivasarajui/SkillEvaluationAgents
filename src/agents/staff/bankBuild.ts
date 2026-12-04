import type { Env } from "../../env";
import type { Principal } from "../../auth/principal";
import { newId, nowIso } from "../../lib/util";
import type { QuestionType } from "../../lib/types";
import { adminRequest } from "./access";
import type { Scope } from "./modes";

export interface StaffBuildCell {
  topic_id: string;
  subtopic_id: string | null;
  type: QuestionType;
  level: number;
  count: number;
}

export interface StaffBuildPlan {
  topicId: string;
  subtopicIds: string[];
  scope: Scope;
  spread: { mode: "range" | "balanced"; levels: number[] };
  cells: StaffBuildCell[];
  total: number;
}

/** The generate endpoint makes at most this many questions per call. */
const PER_CALL = 10;

/**
 * Start a question bank build for the Question Author. This is the one swap point for WP D: when
 * `startBankBuild(env, plan, requestedBy)` and the real BankBuildWorkflow land, call them here instead.
 *
 * Until then it records the build in bank_builds / bank_build_items (so the Bank builds page can show it)
 * and makes the questions in the background through the existing generate endpoint, cell by cell, as the
 * same staff user. New questions are drafts.
 */
export async function startStaffBankBuild(
  env: Env,
  plan: StaffBuildPlan,
  by: { principal: Principal; threadId: string },
  background: (work: Promise<unknown>) => void,
): Promise<{ buildId: string }> {
  const buildId = newId("bb");
  const at = nowIso();
  await env.DB.prepare(
    `INSERT INTO bank_builds (id, requested_by, thread_id, target_kind, scope_json, spread_json, plan_json, status, total, batches, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)`,
  ).bind(
    buildId, by.principal.actorId, by.threadId, plan.subtopicIds.length === 1 ? "subtopic" : "topic",
    JSON.stringify({ topic_id: plan.topicId, subtopic_ids: plan.subtopicIds, scope: plan.scope }),
    JSON.stringify(plan.spread), JSON.stringify(plan.cells), plan.total, plan.cells.length, at,
  ).run();
  background(runInline(env, buildId, plan, by.principal).catch(async (e) => {
    const done = nowIso();
    await env.DB.prepare("UPDATE bank_builds SET status = 'failed', error = ?, updated_at = ?, finished_at = ? WHERE id = ?")
      .bind(e instanceof Error ? e.message : String(e), done, done, buildId).run();
  }));
  return { buildId };
}

async function runInline(env: Env, buildId: string, plan: StaffBuildPlan, principal: Principal) {
  const rejected: Record<string, number> = {};
  let made = 0;
  for (const [batchNo, cell] of plan.cells.entries()) {
    const status = await env.DB.prepare("SELECT status FROM bank_builds WHERE id = ?").bind(buildId).first<string>("status");
    if (status !== "running") return; // cancelled elsewhere
    for (let left = cell.count; left > 0; left -= PER_CALL) {
      const count = Math.min(PER_CALL, left);
      const r = await adminRequest(env, principal, "POST", "/questions/generate", {
        topic_id: cell.topic_id, subtopic_id: cell.subtopic_id, type: cell.type, difficulty: cell.level, count,
      });
      if (r.status !== 201) {
        const reason = String(r.json?.error ?? `generate failed (${r.status})`).slice(0, 200);
        rejected[reason] = (rejected[reason] ?? 0) + count;
        continue;
      }
      const ids = ((r.json?.questions ?? []) as { id: string }[]).map((q) => q.id);
      made += ids.length;
      const at = nowIso();
      await env.DB.batch([
        ...ids.flatMap((qid) => [
          env.DB.prepare("UPDATE questions SET build_id = ? WHERE id = ?").bind(buildId, qid),
          env.DB.prepare(
            `INSERT INTO bank_build_items (id, build_id, batch_no, topic_id, subtopic_id, type, difficulty, status, question_id, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'made', ?, ?)`,
          ).bind(newId("bbi"), buildId, batchNo, cell.topic_id, cell.subtopic_id, cell.type, cell.level, qid, at),
        ]),
        env.DB.prepare("UPDATE bank_builds SET made = ?, updated_at = ? WHERE id = ?").bind(made, at, buildId),
      ]);
    }
    await env.DB.prepare("UPDATE bank_builds SET batches_done = ?, rejected = ?, rejected_json = ?, updated_at = ? WHERE id = ?")
      .bind(batchNo + 1, Object.values(rejected).reduce((a, b) => a + b, 0), JSON.stringify(rejected), nowIso(), buildId).run();
  }
  const done = nowIso();
  const failed = made === 0;
  await env.DB.prepare(
    `UPDATE bank_builds SET status = ?, summary_json = ?, error = ?, updated_at = ?, finished_at = ? WHERE id = ? AND status = 'running'`,
  ).bind(
    failed ? "failed" : "completed", JSON.stringify({ made, rejected }),
    failed ? Object.keys(rejected)[0] ?? "No questions were made." : null, done, done, buildId,
  ).run();
}
