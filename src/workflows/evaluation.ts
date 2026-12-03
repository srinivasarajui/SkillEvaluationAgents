import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import type { Env, EvaluationParams } from "../env";
import {
  computeAndStoreScores,
  finalize,
  generateAndStoreReport,
  gradeObjective,
  gradeOpenAnswer,
  listUngradedOpenAnswers,
  resetAiGrades,
  setStatus,
} from "../services/evaluation";

const AI_STEP: WorkflowStepConfig = {
  retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
  timeout: "2 minutes",
};
const DB_STEP: WorkflowStepConfig = { retries: { limit: 3, delay: "1 second", backoff: "linear" }, timeout: "30 seconds" };
const PARALLEL_GRADING = 4;

/**
 * Durable evaluation pipeline (FR-19). Each step is checkpointed and retried, so a
 * transient Workers AI failure or Worker restart does not lose progress.
 */
export class EvaluationWorkflow extends WorkflowEntrypoint<Env, EvaluationParams> {
  async run(event: WorkflowEvent<EvaluationParams>, step: WorkflowStep) {
    const { attemptId, regrade } = event.payload;
    const db = this.env.DB;

    try {
      await step.do("prepare", DB_STEP, async () => {
        await setStatus(db, attemptId, "evaluating");
        if (regrade) await resetAiGrades(db, attemptId);
        return true;
      });

      const mcqGraded = await step.do("grade-objective", DB_STEP, () => gradeObjective(db, attemptId));

      const pending = await step.do("list-open-answers", DB_STEP, () => listUngradedOpenAnswers(db, attemptId));
      for (let i = 0; i < pending.length; i += PARALLEL_GRADING) {
        await Promise.all(
          pending
            .slice(i, i + PARALLEL_GRADING)
            .map((answerId) => step.do(`grade-answer-${answerId}`, AI_STEP, () => gradeOpenAnswer(this.env, answerId))),
        );
      }

      const summary = await step.do("compute-scores", DB_STEP, () => computeAndStoreScores(db, attemptId));
      const report = await step.do("write-report", AI_STEP, () => generateAndStoreReport(this.env, attemptId, summary));
      await step.do("finalize", DB_STEP, async () => {
        await finalize(db, attemptId);
        return true;
      });

      return {
        attemptId,
        mcqGraded,
        aiGraded: pending.length,
        overall: summary.overall,
        recommendation: report.recommendation,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await step.do("mark-failed", DB_STEP, async () => {
        await setStatus(db, attemptId, "failed", message.slice(0, 500));
        return true;
      });
      throw err;
    }
  }
}
