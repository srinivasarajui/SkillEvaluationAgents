import type { Permission } from "../../auth/permissions";
import { QUESTION_TYPES, type QuestionType } from "../../lib/types";

/**
 * Staff assistant modes, their slots and the plain-text parsers the offline (mock) model uses.
 * Pure code: no I/O, so the scripted conversations are easy to test.
 */
export const STAFF_MODES = ["question_author", "test_builder"] as const;
export type StaffMode = (typeof STAFF_MODES)[number];

export const isStaffMode = (m: string): m is StaffMode => (STAFF_MODES as readonly string[]).includes(m);

export const MODE_LABELS: Record<StaffMode, string> = { question_author: "Question Author", test_builder: "Test Builder" };

/** The permission a mode's write tool needs (on top of agents.use). */
export const MODE_PERMISSION: Record<StaffMode, Permission> = { question_author: "questions.manage", test_builder: "tests.manage" };

/** The write tool each mode calls once the person approves. */
export const MODE_TOOL: Record<StaffMode, "start_bank_build" | "create_draft_test"> = {
  question_author: "start_bank_build",
  test_builder: "create_draft_test",
};

/** One Durable Object per staff user and mode: "<userId>:<mode>". */
export const agentName = (userId: string, mode: StaffMode) => `${userId}:${mode}`;

export function parseAgentName(name: string): { userId: string; mode: StaffMode | null } {
  const i = name.lastIndexOf(":");
  if (i <= 0) return { userId: name, mode: null };
  const mode = name.slice(i + 1);
  return { userId: name.slice(0, i), mode: isStaffMode(mode) ? mode : null };
}

// ---- Value types --------------------------------------------------------------------------------
export interface Scope {
  technologies: string[];
  concepts: string[];
  exclusions: string[];
}
export const emptyScope = (): Scope => ({ technologies: [], concepts: [], exclusions: [] });

export interface TopicChoice {
  name: string;
  subtopics: string[];
}

export type Purpose = "hiring" | "internal";
export type SourceMode = "hybrid" | "bank_only" | "ai_only";
export type ProctoringLevel = "off" | "browser" | "camera";
export type ReportVisibility = "evaluator" | "candidate_summary" | "candidate_full";

/** Everything the Test Builder collects (the create_draft_test input). */
export interface TestDraft {
  title: string;
  purpose: Purpose;
  topics: TopicChoice[];
  scope: Scope;
  duration_minutes: number;
  max_questions: number;
  start_difficulty: number;
  question_types: QuestionType[];
  followups_enabled: boolean;
  max_followups: number;
  source_mode: SourceMode;
  proctoring_level: ProctoringLevel;
  surprise_rate: number;
  report_visibility: ReportVisibility;
}

/** Everything the Question Author collects (the start_bank_build input). */
export interface BuildRequest {
  topic: string;
  subtopics: string[];
  scope: Scope;
  levels: number[];
  spread: "range" | "balanced";
  question_types: QuestionType[];
  count: number;
}

/** Defaults that follow from the purpose (DECISIONS: hiring → Browser proctoring, bank only, staff-only report). */
export function testDefaults(purpose: Purpose) {
  return {
    duration_minutes: 45,
    max_questions: 40,
    start_difficulty: 3,
    question_types: [...QUESTION_TYPES] as QuestionType[],
    followups_enabled: true,
    max_followups: 1,
    source_mode: (purpose === "hiring" ? "bank_only" : "hybrid") as SourceMode,
    proctoring_level: (purpose === "hiring" ? "browser" : "off") as ProctoringLevel,
    surprise_rate: 0.15,
    report_visibility: (purpose === "hiring" ? "evaluator" : "candidate_full") as ReportVisibility,
  };
}

