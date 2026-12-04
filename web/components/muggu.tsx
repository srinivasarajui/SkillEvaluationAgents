import type * as React from "react";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { dotLine, type MugguDot, type Progress, stripModel, thumbModel, thumbSummary, topicHue } from "./muggu-model";

/**
 * The take page's progress strip, drawn like a muggu: a dot for each planned question, a stroke joining each
 * answered question to the next, the current dot in turmeric, a loop for a follow-up. The latest stroke draws
 * in about 200ms (instant under reduced motion). The drawing is decorative; its text equivalent is the
 * accessible name of the figure.
 */
export function MugguStrip({ progress, className }: { progress: Progress; className?: string }) {
  const m = stripModel(progress);
  return (
    <figure className={cn("m-0", className)} data-testid="muggu-strip">
      <svg
        role="img"
        aria-label={m.label}
        viewBox={`0 0 ${m.width} ${m.height}`}
        width="100%"
        style={{ maxWidth: m.width * 1.6 }}
        className="block h-auto overflow-visible"
      >
        {m.strokes.map((s, i) => (
          <path
            key={`${i}-${s.fresh ? m.answered : "s"}`}
            d={s.d}
            pathLength={1}
            fill="none"
            stroke="var(--muggu-stroke)"
            strokeWidth={1.6}
            strokeLinecap="round"
            className={s.fresh ? "muggu-draw" : undefined}
          />
        ))}
        {m.loops.map((l, i) => (
          <circle
            key={`loop-${i}`}
            cx={l.cx}
            cy={l.cy}
            r={l.r}
            fill="none"
            stroke={l.current ? "var(--muggu-current)" : "var(--muggu-stroke)"}
            strokeWidth={1.2}
            data-loop
          />
        ))}
        {m.dots.map((d, i) => (
          <circle
            key={i}
            cx={d.x}
            cy={d.y}
            r={d.state === "current" ? 3.6 : d.state === "answered" ? 2.6 : 2}
            fill={d.state === "current" ? "var(--muggu-current)" : d.state === "answered" ? "var(--muggu-stroke)" : "var(--muggu-dot)"}
            data-state={d.state}
          />
        ))}
      </svg>
    </figure>
  );
}

/**
 * A session's muggu for staff: one dot per question, coloured by topic, sized on the fixed score scale.
 * A follow-up is a ring around its question, the question being answered has a turmeric ring, and a skipped
 * question is a hollow dot. Hovering or focusing it reveals each dot's topic, difficulty and score.
 */
export function MugguThumb({ trail, label, className }: { trail: MugguDot[]; label: string; className?: string }) {
  const m = thumbModel(trail);
  const summary = thumbSummary(trail);
  const scale = 1.8;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn("inline-flex shrink-0 rounded-sm p-0.5 hover:bg-accent", className)}
          aria-label={`${label}: ${summary}`}
          data-testid="muggu-thumb"
        >
          <svg aria-hidden viewBox={`0 0 ${m.width} ${m.height}`} width={m.width * scale} height={m.height * scale} className="block overflow-visible">
            {m.path && <path d={m.path} fill="none" stroke="var(--muggu-stroke)" strokeOpacity={0.45} strokeWidth={0.7} strokeLinejoin="round" />}
            {trail.length === 0 && <circle cx={m.width / 2} cy={m.height / 2} r={2} fill="var(--muggu-dot)" />}
            {m.dots.map((d, i) =>
              d.followup ? (
                <circle key={i} cx={d.x} cy={d.y} r={4.1} fill="none" stroke={topicHue(d.topic_id)} strokeWidth={0.8} />
              ) : d.state === "skipped" ? (
                <circle key={i} cx={d.x} cy={d.y} r={2} fill="none" stroke="var(--muggu-dot)" strokeWidth={0.8} />
              ) : (
                <g key={i}>
                  <circle cx={d.x} cy={d.y} r={d.r} fill={d.score === null ? "none" : topicHue(d.topic_id)} stroke={topicHue(d.topic_id)} strokeWidth={d.score === null ? 1 : 0} />
                  {d.state === "current" && <circle cx={d.x} cy={d.y} r={3.9} fill="none" stroke="var(--muggu-current)" strokeWidth={1.1} />}
                </g>
              ),
            )}
          </svg>
        </button>
      </TooltipTrigger>
      <TooltipContent side="right" align="start">
        <p className="mb-1.5 font-medium">{summary}</p>
        <ul className="grid gap-1">
          {m.dots.map((d, i) => (
            <li key={i} className="flex items-center gap-2">
              <span aria-hidden className="inline-block size-2 shrink-0 rounded-full" style={{ background: topicHue(d.topic_id) }} />
              <span className="tabular-nums">{dotLine(d)}</span>
            </li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}

/** A topic name with its fixed hue as a leading dot. */
export function TopicMark({ topicId, children, className }: { topicId: string; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <span aria-hidden className="inline-block size-2 shrink-0 rounded-full" style={{ background: topicHue(topicId) }} />
      {children}
    </span>
  );
}
