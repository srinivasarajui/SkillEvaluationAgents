import type { Env } from "../../env";
import type { Principal } from "../../auth/principal";
import type { QuestionType } from "../../lib/types";
import { startBankBuild, type PlanSlot } from "../../services/bank";
import { ToolRefusal } from "./access";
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

/** The agreed table as planned questions, one per slot. */
export function slotsFor(cells: StaffBuildCell[]): PlanSlot[] {
  return cells.flatMap((c) => Array.from({ length: c.count }, () => ({ topic_id: c.topic_id, subtopic_id: c.subtopic_id, type: c.type, difficulty: c.level })));
}

/**
 * Start a question bank build for the Question Author through the one build entry point (startBankBuild),
 * which stores the plan and runs BankBuildWorkflow: Author and vet calls, the scope check (with the person's
 * exclusions), near-duplicate checks and drafts for review. The agreed table is passed as explicit slots.
 */
export async function startStaffBankBuild(
  env: Env,
  plan: StaffBuildPlan,
  by: { principal: Principal; threadId: string },
): Promise<{ buildId: string }> {
  const slots = slotsFor(plan.cells);
  const types = [...new Set(plan.cells.map((c) => c.type))];
  const counts = [1, 2, 3, 4, 5].map((l) => slots.filter((s) => s.difficulty === l).length);
  const one = plan.subtopicIds.length === 1;
  const request = {
    target: one ? "subtopic" : "topic",
    topic_id: one ? undefined : plan.topicId,
    subtopic_id: one ? plan.subtopicIds[0] : undefined,
    types,
    spread: { mode: "explicit", counts },
  };
  try {
    const build = await startBankBuild(env, request, by.principal.actorId, { threadId: by.threadId, scope: plan.scope, slots });
    return { buildId: build.id };
  } catch (e) {
    // A refusal from the build service (422/404) is explained to the person; anything else is a real error.
    const status = (e as { status?: number }).status;
    if (status && status < 500) throw new ToolRefusal(e instanceof Error ? e.message : String(e));
    throw e;
  }
}
