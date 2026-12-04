import type { QuestionType } from "@/lib/format";

/** Pure helpers for the bank pages: labels, the build form → request, progress, and the coverage grid. */

export const LEVELS = [1, 2, 3, 4, 5] as const;
export const MAX_BUILD = 200;

export const LEVEL_LABELS: Record<number, string> = {
  1: "1 · Fundamentals",
  2: "2 · Easy",
  3: "3 · Intermediate",
  4: "4 · Hard",
  5: "5 · Expert",
};

export const TARGET_LABELS: Record<string, string> = {
  test: "A whole test",
  topic: "A topic",
  subtopic: "A sub-topic",
  type: "One question type",
};

export const SPREAD_LABELS: Record<string, string> = {
  range: "A range of levels",
  explicit: "Exact counts per level",
  balanced: "Balanced around a level",
  gaps: "Fill gaps in coverage",
};

export const BUILD_STATUS: Record<string, { label: string; tone: string }> = {
  queued: { label: "Waiting to start", tone: "outline" },
  running: { label: "Running", tone: "in_progress" },
  completed: { label: "Done", tone: "evaluated" },
  cancelled: { label: "Cancelled", tone: "revoked" },
  failed: { label: "Did not finish", tone: "failed" },
};

/** Plain words for the flags a draft can carry. */
export const FLAG_LABELS: Record<string, string> = {
  level_mismatch: "Level may be off",
  blind_solve_failed: "Solver picked another answer",
  key_disputed: "Answer key questioned",
  near_duplicate: "Similar to another question",
  duplicate: "Very close to another question",
  scope_fail: "May be out of scope",
  invalid: "Needs fixing",
  key_review: "Key under review",
};

export const REJECT_REASON_LABELS: Record<string, string> = {
  invalid: "Did not pass the format checks",
  duplicate: "Too close to an existing question",
  out_of_scope: "Out of scope",
  generation_failed: "The AI could not write it",
  other: "Other",
};

export const PROPOSAL_LABELS: Record<string, string> = {
  fill_gap: "Fill coverage gaps",
  relabel: "Change the level",
  rotate_out: "Rest for a while",
  retire: "Retire",
  merge_duplicate: "Retire a duplicate",
  out_of_scope: "Retire: out of scope",
  refresh: "Refresh",
  review_key: "Check the answer key",
};

export const flagLabel = (f: string) => FLAG_LABELS[f] ?? f.replace(/_/g, " ");

export interface BuildFormValues {
  target: "test" | "topic" | "subtopic" | "type";
  test_id: string;
  topic_id: string;
  subtopic_id: string;
  type: QuestionType | "";
  types: QuestionType[];
  count: number;
  spread: "range" | "explicit" | "balanced" | "gaps";
  min: number;
  max: number;
  counts: number[];
  center: number;
  notes: string;
}

export const defaultBuildValues = (over: Partial<BuildFormValues> = {}): BuildFormValues => ({
  target: "topic",
  test_id: "",
  topic_id: "",
  subtopic_id: "",
  type: "",
  types: ["mcq_single", "text"],
  count: 10,
  spread: "range",
  min: 1,
  max: 5,
  counts: [0, 2, 3, 2, 0],
  center: 3,
  notes: "",
  ...over,
});

export type Spread =
  | { mode: "range"; min: number; max: number }
  | { mode: "explicit"; counts: number[] }
  | { mode: "balanced"; center?: number }
  | { mode: "gaps"; cells?: { topic_id: string; subtopic_id?: string | null; difficulty?: number; type?: QuestionType }[] };

export interface BuildRequestBody {
  target: BuildFormValues["target"];
  test_id?: string;
  topic_id?: string;
  subtopic_id?: string;
  type?: QuestionType;
  types?: QuestionType[];
  count?: number;
  spread: Spread;
  notes?: string;
}

