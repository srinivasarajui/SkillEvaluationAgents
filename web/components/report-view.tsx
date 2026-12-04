import { ScoreBar } from "@/components/score-bar";
import { RECOMMENDATION_LABELS, TYPE_LABELS, formatScore } from "@/lib/format";

export interface TopicScore {
  topic_id: string;
  name: string;
  score: number | null;
  level: string | null;
  std_error?: number | null;
  items?: number;
  weight?: number | null;
}

export interface ReportTopic {
  topic: string;
  assessment: string;
  strengths: string[];
  gaps: string[];
  design_and_best_practices: string;
}

export interface Coverage {
  questions_asked?: number;
  followups_asked?: number;
  time_used_minutes?: number | null;
  duration_minutes?: number;
  topics?: { topic: string; questions: number; subtopics_covered: string[]; subtopics_in_scope?: string[]; types_used: string[]; difficulty_range: [number, number] | null }[];
}

export interface ReportData {
  overall_score: number | null;
  overall_level: string | null;
  topic_scores: unknown[];
  report: {
    coverage?: unknown;
    summary?: string;
    topics?: unknown[];
    learning_plan?: string[];
    recommendation?: string | null;
  } | null;
}

/**
 * Scores and the written report. `audience` changes the wording for the person who took the test
 * (and the level of detail follows what the server returned for the test's report visibility).
 */
export function ReportView({
  data, audience, purpose, headingLevel = 2, unscored = false,
}: { data: ReportData; audience: "taker" | "staff"; purpose?: string; headingLevel?: 2 | 3; unscored?: boolean }) {
  const H = headingLevel === 2 ? "h2" : "h3";
  const Sub = headingLevel === 2 ? "h3" : "h4";
  const topicScores = data.topic_scores as TopicScore[];
  const rep = data.report;
  const coverage = (rep?.coverage ?? null) as Coverage | null;
  const topics = (rep?.topics ?? []) as ReportTopic[];
  return (
    <div className="grid gap-6 [&>*]:min-w-0">
      <section aria-labelledby="overall-heading" className="grid gap-4">
        <H id="overall-heading" className="text-lg font-semibold">
          {audience === "taker" ? "Your results" : "Scores"}
        </H>
        {unscored ? (
          <p className="text-muted-foreground">No score. The test was ended early, so no score or level is given.</p>
        ) : (
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-4xl font-semibold tabular-nums">{formatScore(data.overall_score)}</span>
            <span className="text-muted-foreground">/ 10 overall</span>
            {data.overall_level && <span className="font-medium">{data.overall_level}</span>}
          </div>
        )}
        {!unscored && topicScores.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-2">
            {topicScores.map((t) => (
              <ScoreBar
                key={t.topic_id}
                label={t.name}
                score={t.score}
                detail={[t.std_error !== null && t.std_error !== undefined ? `± ${t.std_error}` : null, t.level].filter(Boolean).join(" · ") || undefined}
              />
            ))}
          </div>
        )}
        {audience === "staff" && rep?.recommendation && (
          <p className="text-sm">
            <span className="font-medium">Recommendation (advisory):</span> {RECOMMENDATION_LABELS[rep.recommendation] ?? rep.recommendation}
          </p>
        )}
      </section>

      {coverage && (
        <section aria-labelledby="coverage-heading" className="grid gap-2">
          <Sub id="coverage-heading" className="font-semibold">
            What the test covered
          </Sub>
          <p className="text-sm text-muted-foreground">
            {coverage.questions_asked ?? 0} questions and {coverage.followups_asked ?? 0} follow-ups
            {coverage.duration_minutes ? ` in ${coverage.time_used_minutes ?? "?"} of ${coverage.duration_minutes} minutes` : ""}.
          </p>
          {coverage.topics && coverage.topics.length > 0 && (
            <ul className="grid gap-1 text-sm">
              {coverage.topics.map((t) => (
                <li key={t.topic}>
                  <span className="font-medium">{t.topic}</span>: {t.questions} question{t.questions === 1 ? "" : "s"}
                  {t.difficulty_range ? `, difficulty ${t.difficulty_range[0]}–${t.difficulty_range[1]}` : ""}
                  {t.subtopics_covered.length ? `; covered ${t.subtopics_covered.join(", ")}` : ""}
                  {t.types_used.length ? `; ${t.types_used.map((x) => TYPE_LABELS[x] ?? x).join(", ")}` : ""}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {rep?.summary && (
        <section aria-labelledby="summary-heading" className="grid gap-2">
          <Sub id="summary-heading" className="font-semibold">
            Summary
          </Sub>
          <p className="leading-relaxed">{rep.summary}</p>
        </section>
      )}

      {topics.map((t, i) => (
        <section key={t.topic} aria-labelledby={`topic-${i}`} className="grid gap-2">
          <Sub id={`topic-${i}`} className="font-semibold">
            {t.topic}
          </Sub>
          <p className="leading-relaxed">{t.assessment}</p>
          {t.strengths.length > 0 && (
            <div className="text-sm">
              <span className="font-medium">Strengths: </span>
              {t.strengths.join("; ")}
            </div>
          )}
          {t.gaps.length > 0 && (
            <div className="text-sm">
              <span className="font-medium">{audience === "taker" ? "To work on: " : "Gaps: "}</span>
              {t.gaps.join("; ")}
            </div>
          )}
          {t.design_and_best_practices && (
            <div className="text-sm">
              <span className="font-medium">Design and best practices: </span>
              {t.design_and_best_practices}
            </div>
          )}
        </section>
      ))}

      {rep?.learning_plan && rep.learning_plan.length > 0 && (
        <section aria-labelledby="plan-heading" className="grid gap-2">
          <Sub id="plan-heading" className="font-semibold">
            {audience === "staff" && purpose === "hiring" ? "What to probe next" : "Suggested next steps"}
          </Sub>
          <ol className="ml-5 list-decimal grid gap-1">
            {rep.learning_plan.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

/** Shown to the test taker when their report can't be produced (the evaluation failed) or is taking unusually long. */
export function ReportDelayed() {
  return (
    <p role="status" className="text-muted-foreground">
      Your answers are saved. Your report isn't available here right now; the evaluation team will share your results with you.
    </p>
  );
}
