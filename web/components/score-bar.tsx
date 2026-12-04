import { formatScore } from "@/lib/format";
import { cn } from "@/lib/utils";

/** A 0–10 score as a labelled meter. */
export function ScoreBar({ label, score, detail, className }: { label: string; score: number | null; detail?: string; className?: string }) {
  return (
    <div className={cn("grid gap-1", className)}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums">
          {score === null ? <span className="text-muted-foreground">Not assessed</span> : <>{formatScore(score)} / 10</>}
          {detail && <span className="ml-2 text-muted-foreground">{detail}</span>}
        </span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={10}
        aria-valuenow={score ?? 0}
        aria-valuetext={score === null ? "Not assessed" : `${formatScore(score)} out of 10`}
        className="h-2 overflow-hidden rounded-full bg-chart-track"
      >
        <div className="h-full rounded-full bg-chart-1" style={{ width: `${(score ?? 0) * 10}%` }} />
      </div>
    </div>
  );
}
