import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { BankBuildParams, Env } from "../env";
import { nowIso } from "../lib/util";

/**
 * Multi-level question bank build (WP D): plan → [draft → vet → persist] × batches → finalize.
 * Progress lives in D1 (bank_builds, bank_build_items); start builds through one service function.
 *
 * Foundation stub: marks the build as failed with a plain message, so nothing waits on it forever.
 */
export class BankBuildWorkflow extends WorkflowEntrypoint<Env, BankBuildParams> {
  async run(event: WorkflowEvent<BankBuildParams>, step: WorkflowStep) {
    const { buildId } = event.payload;
    await step.do("finalize", async () => {
      const at = nowIso();
      await this.env.DB.prepare(
        "UPDATE bank_builds SET status = 'failed', error = ?, updated_at = ?, finished_at = ? WHERE id = ? AND status IN ('queued','running')",
      ).bind("Question bank builds are not available yet.", at, at, buildId).run();
    });
  }
}