/** Fill a partial draft with the purpose defaults. */
export function completeDraft(d: Partial<TestDraft> & Pick<TestDraft, "title" | "purpose" | "topics">): TestDraft {
  const base = testDefaults(d.purpose);
  const out = { ...base, scope: emptyScope(), ...stripUndefined(d) } as TestDraft;
  if (!out.followups_enabled) out.max_followups = 0;
  return out;
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

// ---- Labels -------------------------------------------------------------------------------------
export const TYPE_LABELS: Record<QuestionType, string> = {
  mcq_single: "single choice",
  mcq_multi: "multiple answers",
  text: "open text",
  coding: "coding",
  matching: "matching",
  ordering: "ordering",
};
export const PROCTORING_LABELS: Record<ProctoringLevel, string> = { off: "off", browser: "browser signals", camera: "camera and browser signals" };
export const SOURCE_LABELS: Record<SourceMode, string> = { bank_only: "question bank only", hybrid: "bank plus live AI questions", ai_only: "live AI questions only" };
export const VISIBILITY_LABELS: Record<ReportVisibility, string> = {
  evaluator: "staff only",
  candidate_summary: "the taker sees a summary",
  candidate_full: "the taker sees the full report",
};

const pct = (r: number) => `${Math.round(r * 100)}%`;
const list = (xs: string[]) => xs.join(", ");

export function describeScope(s: Scope): string {
  const parts: string[] = [];
  if (s.technologies.length) parts.push(`technologies: ${list(s.technologies)}`);
  if (s.concepts.length) parts.push(`concepts: ${list(s.concepts)}`);
  if (s.exclusions.length) parts.push(`leave out: ${list(s.exclusions)}`);
  return parts.length ? parts.join("; ") : "no extra limits";
}

export const describeTopics = (ts: TopicChoice[]) =>
  ts.map((t) => (t.subtopics.length ? `${t.name} (${list(t.subtopics)})` : t.name)).join("; ");

/** The settings block the Test Builder shows before the summary. */
export function settingsLines(d: Pick<TestDraft, Exclude<keyof TestDraft, "title" | "purpose" | "topics" | "scope">>): string[] {
  return [
    `duration: ${d.duration_minutes} minutes`,
    `max questions: ${d.max_questions}`,
    `types: ${list(d.question_types.map((t) => TYPE_LABELS[t]))}`,
    `follow-ups: ${d.followups_enabled ? `on, up to ${d.max_followups}` : "off"}`,
    `generation: ${SOURCE_LABELS[d.source_mode]}`,
    `proctoring: ${PROCTORING_LABELS[d.proctoring_level]}`,
    `surprise rate: ${pct(d.surprise_rate)}`,
    `report: ${VISIBILITY_LABELS[d.report_visibility]}`,
  ];
}

export function summarizeDraft(d: TestDraft): string {
  return [
    `**${d.title}** (${d.purpose === "hiring" ? "hiring" : "internal learning"})`,
    "",
    `- topics: ${describeTopics(d.topics)}`,
    `- scope: ${describeScope(d.scope)}`,
    ...settingsLines(d).map((l) => `- ${l}`),
  ].join("\n");
}

// ---- Build plan (Question Author) ---------------------------------------------------------------
export interface PlanCell {
  subtopic: string | null;
  type: QuestionType;
  level: number;
  count: number;
}

/** Largest-remainder apportionment of `total` over `weights`; at least one each when the total allows. */
export function apportion(total: number, weights: number[]): number[] {
  const n = weights.length;
  if (!n || total <= 0) return weights.map(() => 0);
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const quotas = weights.map((w) => (w / sum) * total);
  const out = quotas.map((q) => Math.floor(q));
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = quotas.map((q, i) => [q - Math.floor(q), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % n, left--) out[order[k]![1]]! += 1;
  // At least one per cell when the total allows: move one from the largest cell to each empty one.
  if (total >= n) {
    for (let i = 0; i < n; i++) {
      if (out[i]! > 0) continue;
      const big = out.indexOf(Math.max(...out));
      out[big]! -= 1;
      out[i] = 1;
    }
  }
  return out;
}

const BALANCED: Record<number, number> = { 1: 1, 2: 2, 3: 4, 4: 2, 5: 1 };

/** Expand a build request into cells (sub-topic × type × level) with counts. */
export function planBuild(r: Pick<BuildRequest, "subtopics" | "question_types" | "levels" | "spread" | "count">): PlanCell[] {
  const subs: (string | null)[] = r.subtopics.length ? r.subtopics : [null];
  const levels = [...new Set(r.levels)].sort((a, b) => a - b);
  const types = [...new Set(r.question_types)];
  const cells: Omit<PlanCell, "count">[] = [];
  const weights: number[] = [];
  for (const subtopic of subs)
    for (const type of types)
      for (const level of levels) {
        cells.push({ subtopic, type, level });
        weights.push(r.spread === "balanced" ? BALANCED[level] ?? 1 : 1);
      }
  const counts = apportion(r.count, weights);
  return cells.map((c, i) => ({ ...c, count: counts[i]! })).filter((c) => c.count > 0);
}

export function summarizeBuild(r: BuildRequest): string {
  const cells = planBuild(r);
  const levelText = r.spread === "balanced" ? "balanced around level 3" : `levels ${list(r.levels.map(String))}`;
  const rows = cells.map((c) => `| ${c.subtopic ?? r.topic} | ${TYPE_LABELS[c.type]} | ${c.level} | ${c.count} |`);
  return [
    `**${r.count} questions on ${r.topic}**, ${levelText}.`,
    `Scope: ${describeScope(r.scope)}.`,
    "",
    "| Sub-topic | Type | Level | Questions |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    "New questions arrive as drafts. You review them before anyone sees them.",
  ].join("\n");
}

// ---- Parsers ------------------------------------------------------------------------------------
export type Parsed<T> = { ok: true; value: T } | { ok: false; hint: string };
const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const bad = <T>(hint: string): Parsed<T> => ({ ok: false, hint });

const NONE = /^\s*(none|no|nothing|skip|n\/a|-)\s*\.?\s*$/i;

/** Split on commas, semicolons, new lines and " and ". */
export function splitList(text: string): string[] {
  return text.split(/[,;\n]|\band\b/i).map((s) => s.trim().replace(/\.$/, "")).filter(Boolean);
}

/** "React (Hooks, State management); TypeScript" → topics with sub-topics. */
export function parseTopics(text: string): Parsed<TopicChoice[]> {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === ";" || ch === "\n" || ch === ",")) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  parts.push(cur);
  const topics: TopicChoice[] = [];
  for (const raw of parts.map((p) => p.trim()).filter(Boolean)) {
    const m = /^(.*?)\s*(?:\((.*)\))?\s*\.?$/.exec(raw);
    const name = (m?.[1] ?? raw).trim();
    if (!name) continue;
    topics.push({ name, subtopics: m?.[2] ? splitList(m[2]) : [] });
  }
  if (!topics.length) return bad("Please name at least one topic.");
  if (topics.length > 20) return bad("Please choose at most 20 topics.");
  return ok(topics);
}