/** Problems with the form, by field (empty when it can be sent). */
export function buildFormErrors(v: BuildFormValues): Partial<Record<keyof BuildFormValues, string>> {
  const e: Partial<Record<keyof BuildFormValues, string>> = {};
  if (v.target === "test" && !v.test_id) e.test_id = "Choose a test";
  if (v.target === "topic" && !v.topic_id) e.topic_id = "Choose a topic";
  if (v.target === "subtopic" && !v.subtopic_id) e.subtopic_id = v.topic_id ? "Choose a sub-topic" : "Choose a topic, then a sub-topic";
  if (v.target === "type") {
    if (!v.type) e.type = "Choose a question type";
    if (!v.test_id && !v.topic_id) e.test_id = "Choose a test or a topic";
  }
  if (v.target !== "test" && v.target !== "type" && v.types.length === 0) e.types = "Choose at least one type";
  if (v.spread === "explicit") {
    const sum = v.counts.reduce((a, b) => a + (Number(b) || 0), 0);
    if (sum < 1) e.counts = "Ask for at least one question";
    else if (sum > MAX_BUILD) e.counts = `One build makes at most ${MAX_BUILD} questions`;
  } else if (v.spread !== "gaps" && (!Number.isInteger(v.count) || v.count < 1 || v.count > MAX_BUILD)) {
    e.count = `Choose 1 to ${MAX_BUILD}`;
  }
  if (v.spread === "range" && v.min > v.max) e.min = "The lowest level must not be above the highest";
  return e;
}

/** Form values → request body for POST /api/admin/bank/builds (and its preview). */
export function toBuildRequest(v: BuildFormValues): BuildRequestBody {
  const spread: Spread =
    v.spread === "range" ? { mode: "range", min: v.min, max: v.max }
    : v.spread === "explicit" ? { mode: "explicit", counts: v.counts.map((n) => Math.max(0, Math.floor(Number(n) || 0))) }
    : v.spread === "balanced" ? { mode: "balanced", center: v.center }
    : { mode: "gaps" };
  const body: BuildRequestBody = { target: v.target, spread };
  if (v.test_id && (v.target === "test" || v.target === "type")) body.test_id = v.test_id;
  if (v.topic_id && (v.target === "topic" || (v.target === "type" && !v.test_id))) body.topic_id = v.topic_id;
  if (v.target === "subtopic") body.subtopic_id = v.subtopic_id;
  if (v.target === "type" && v.type) body.type = v.type;
  if ((v.target === "topic" || v.target === "subtopic") && v.types.length) body.types = v.types;
  if (v.target === "test" && v.types.length) body.types = v.types;
  if (v.spread !== "explicit" && v.spread !== "gaps") body.count = v.count;
  if (v.notes.trim()) body.notes = v.notes.trim();
  return body;
}

/** "Levels 1–5", "2×L2, 3×L3", "Balanced around 3", "Coverage gaps". */
export function describeSpread(s: Spread): string {
  switch (s.mode) {
    case "range":
      return s.min === s.max ? `Level ${s.min}` : `Levels ${s.min}–${s.max}`;
    case "explicit":
      return s.counts.map((n, i) => (n ? `${n}×L${i + 1}` : "")).filter(Boolean).join(", ") || "No questions";
    case "balanced":
      return `Balanced around level ${s.center ?? 3}`;
    case "gaps":
      return "Coverage gaps";
  }
}

/** Progress 0–100 from the build counters (batches done of all batches). */
export function buildProgress(b: { status: string; batches: number; batches_done: number }): number {
  if (b.status === "completed") return 100;
  if (!b.batches) return 0;
  return Math.min(100, Math.round((b.batches_done / b.batches) * 100));
}

export const isActiveBuild = (status: string) => status === "queued" || status === "running";

/** "12 made · 2 to check · 1 not kept" */
export function buildOutcome(b: { made: number; flagged: number; rejected: number; total: number }): string {
  const parts = [`${b.made} of ${b.total} made`];
  if (b.flagged) parts.push(`${b.flagged} to check`);
  if (b.rejected) parts.push(`${b.rejected} not kept`);
  return parts.join(" · ");
}

