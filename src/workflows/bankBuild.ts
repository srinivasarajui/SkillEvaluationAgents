import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { BankBuildParams, Env } from "../env";
import { nowIso } from "../lib/util";
import {
  buildStatus, draftBatch, failBatch, finalizeBuild, persistBatch, vetDrafted, type DraftedBatch, type VetSignals,
} from "../services/bank";

const LLM_STEP = { retries: { limit: 2, delay: "2 seconds", backoff: "exponential" }, timeout: "5 minutes" } as const;
const DB_STEP = { retries: { limit: 3, delay: "1 second", backoff: "constant" }, timeout: "1 minute" } as const;

/**
 * Multi-level question bank build (ARCHITECTURE §8.3): start → [draft → vet → persist] per batch → finalize.
 * The plan (bank_build_items) is written by startBankBuild; progress lives in D1. Steps = 2 + 3 × batches.
 * A cancelled build stops before its next batch and keeps the drafts stored so far.
 */
export class BankBuildWorkflow extends WorkflowEntrypoint<Env, BankBuildParams> {
  async run(event: WorkflowEvent<BankBuildParams>, step: WorkflowStep) {
    const { buildId } = event.payload;
    const batches = await step.do("start", DB_STEP, async () => {
      const b = await this.env.DB.prepare("SELECT status, batches FROM bank_builds WHERE id = ?").bind(buildId).first<{ status: string; batches: number }>();
      if (!b || (b.status !== "queued" && b.status !== "running")) return -1;
      const at = nowIso();
      if (!b.batches) {
        await this.env.DB.prepare("UPDATE bank_builds SET status = 'failed', error = ?, updated_at = ?, finished_at = ? WHERE id = ? AND status IN ('queued','running')")
          .bind("This build has no questions planned.", at, at, buildId).run();
        return -1;
      }
      await this.env.DB.prepare("UPDATE bank_builds SET status = 'running', updated_at = ? WHERE id = ? AND status = 'queued'").bind(at, buildId).run();
      return b.batches;
    });
    if (batches < 0) return;

    for (let b = 1; b <= batches; b++) {
      let drafted: DraftedBatch | null;
      try {
        // The status check sits inside the draft step so a build stays at 2 + 3 × batches steps.
        drafted = await step.do(`draft-${b}`, LLM_STEP, async () =>
          (await buildStatus(this.env.DB, buildId)) === "running" ? draftBatch(this.env, buildId, b) : null);
      } catch (e) {
        await step.do(`fail-${b}`, DB_STEP, () => failBatch(this.env, buildId, b, e instanceof Error ? e.message : String(e), b));
        continue;
      }
      if (!drafted) break;
      const batch = drafted;
      let vet: Record<string, VetSignals> = {};
      try {
        vet = await step.do(`vet-${b}`, LLM_STEP, () => vetDrafted(this.env, batch));
      } catch {
        // Vetting is advisory: drafts are stored with blind_solve "skipped" and no estimate.
      }
      await step.do(`persist-${b}`, DB_STEP, async () => {
        if ((await buildStatus(this.env.DB, buildId)) !== "running") return;
        await persistBatch(this.env, buildId, batch, vet, b);
      });
    }

    await step.do("finalize", DB_STEP, () => finalizeBuild(this.env, buildId));
  }
}