const SCOPE_LABEL: [RegExp, keyof Scope][] = [
  [/^(tech(nolog(y|ies))?|frameworks?|librar(y|ies)|tools?|stack)$/i, "technologies"],
  [/^(concepts?|ideas?|covers?|include|in scope)$/i, "concepts"],
  [/^(exclu(de|des|sions?)|leave out|avoid|not|out of scope|skip)$/i, "exclusions"],
];

/** "technologies: React 19; concepts: hooks; exclude: Redux", free text, or "none". */
export function parseScope(text: string): Parsed<Scope> {
  const scope = emptyScope();
  if (NONE.test(text)) return ok(scope);
  for (const seg of text.split(/[;\n]/).map((s) => s.trim()).filter(Boolean)) {
    const m = /^([a-z][a-z ]{1,20}?)\s*:\s*(.*)$/i.exec(seg);
    const key = m ? SCOPE_LABEL.find(([re]) => re.test(m[1]!.trim()))?.[1] : undefined;
    if (key) scope[key].push(...splitList(m![2]!).filter((x) => !NONE.test(x)));
    else if (!/^scope$/i.test(seg)) scope.concepts.push(...splitList(seg.replace(/^scope\s*:\s*/i, "")));
  }
  return ok(scope);
}

export function mergeScope(a: Scope, b: Scope): Scope {
  const u = (x: string[], y: string[]) => [...new Set([...x, ...y])];
  return { technologies: u(a.technologies, b.technologies), concepts: u(a.concepts, b.concepts), exclusions: u(a.exclusions, b.exclusions) };
}

