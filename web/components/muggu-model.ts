/**
 * Geometry and text for the "muggu" drawings (web/components/muggu.tsx). Pure functions, so the shape and
 * its text equivalent are tested without a browser.
 *
 *  - The take page's strip: one dot per planned question, a stroke (an arc) joining each answered question
 *    to the next, the current dot in turmeric, and a small loop around a question for each follow-up.
 *  - The staff thumbnail: one dot per question asked, in a small serpentine grid, coloured by topic, sized
 *    on a fixed score scale, with follow-up, current and skipped states stamped.
 */

/** The five topic hues (theme.css --topic-1..5). A topic keeps its hue everywhere. */
export const TOPIC_HUES = 5;

/** A stable hue index 1..5 for a topic id (FNV-1a), so the same topic has the same colour on every page. */
export function topicHueIndex(topicId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < topicId.length; i++) {
    h ^= topicId.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ((h >>> 0) % TOPIC_HUES) + 1;
}
export const topicHue = (topicId: string) => `var(--topic-${topicHueIndex(topicId)})`;

// ---- Take page strip ------------------------------------------------------------------------------------

export interface TrailStep {
  followup: boolean;
  state: "answered" | "current";
}
export interface Progress {
  planned: number;
  trail: TrailStep[];
}

export const STRIP_GAP = 22;
export const STRIP_HEIGHT = 30;
const STRIP_PAD = 8;

export interface StripModel {
  width: number;
  height: number;
  dots: { x: number; y: number; state: "answered" | "current" | "upcoming" }[];
  /** Strokes joining answered questions, each an SVG path; `fresh` is the one drawn by the latest answer. */
  strokes: { d: string; fresh: boolean }[];
  /** One loop per follow-up, around the question it follows. */
  loops: { cx: number; cy: number; r: number; current: boolean }[];
  answered: number;
  followups: number;
  current: number | null;
  label: string;
}

/** Lay out the strip for a test's progress. Follow-ups sit on their question's dot as loops. */
export function stripModel(p: Progress): StripModel {
  // Group the trail into questions: each primary step, then the follow-ups that come after it.
  const questions: { state: "answered" | "current"; followups: TrailStep[] }[] = [];
  for (const step of p.trail) {
    if (step.followup && questions.length) questions[questions.length - 1]!.followups.push(step);
    else questions.push({ state: step.state, followups: [] });
  }
  // A follow-up being asked keeps its question current.
  for (const q of questions) if (q.followups.some((f) => f.state === "current")) q.state = "current";

  const count = Math.max(p.planned, questions.length, 1);
  const y = STRIP_HEIGHT / 2;
  const xAt = (i: number) => STRIP_PAD + i * STRIP_GAP;
  const dots = Array.from({ length: count }, (_, i) => ({
    x: xAt(i),
    y,
    state: (questions[i]?.state ?? "upcoming") as StripModel["dots"][number]["state"],
  }));

  // A stroke leaves every answered question towards the next dot, alternating over and under like a muggu line.
  const strokes: StripModel["strokes"] = [];
  let lastAnswered = -1;
  questions.forEach((q, i) => {
    if (q.state !== "answered" || i + 1 >= count) return;
    const r = STRIP_GAP / 2;
    const sweep = i % 2 === 0 ? 1 : 0;
    strokes.push({ d: `M ${xAt(i)} ${y} A ${r} ${r * 0.8} 0 0 ${sweep} ${xAt(i + 1)} ${y}`, fresh: false });
    lastAnswered = strokes.length - 1;
  });
  if (lastAnswered >= 0) strokes[lastAnswered]!.fresh = true;

  const loops: StripModel["loops"] = [];
  questions.forEach((q, i) => {
    q.followups.forEach((f, k) => loops.push({ cx: xAt(i), cy: y, r: 5.5 + k * 2.5, current: f.state === "current" }));
  });

  const answered = questions.filter((q) => q.state === "answered").length;
  const followups = p.trail.filter((s) => s.followup).length;
  const currentIndex = questions.findIndex((q) => q.state === "current");
  const current = currentIndex >= 0 ? currentIndex + 1 : null;
  return { width: xAt(count - 1) + STRIP_PAD, height: STRIP_HEIGHT, dots, strokes, loops, answered, followups, current, label: stripLabel(p.planned, answered, followups, current) };
}

