import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import type { Env, EvaluationParams } from "../env";
import type { SessionRow } from "../lib/types";
import { nowIso } from "../lib/util";
import { generateAndStoreReport, recomputeAndStore } from "../services/results";
import { gradeOpenItem, listItems, loadCtx, saveGrade } from "../services/session";

const AI_STEP: WorkflowStepConfig = { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "3 minutes" };
const DB_STEP: WorkflowStepConfig = { retries: { limit: 3, delay: "1 second", backoff: "linear" }, timeout: "30 seconds" };

/**
 * Post-session evaluation (FR-30): grade anything still ungraded, compute 0–10
 * scores, write the report. Each step is checkpointed and retried.
 */
export class EvaluationWorkflow extends WorkflowEntrypoint<Env, EvaluationParams> {
  async run(event: WorkflowEvent<EvaluationParams>, step: WorkflowStep) {
    const { sessionId, regrade } = event.payload;
    const db = this.env.DB;
    try {
      const pending = await step.do("prepare", DB_STEP, async () => {
        await db.prepare("UPDATE sessions SET status = 'evaluating', error = NULL WHERE id = ?").bind(sessionId).run();
        if (regrade) {
          await db.prepare(
            "UPDATE session_items SET status = 'answered', score = NULL, feedback = NULL, confidence = NULL, graded_by = NULL WHERE session_id = ? AND graded_by = 'ai'",
          ).bind(sessionId).run();
        }
        const { results } = await db.prepare("SELECT id FROM session_items WHERE session_id = ? AND status = 'answered' ORDER BY seq")
          .bind(sessionId).all<{ id: string }>();
        return results.map((r) => r.id);
      });

      for (const itemId of pending) {
        await step.do(`grade-${itemId}`, AI_STEP, async () => {
          const session = (await db.prepare("SELECT * FROM sessions WHERE id = ?").bind(sessionId).first<SessionRow>())!;
          const ctx = await loadCtx(db, session);
          const items = await listItems(db, sessionId);
          const item = items.find((i) => i.id === itemId);
          if (!item || item.status !== "answered") return { skipped: true };
          const g = await gradeOpenItem(this.env, ctx, item, items, false);
          await saveGrade(db, itemId, g, "ai");
          return { score: g.score };
        });
      }

      const results = await step.do("compute-scores", DB_STEP, () => recomputeAndStore(db, sessionId));
      // A test ended early has no score, so no report is written (DECISIONS: ending a test early).
      const report = results.unscored
        ? { recommendation: null }
        : await step.do("write-report", AI_STEP, () => generateAndStoreReport(this.env, sessionId));
      await step.do("finalize", DB_STEP, async () => {
        await db.prepare("UPDATE sessions SET status = 'evaluated', evaluated_at = ?, error = NULL WHERE id = ?").bind(nowIso(), sessionId).run();
        return true;
      });
      return { sessionId, graded: pending.length, overall: results.overall, recommendation: report.recommendation };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await step.do("mark-failed", DB_STEP, async () => {
        await db.prepare("UPDATE sessions SET status = 'failed', error = ? WHERE id = ?").bind(message.slice(0, 500), sessionId).run();
        return true;
      });
      throw err;
    }
  }
}