export function parseLevels(text: string): Parsed<{ levels: number[]; spread: "range" | "balanced" }> {
  if (/balanced/i.test(text)) return ok({ levels: [1, 2, 3, 4, 5], spread: "balanced" });
  if (/\ball\b/i.test(text)) return ok({ levels: [1, 2, 3, 4, 5], spread: "range" });
  const range = /([1-5])\s*(?:-|–|to)\s*([1-5])/.exec(text);
  if (range) {
    const [a, b] = [Number(range[1]), Number(range[2])].sort((x, y) => x - y) as [number, number];
    return ok({ levels: Array.from({ length: b - a + 1 }, (_, i) => a + i), spread: "range" });
  }
  const nums = [...new Set((text.match(/\b[1-5]\b/g) ?? []).map(Number))].sort((a, b) => a - b);
  if (nums.length) return ok({ levels: nums, spread: "range" });
  return bad("Please give levels from 1 to 5, for example 2-4.");
}

const TYPE_PATTERNS: [RegExp, QuestionType][] = [
  [/mcq_single|single[- ]?(choice|answer)|\bmcqs?\b(?!_)|multiple[- ]choice/i, "mcq_single"],
  [/mcq_multi|multi(ple)?[- ]?(answers?|select(ion)?)|several answers/i, "mcq_multi"],
  [/\btext\b|open|written|short answer|essay/i, "text"],
  [/\bcod(e|ing)\b|programming/i, "coding"],
  [/match/i, "matching"],
  [/order/i, "ordering"],
];

export function parseTypes(text: string): Parsed<QuestionType[]> {
  if (/\ball\b/i.test(text)) return ok([...QUESTION_TYPES]);
  const found = TYPE_PATTERNS.filter(([re]) => re.test(text)).map(([, t]) => t);
  return found.length ? ok(found) : bad("Please choose from: single choice, multiple answers, open text, coding, matching, ordering.");
}

const firstInt = (text: string) => {
  const m = /\d+/.exec(text);
  return m ? Number(m[0]) : null;
};

export function parseCount(text: string, max = 200): Parsed<number> {
  const n = firstInt(text);
  if (n === null || n < 1) return bad("Please give the number of questions, for example 12.");
  if (n > max) return bad(`A build can make at most ${max} questions.`);
  return ok(n);
}

export function parsePurpose(text: string): Parsed<Purpose> {
  if (/hir|candidate|recruit|interview/i.test(text)) return ok("hiring");
  if (/internal|learn|employee|team|training|upskill/i.test(text)) return ok("internal");
  return bad('Please say "hiring" or "internal".');
}

export function parseDuration(text: string): Parsed<number> {
  const n = firstInt(text);
  if (n === null) return bad("Please give the time in minutes, for example 45.");
  const minutes = /hour|\bh\b|hr/i.test(text) && n <= 5 ? n * 60 : n;
  if (minutes < 5 || minutes > 300) return bad("The time must be between 5 and 300 minutes.");
  return ok(minutes);
}

export function parseMaxQuestions(text: string): Parsed<number> {
  const n = firstInt(text);
  if (n === null || n < 1 || n > 200) return bad("Max questions must be between 1 and 200.");
  return ok(n);
}

export function parseFollowups(text: string): Parsed<{ followups_enabled: boolean; max_followups: number }> {
  if (/^\s*(no|off|none|false|0)\b/i.test(text)) return ok({ followups_enabled: false, max_followups: 0 });
  const n = firstInt(text);
  if (n !== null && (n < 0 || n > 3)) return bad("Follow-ups can be off, or up to 3 per question.");
  return ok({ followups_enabled: n !== 0, max_followups: n ?? 1 });
}