export function stripLabel(planned: number, answered: number, followups: number, current: number | null): string {
  const parts = [`${answered} of up to ${planned} question${planned === 1 ? "" : "s"} answered`];
  if (followups) parts.push(`${followups} follow-up${followups === 1 ? "" : "s"}`);
  if (current) parts.push(`now on question ${current}`);
  return `Progress: ${parts.join(", ")}.`;
}

// ---- Staff thumbnail --------------------------------------------------------------------------------------

export interface MugguDot {
  topic_id: string;
  topic: string;
  difficulty: number;
  score: number | null;
  followup: boolean;
  state: "current" | "answered" | "graded" | "skipped";
}

export const THUMB_CELL = 9;
const THUMB_PAD = 5;
/** Score dots on one fixed size scale: radius for a 0..1 score, the same on every thumbnail. */
export const scoreRadius = (score: number | null) => (score === null ? 2.25 : 1.5 + Math.max(0, Math.min(1, score)) * 2.5);

export interface ThumbModel {
  width: number;
  height: number;
  dots: (MugguDot & { x: number; y: number; r: number; n: number })[];
  /** The serpentine line through the questions asked, as one path. */
  path: string;
}

/** Lay out up to `columns` dots per row, serpentine, primary questions only; follow-ups ride on their question. */
export function thumbModel(trail: MugguDot[], columns = 6): ThumbModel {
  const primary: (MugguDot & { followups: number })[] = [];
  for (const d of trail) {
    if (d.followup && primary.length) primary[primary.length - 1]!.followups++;
    else primary.push({ ...d, followups: 0 });
  }
  const cols = Math.max(1, Math.min(columns, primary.length || 1));
  const rows = Math.max(1, Math.ceil(primary.length / cols));
  const at = (i: number) => {
    const row = Math.floor(i / cols);
    const col = row % 2 === 0 ? i % cols : cols - 1 - (i % cols);
    return { x: THUMB_PAD + col * THUMB_CELL, y: THUMB_PAD + row * THUMB_CELL };
  };
  const dots: ThumbModel["dots"] = [];
  let n = 0;
  for (const d of trail) {
    if (!d.followup || !dots.length) n++;
    const p = at(Math.max(0, n - 1));
    dots.push({ ...d, ...p, r: scoreRadius(d.score), n });
  }
  let reached = primary.length - 1;
  while (reached >= 0 && primary[reached]!.state === "skipped") reached--;
  const line = Array.from({ length: reached + 1 }, (_, i) => at(i));
  const path = line.length > 1 ? line.map((p, i) => `${i ? "L" : "M"} ${p.x} ${p.y}`).join(" ") : "";
  return { width: THUMB_PAD * 2 + (cols - 1) * THUMB_CELL, height: THUMB_PAD * 2 + (rows - 1) * THUMB_CELL, dots, path };
}

const STATE_WORDS: Record<MugguDot["state"], string> = { current: "being answered", answered: "answered, not graded yet", graded: "graded", skipped: "skipped" };

/** One line per question for the hover/focus reveal and screen readers. */
export function dotLine(d: MugguDot & { n: number }): string {
  const what = d.followup ? `Follow-up to question ${d.n}` : `Question ${d.n}`;
  const score = d.score === null ? STATE_WORDS[d.state] : `${Math.round(d.score * 100) / 10}/10`;
  return `${what}: ${d.topic || "Unknown topic"}, difficulty ${d.difficulty}, ${score}`;
}

export function thumbSummary(trail: MugguDot[]): string {
  if (!trail.length) return "No questions yet";
  const primary = trail.filter((d) => !d.followup).length;
  const follow = trail.length - primary;
  const skipped = trail.filter((d) => d.state === "skipped").length;
  const graded = trail.filter((d) => d.score !== null);
  const parts = [`${primary} question${primary === 1 ? "" : "s"}`];
  if (follow) parts.push(`${follow} follow-up${follow === 1 ? "" : "s"}`);
  if (skipped) parts.push(`${skipped} skipped`);
  if (graded.length) parts.push(`average ${(Math.round((graded.reduce((s, d) => s + d.score!, 0) / graded.length) * 100) / 10).toFixed(1)}/10 so far`);
  return parts.join(", ");
}