export interface CoverageCellLike {
  topic_id: string;
  subtopic_id: string | null;
  type: string;
  difficulty: number;
  active: number;
  draft: number;
  target: number;
  gap: number;
  resting: number;
  exposures_90d: number;
  flagged: number;
  proposals: number;
}

export interface GridCell {
  active: number;
  draft: number;
  target: number;
  gap: number;
  resting: number;
  exposures_90d: number;
  flagged: number;
  proposals: number;
}

/** Coverage cells → one grid row per topic/sub-topic, one cell per level, summed over the chosen types. */
export function coverageGrid(rows: { topic_id: string; subtopic_id: string | null }[], cells: CoverageCellLike[], type: string | "all"): GridCell[][] {
  const zero = (): GridCell => ({ active: 0, draft: 0, target: 0, gap: 0, resting: 0, exposures_90d: 0, flagged: 0, proposals: 0 });
  const index = new Map(rows.map((r, i) => [`${r.topic_id}|${r.subtopic_id ?? ""}`, i]));
  const grid = rows.map(() => LEVELS.map(zero));
  for (const c of cells) {
    if (type !== "all" && c.type !== type) continue;
    const i = index.get(`${c.topic_id}|${c.subtopic_id ?? ""}`);
    if (i === undefined || c.difficulty < 1 || c.difficulty > 5) continue;
    const g = grid[i]![c.difficulty - 1]!;
    for (const k of Object.keys(g) as (keyof GridCell)[]) g[k] += c[k];
  }
  return grid;
}

/** How full a cell is, for its shade: "empty" (nothing), "thin" (below target), "full". */
export function cellState(c: GridCell): "empty" | "thin" | "full" {
  if (c.active + c.draft === 0) return "empty";
  return c.gap > 0 ? "thin" : "full";
}

/** Accessible description of one grid cell. */
export function describeCell(c: GridCell, where: string, level: number): string {
  const parts = [`${where}, level ${level}: ${c.active} active of ${c.target} wanted`];
  if (c.draft) parts.push(`${c.draft} draft${c.draft === 1 ? "" : "s"}`);
  if (c.gap) parts.push(`${c.gap} missing`);
  if (c.resting) parts.push(`${c.resting} resting`);
  if (c.flagged) parts.push(`${c.flagged} flagged`);
  return parts.join(", ");
}

/** One line of evidence for a Steward proposal. */
export function proposalEvidence(kind: string, evidence: Record<string, unknown>, payload: Record<string, unknown>): string {
  const n = (x: unknown) => (typeof x === "number" ? (Math.round(x * 100) / 100).toString() : String(x ?? "–"));
  switch (kind) {
    case "relabel":
      return `Labelled level ${n(payload.from)}, but ${n(evidence.n)} answers suggest level ${n(evidence.observed)} (± ${n(evidence.se)}). Proposed: level ${n(payload.to)}.`;
    case "rotate_out":
      return `Seen ${n(evidence.exposures_90d)} times in 90 days; over the cap in ${n(evidence.cohorts_over_cap)} cohorts. Rest it for ${n(payload.rest_days)} days.`;
    case "retire":
      return `Answers do not fit the model well (infit ${n(evidence.infit)}, outfit ${n(evidence.outfit)}, ${n(evidence.n)} answers).`;
    case "merge_duplicate":
      return `${Math.round(Number(evidence.similarity ?? 0) * 100)}% the same as another question. Keep the other one.`;
    case "out_of_scope":
      return "The scope check failed for this question.";
    case "review_key":
      return "An independent solver did not agree with the answer key.";
    case "fill_gap":
      return `${n(payload.gap)} questions missing for ${String(evidence.test ?? "this test")} (${n(evidence.active)} active of ${n(evidence.target)} wanted).`;
    default:
      return "";
  }
}