export function parseSourceMode(text: string): Parsed<SourceMode> {
  if (/bank/i.test(text) && !/plus|hybrid|mix|and/i.test(text)) return ok("bank_only");
  if (/hybrid|mix|plus|both/i.test(text)) return ok("hybrid");
  if (/ai[ _-]?only|live|generated/i.test(text)) return ok("ai_only");
  return bad('Please say "bank only", "hybrid" or "AI only".');
}

export function parseProctoring(text: string): Parsed<ProctoringLevel> {
  if (/camera|webcam|video/i.test(text)) return ok("camera");
  if (/browser|tab|signals/i.test(text)) return ok("browser");
  if (/off|none|no\b/i.test(text)) return ok("off");
  return bad('Please say "off", "browser" or "camera".');
}

export function parseSurprise(text: string): Parsed<number> {
  if (/^\s*(none|off|no)\b/i.test(text)) return ok(0);
  const m = /(\d+(?:\.\d+)?)\s*(%)?/.exec(text);
  if (!m) return bad("Please give a rate from 0% to 20%.");
  let r = Number(m[1]);
  if (m[2] || r > 1) r = r / 100;
  if (r < 0 || r > 0.2) return bad("The surprise rate must be between 0% and 20%.");
  return ok(Math.round(r * 100) / 100);
}

export function parseVisibility(text: string): Parsed<ReportVisibility> {
  if (/summary/i.test(text)) return ok("candidate_summary");
  if (/full|everything|whole/i.test(text)) return ok("candidate_full");
  if (/staff|evaluator|only|hidden|private/i.test(text)) return ok("evaluator");
  return bad('Please say "staff only", "summary" or "full".');
}

export function parseStartDifficulty(text: string): Parsed<number> {
  if (/junior/i.test(text)) return ok(2);
  if (/senior/i.test(text)) return ok(4);
  if (/mid/i.test(text)) return ok(3);
  const n = firstInt(text);
  return n !== null && n >= 1 && n <= 5 ? ok(n) : bad("The start level must be 1 to 5.");
}

/** "key: value" keys people can use to set or change a field, normalised (lower case, no spaces). */
export const FIELD_ALIASES: Record<string, string> = {
  title: "title", name: "title",
  purpose: "purpose",
  topics: "topics", topic: "topic",
  subtopics: "subtopics", subtopic: "subtopics",
  scope: "scope", technologies: "scope", technology: "scope", tech: "scope", concepts: "scope", exclude: "scope", exclusions: "scope", leaveout: "scope", avoid: "scope",
  duration: "duration_minutes", time: "duration_minutes", minutes: "duration_minutes",
  maxquestions: "max_questions", questions: "max_questions",
  types: "question_types", questiontypes: "question_types", type: "question_types",
  followups: "followups", followup: "followups",
  generation: "source_mode", generationmode: "source_mode", source: "source_mode", sourcemode: "source_mode",
  proctoring: "proctoring_level", proctoringlevel: "proctoring_level",
  surprise: "surprise_rate", surpriserate: "surprise_rate", surprises: "surprise_rate",
  report: "report_visibility", reportvisibility: "report_visibility", visibility: "report_visibility",
  startdifficulty: "start_difficulty", startlevel: "start_difficulty", seniority: "start_difficulty",
  levels: "levels", level: "levels", difficulty: "levels",
  count: "count", total: "count", howmany: "count",
};

/** Lines of the form "key: value" whose key is a known field. */
export function keyLines(text: string): { field: string; key: string; value: string; line: string }[] | null {
  const lines = text.split("\n").map((l) => l.trim().replace(/^[-*]\s*/, "")).filter(Boolean);
  const out: { field: string; key: string; value: string; line: string }[] = [];
  for (const line of lines) {
    const m = /^([a-z][a-z \-_]{0,30}?)\s*[:=]\s*(.+)$/i.exec(line);
    const key = m?.[1]!.toLowerCase().replace(/[\s\-_]/g, "");
    const field = key ? FIELD_ALIASES[key] : undefined;
    if (!m || !field) return null;
    out.push({ field, key: key!, value: m[2]!.trim(), line });
  }
  return out.length ? out : null;
}
