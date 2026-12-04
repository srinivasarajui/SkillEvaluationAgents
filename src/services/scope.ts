import type { Env } from "../env";
import { generateQuestionsWithSelfCheck, type GeneratedQuestion, type GenerateSpec } from "../agents/generator";
import { judgeScope, type JudgeResult } from "../agents/scopeJudge";
import { rowToBody, type QuestionBody } from "../lib/questions";
import type { QuestionRow, TestRow, TopicRow } from "../lib/types";
import { nowIso, parseJson } from "../lib/util";
import { SEED_TERMS, type TermDetect, type TermKind, type TermRelation } from "./scopeVocab";

/**
 * Scope model and enforcement (FR-42..48, ARCHITECTURE §6).
 *
 *  - Vocabulary: scope_terms (seeded from scopeVocab.ts), with built-ins, implied terms and ecosystem libraries.
 *  - Scope items: chips on a topic, a sub-topic (a topics row) or a test. A test inherits its topics' scope and can
 *    only narrow it (pin versions, add exclusions; dropping an include is an exclusion).
 *  - Effective scope: includes + built-ins + implied − excludes. Exclusions always win.
 *    A topic with no include chips infers them from its name (and, without any chips, its description), so a
 *    topic called "React" is scoped to React even before anyone adds chips. A scope with no includes at all is
 *    "open": only exclusions are enforced.
 *  - Enforcement: prompts render the scope (renderScope), a code named-entity check (codeCheck), the LLM Scope
 *    Judge for what code cannot decide (scopeCheck), the selection filter on question_terms (bankScopeFilter),
 *    and the report text check (reportScope).
 */

// ---- Vocabulary -----------------------------------------------------------------------------------
export interface TermRow {
  id: string;
  kind: TermKind;
  name: string;
  aliases_json: string;
  versions_json: string;
  parent_id: string | null;
  relation: TermRelation | null;
  implies_json: string;
  detect: TermDetect;
  description: string;
  status: "active" | "draft";
}

export interface Term {
  id: string;
  kind: TermKind;
  name: string;
  /** Text aliases (matched in prose and code). */
  aliases: string[];
  /** Package / import names ("pkg:" aliases without the prefix); a trailing "*" matches a prefix. */
  packages: string[];
  versions: string[];
  parent: string | null;
  relation: TermRelation | null;
  implies: string[];
  detect: TermDetect;
  description: string;
  status: "active" | "draft";
}

interface Matcher {
  termId: string;
  re: RegExp;
}

export interface Vocabulary {
  terms: Map<string, Term>;
  /** parent id → children */
  children: Map<string, Term[]>;
  matchers: Matcher[];
  packages: { base: string; prefix: boolean; termId: string }[];
  /** lower-cased name or alias → term id (for resolving names the author or the admin typed). */
  lookup: Map<string, string>;
}

export function rowToTerm(r: TermRow): Term {
  const all = parseJson<string[]>(r.aliases_json, []);
  return {
    id: r.id, kind: r.kind, name: r.name,
    aliases: all.filter((a) => !a.startsWith("pkg:")),
    packages: all.filter((a) => a.startsWith("pkg:")).map((a) => a.slice(4)),
    versions: parseJson<string[]>(r.versions_json, []),
    parent: r.parent_id, relation: r.relation,
    implies: parseJson<string[]>(r.implies_json, []),
    detect: r.detect ?? "all", description: r.description, status: r.status,
  };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Word-boundary regex for one name or alias. Single capitalised words ("React", "Express") and acronyms ("SQL")
 * match case-sensitively, so the verb "react" or the word "express" never counts; everything else ignores case.
 */
export function patternFor(p: string): RegExp {
  const caseSensitive = /^[A-Z][a-z]+$/.test(p) || (/^[A-Z0-9]+$/.test(p) && /[A-Z]/.test(p));
  const left = /^[\w$]/.test(p) ? "(?<![\\w$@./-])" : "";
  const plural = /[A-Za-z]$/.test(p) ? "(?:e?s)?" : "";
  const right = /[\w$]$/.test(p) ? "(?![\\w$-])" : "";
  return new RegExp(`${left}${escapeRe(p)}${plural}${right}`, caseSensitive ? "g" : "gi");
}

export function buildVocabulary(terms: Term[]): Vocabulary {
  const map = new Map(terms.map((t) => [t.id, t]));
  const children = new Map<string, Term[]>();
  const matchers: Matcher[] = [];
  const packages: Vocabulary["packages"] = [];
  const lookup = new Map<string, string>();
  for (const t of terms) {
    if (t.parent && map.has(t.parent)) children.set(t.parent, [...(children.get(t.parent) ?? []), t]);
    const pats = t.detect === "none" ? [] : t.detect === "aliases" ? t.aliases : [t.name, ...t.aliases];
    for (const p of new Set(pats)) if (p.trim().length >= 2) matchers.push({ termId: t.id, re: patternFor(p) });
    for (const p of t.packages) {
      const prefix = p.endsWith("*");
      packages.push({ base: (prefix ? p.slice(0, -1) : p).toLowerCase(), prefix, termId: t.id });
    }
    for (const n of [t.name, ...t.aliases]) if (!lookup.has(n.toLowerCase())) lookup.set(n.toLowerCase(), t.id);
  }
  // Names win over aliases when the same text is both.
  for (const t of terms) lookup.set(t.name.toLowerCase(), t.id);
  return { terms: map, children, matchers, packages, lookup };
}

const SEED_IDS = SEED_TERMS.map((t) => t.id);

/** Insert the seed vocabulary if any seed term is missing. Idempotent; custom terms are left alone. */
export async function ensureVocabulary(db: D1Database): Promise<void> {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM scope_terms WHERE id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(SEED_IDS)).first<{ n: number }>();
  if ((row?.n ?? 0) >= SEED_TERMS.length) return;
  const stmts = SEED_TERMS.map((t) =>
    db.prepare(
      `INSERT OR IGNORE INTO scope_terms (id, kind, name, aliases_json, versions_json, parent_id, relation, implies_json, detect, description, status)
       VALUES (?, ?, ?, ?, ?, (SELECT id FROM scope_terms WHERE id = ?), ?, ?, ?, ?, 'active')`,
    ).bind(t.id, t.kind, t.name, JSON.stringify([...t.aliases]), JSON.stringify(t.versions), t.parent, t.parent ? t.relation : null,
      JSON.stringify(t.implies), t.detect, t.description),
  );
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
}

export async function loadVocabulary(db: D1Database): Promise<Vocabulary> {
  await ensureVocabulary(db);
  const { results } = await db.prepare("SELECT * FROM scope_terms ORDER BY name").all<TermRow>();
  return buildVocabulary(results.map(rowToTerm));
}

/** Resolve a name or alias the author or admin typed to a term id. */
export function lookupTerm(vocab: Vocabulary, name: string): string | null {
  const n = name.trim().toLowerCase();
  return vocab.lookup.get(n) ?? vocab.lookup.get(n.replace(/\s+\d+(\.\d+)*$/, "")) ?? null;
}

// ---- Named-entity detection -----------------------------------------------------------------------
export interface Field {
  where: string;
  text: string;
}

export interface Mention {
  termId: string;
  where: string;
  match: string;
  via: "text" | "import";
}

export interface Detection {
  mentions: Mention[];
  unknownPackages: { where: string; spec: string }[];
  /** Library-like names (x.js, @scope/pkg) the vocabulary does not know. */
  unknownNames: { where: string; name: string }[];
}

const JS_IMPORTS = [
  /\bimport\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?['"]([^'"\n]+)['"]/g,
  /\bexport\s+[^'"`;]*?\s+from\s+['"]([^'"\n]+)['"]/g,
  /\brequire\(\s*['"]([^'"\n]+)['"]\s*\)/g,
  /\bimport\(\s*['"]([^'"\n]+)['"]\s*\)/g,
];
const PY_FROM = /^[ \t]*from\s+([A-Za-z_][\w.]*)\s+import\b/gm;
const PY_IMPORT = /^[ \t]*import\s+([A-Za-z_][\w.]*(?:\s*,\s*[A-Za-z_][\w.]*)*)(?:\s+as\s+\w+)?[ \t]*$/gm;
const JAVA_IMPORT = /^[ \t]*import\s+(?:static\s+)?([A-Za-z_][\w.]*(?:\.\*)?)\s*;/gm;

export function importSpecifiers(text: string): string[] {
  const out: string[] = [];
  for (const re of JS_IMPORTS) for (const m of text.matchAll(re)) out.push(m[1]!);
  for (const m of text.matchAll(PY_FROM)) out.push(m[1]!);
  for (const m of text.matchAll(PY_IMPORT)) out.push(...m[1]!.split(",").map((s) => s.trim()));
  for (const m of text.matchAll(JAVA_IMPORT)) out.push(m[1]!);
  return out.filter((s) => s && !s.startsWith(".") && !s.startsWith("/"));
}

/** Map an import specifier to a term: exact package, its npm root (@scope/pkg or pkg) or Python root, or a prefix. */
export function resolvePackage(vocab: Vocabulary, spec: string): string | null {
  const s = spec.toLowerCase();
  const parts = s.split("/");
  const npmRoot = s.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
  const pyRoot = s.split(".")[0]!;
  let best: { len: number; termId: string } | null = null;
  for (const p of vocab.packages) {
    const hit = p.prefix ? s.startsWith(p.base) : p.base === s || p.base === npmRoot || (!s.includes("/") && p.base === pyRoot);
    if (hit && (!best || p.base.length > best.len)) best = { len: p.base.length, termId: p.termId };
  }
  return best?.termId ?? null;
}

/** Library-like names: "Valtio.js" (capitalised, so file names such as index.js never count) and "@scope/pkg". */
const UNKNOWN_NAME = [/(?<![\w$@./-])([A-Z][\w-]*\.js)(?![\w$-])/g, /(?<![\w$@./-])(@[a-z0-9][\w-]*\/[a-z0-9][\w.-]*)/g];

export function detectMentions(vocab: Vocabulary, fields: Field[]): Detection {
  const mentions: Mention[] = [];
  const unknownPackages: Detection["unknownPackages"] = [];
  const unknownNames: Detection["unknownNames"] = [];
  for (const f of fields) {
    if (!f.text) continue;
    // Text matches; a match inside a longer match of another term is dropped ("Redux" inside "Redux Toolkit").
    const hits: { start: number; end: number; termId: string; match: string }[] = [];
    for (const m of vocab.matchers) {
      m.re.lastIndex = 0;
      for (const x of f.text.matchAll(m.re)) hits.push({ start: x.index!, end: x.index! + x[0].length, termId: m.termId, match: x[0] });
    }
    hits.sort((a, b) => b.end - b.start - (a.end - a.start));
    const kept: typeof hits = [];
    for (const h of hits) {
      if (kept.some((k) => k.termId !== h.termId && k.start <= h.start && k.end >= h.end && k.end - k.start > h.end - h.start)) continue;
      kept.push(h);
    }
    for (const k of kept) mentions.push({ termId: k.termId, where: f.where, match: k.match, via: "text" });
    for (const spec of importSpecifiers(f.text)) {
      const termId = resolvePackage(vocab, spec);
      if (termId) mentions.push({ termId, where: f.where, match: spec, via: "import" });
      else unknownPackages.push({ where: f.where, spec });
    }
    for (const re of UNKNOWN_NAME) {
      for (const x of f.text.matchAll(re)) {
        const name = x[1]!;
        if (lookupTerm(vocab, name) || resolvePackage(vocab, name) || kept.some((k) => k.match.toLowerCase() === name.toLowerCase())) continue;
        if (!unknownNames.some((u) => u.name === name)) unknownNames.push({ where: f.where, name });
      }
    }
  }
  return { mentions, unknownPackages, unknownNames };
}

/** Every text part of a bank question: prompt, options, pairs, items, code, key, rubric and reference answer. */
export function questionFields(q: QuestionBody): Field[] {
  const f: Field[] = [{ where: "prompt", text: q.prompt }];
  switch (q.type) {
    case "mcq_single":
    case "mcq_multi":
      q.options.forEach((o, i) => f.push({ where: `options[${i}]`, text: o }));
      f.push({ where: "explanation", text: q.explanation ?? "" });
      break;
    case "matching":
      q.left.forEach((o, i) => f.push({ where: `left[${i}]`, text: o }));
      q.right.forEach((o, i) => f.push({ where: `right[${i}]`, text: o }));
      break;
    case "ordering":
      q.items.forEach((o, i) => f.push({ where: `items[${i}]`, text: o }));
      break;
    case "text":
      f.push({ where: "rubric", text: q.rubric }, { where: "reference_answer", text: q.reference_answer });
      break;
    case "coding":
      f.push({ where: "starter_code", text: q.starter_code ?? "" }, { where: "rubric", text: q.rubric }, { where: "reference_answer", text: q.reference_answer });
      break;
  }
  return f;
}

/** The item as labelled text, for the Scope Judge. */
export function questionText(q: QuestionBody): string {
  return questionFields(q).filter((f) => f.text).map((f) => `${f.where.toUpperCase()}: ${f.text}`).join("\n");
}

// ---- Scope items and effective scope --------------------------------------------------------------
export type ScopeMode = "include" | "exclude";

export interface ScopeItemInput {
  term_id: string;
  version?: string | null;
  mode: ScopeMode;
  note?: string;
}

export interface ScopeItem extends ScopeItemInput {
  name: string;
  kind: TermKind;
  /** Where the item comes from: an explicit chip, or inferred from a topic name/description. */
  source: "chip" | "inferred";
  owner_kind?: "topic" | "test" | "test_topic";
  owner_id?: string;
}

export interface NamedTerm {
  id: string;
  name: string;
  kind: TermKind;
  version?: string | null;
}

export interface EffectiveScope {
  /** No includes at all: only exclusions are enforced. */
  open: boolean;
  includes: NamedTerm[];
  builtins: NamedTerm[];
  implied: NamedTerm[];
  excludes: NamedTerm[];
  /** Ecosystem libraries of included terms that are not named (for the prompt: "do not use"). */
  not_named: NamedTerm[];
  /** Allowed term ids (closed scope). */
  allowed: string[];
  /** Excluded term ids (exclusions and their built-ins). */
  excluded: string[];
}

const NEGATION = /\b(no|not|without|except|excluding|exclude|avoid|never|nor)\b[^.;:!?]{0,30}$/i;

/** Terms named in a topic's name and description. A negated mention ("no Redux") becomes an exclusion. */
export function inferItems(vocab: Vocabulary, texts: { text: string; description: boolean }[]): ScopeItem[] {
  const out = new Map<string, ScopeItem>();
  for (const t of texts) {
    if (!t.text) continue;
    for (const m of vocab.matchers) {
      m.re.lastIndex = 0;
      for (const x of t.text.matchAll(m.re)) {
        const term = vocab.terms.get(m.termId)!;
        const negated = t.description && NEGATION.test(t.text.slice(Math.max(0, x.index! - 40), x.index!));
        const prev = out.get(term.id);
        if (prev && (prev.mode === "exclude" || !negated)) continue;
        out.set(term.id, { term_id: term.id, name: term.name, kind: term.kind, mode: negated ? "exclude" : "include", version: null, source: "inferred" });
      }
    }
  }
  return [...out.values()];
}

function named(vocab: Vocabulary, id: string, version?: string | null): NamedTerm {
  const t = vocab.terms.get(id);
  return { id, name: t?.name ?? id, kind: t?.kind ?? "concept", ...(version ? { version } : {}) };
}

/** Built-in descendants of a term (recursive). */
function builtinsOf(vocab: Vocabulary, id: string, acc = new Set<string>()): Set<string> {
  for (const c of vocab.children.get(id) ?? []) {
    if (c.relation === "builtin" && !acc.has(c.id)) {
      acc.add(c.id);
      builtinsOf(vocab, c.id, acc);
    }
  }
  return acc;
}

/**
 * Resolve the effective scope from inherited items (topic + sub-topics) and narrowing items (test).
 * Narrowing: an include pins the version of an inherited include (other includes are ignored here and rejected
 * on save); an exclude adds an exclusion.
 */
export function resolveScope(vocab: Vocabulary, inherited: ScopeItemInput[], narrowing: ScopeItemInput[] = []): EffectiveScope {
  const includes = new Map<string, string | null>();
  const excludes = new Set<string>();
  for (const i of inherited) {
    if (!vocab.terms.has(i.term_id)) continue;
    if (i.mode === "exclude") excludes.add(i.term_id);
    else includes.set(i.term_id, i.version || includes.get(i.term_id) || null);
  }
  for (const i of narrowing) {
    if (!vocab.terms.has(i.term_id)) continue;
    if (i.mode === "exclude") excludes.add(i.term_id);
    else if (includes.has(i.term_id) && i.version) includes.set(i.term_id, i.version);
  }
  const excluded = new Set<string>();
  for (const id of excludes) {
    excluded.add(id);
    for (const b of builtinsOf(vocab, id)) excluded.add(b);
  }
  const builtins = new Set<string>();
  const implied = new Set<string>();
  const visit = (id: string, viaImplies: boolean, seen: Set<string>) => {
    if (seen.has(id)) return;
    seen.add(id);
    if (viaImplies && !includes.has(id)) implied.add(id);
    for (const b of builtinsOf(vocab, id)) if (!includes.has(b)) builtins.add(b);
    for (const i of vocab.terms.get(id)?.implies ?? []) if (vocab.terms.has(i)) visit(i, true, seen);
  };
  const seen = new Set<string>();
  for (const id of includes.keys()) visit(id, false, seen);
  for (const id of implied) for (const b of builtinsOf(vocab, id)) if (!includes.has(b) && !implied.has(b)) builtins.add(b);

  const allowed = new Set([...includes.keys(), ...builtins, ...implied].filter((id) => !excluded.has(id)));
  const notNamed: NamedTerm[] = [];
  for (const id of [...includes.keys(), ...implied]) {
    for (const c of vocab.children.get(id) ?? []) {
      if (c.relation === "ecosystem" && !allowed.has(c.id) && !excluded.has(c.id)) notNamed.push(named(vocab, c.id));
    }
  }
  return {
    open: includes.size === 0,
    includes: [...includes].filter(([id]) => !excluded.has(id)).map(([id, v]) => named(vocab, id, v)),
    builtins: [...builtins].filter((id) => !excluded.has(id)).map((id) => named(vocab, id)),
    implied: [...implied].filter((id) => !excluded.has(id)).map((id) => named(vocab, id)),
    excludes: [...excludes].map((id) => named(vocab, id)),
    not_named: notNamed,
    allowed: [...allowed].sort(),
    excluded: [...excluded].sort(),
  };
}

/** Merge several effective scopes (a test's topics) into one, for reports. */
export function unionScopes(scopes: EffectiveScope[]): EffectiveScope {
  const by = <K extends keyof EffectiveScope>(k: K) => {
    const m = new Map<string, NamedTerm>();
    for (const s of scopes) for (const t of s[k] as NamedTerm[]) if (!m.has(t.id)) m.set(t.id, t);
    return [...m.values()];
  };
  const allowed = new Set(scopes.flatMap((s) => s.allowed));
  return {
    open: scopes.length === 0 || scopes.some((s) => s.open),
    includes: by("includes"), builtins: by("builtins"), implied: by("implied"), excludes: by("excludes"),
    not_named: by("not_named").filter((t) => !allowed.has(t.id)),
    allowed: [...allowed].sort(),
    excluded: [...new Set(scopes.flatMap((s) => s.excluded))].filter((id) => !allowed.has(id)).sort(),
  };
}

// ---- Loading scope from D1 ------------------------------------------------------------------------
interface ItemDbRow {
  id: string;
  owner_kind: "topic" | "test" | "test_topic";
  owner_id: string;
  term_id: string;
  version: string | null;
  mode: ScopeMode;
  note: string;
  name: string;
  kind: TermKind;
}

export async function listScopeItems(db: D1Database, ownerKind: "topic" | "test" | "test_topic", ownerIds: string[]): Promise<ScopeItem[]> {
  if (!ownerIds.length) return [];
  const { results } = await db.prepare(
    `SELECT si.*, st.name, st.kind FROM scope_items si JOIN scope_terms st ON st.id = si.term_id
     WHERE si.owner_kind = ? AND si.owner_id IN (SELECT value FROM json_each(?)) ORDER BY si.position, st.name`,
  ).bind(ownerKind, JSON.stringify(ownerIds)).all<ItemDbRow>();
  return results.map((r) => ({
    term_id: r.term_id, version: r.version, mode: r.mode, note: r.note, name: r.name, kind: r.kind, source: "chip",
    owner_kind: r.owner_kind, owner_id: r.owner_id,
  }));
}

/**
 * Items a topic (plus the given sub-topics) passes on: its chips, plus terms inferred from its name (always,
 * unless excluded) and from descriptions (only when there are no include chips at all).
 */
export async function inheritedItems(
  db: D1Database, vocab: Vocabulary, topic: TopicRow, subtopics: TopicRow[], override?: { ownerId: string; items: ScopeItem[] },
): Promise<ScopeItem[]> {
  let chips = await listScopeItems(db, "topic", [topic.id, ...subtopics.map((s) => s.id)]);
  if (override) chips = [...chips.filter((c) => c.owner_id !== override.ownerId), ...override.items];
  const hasIncludes = chips.some((c) => c.mode === "include");
  const texts = [topic, ...subtopics].flatMap((t) => [
    { text: t.name, description: false },
    ...(hasIncludes ? [] : [{ text: t.description, description: true }]),
  ]);
  const chipIds = new Set(chips.map((c) => c.term_id));
  return [...chips, ...inferItems(vocab, texts).filter((i) => !chipIds.has(i.term_id))];
}

async function topicRows(db: D1Database, topicId: string): Promise<{ topic: TopicRow; subs: TopicRow[] } | null> {
  const { results } = await db.prepare("SELECT * FROM topics WHERE id = ? OR parent_id = ?").bind(topicId, topicId).all<TopicRow>();
  const topic = results.find((r) => r.id === topicId);
  if (!topic) return null;
  return { topic, subs: results.filter((r) => r.parent_id === topicId) };
}

/**
 * Effective scope of a bank topic, or of a sub-topic (its own chips plus its parent's). `subtopicIds` null means
 * the topic alone; for a sub-topic id as `topicId`, the parent is loaded and the sub-topic added.
 */
export async function topicScope(
  db: D1Database, vocab: Vocabulary, topicId: string, subtopicIds: string[] | null = null,
  override?: { ownerId: string; items: ScopeItem[] },
): Promise<EffectiveScope> {
  return resolveScope(vocab, await topicInherited(db, vocab, topicId, subtopicIds, override));
}

/** The items a topic (or a sub-topic with its parent) contributes, before resolution. See topicScope. */
export async function topicInherited(
  db: D1Database, vocab: Vocabulary, topicId: string, subtopicIds: string[] | null = null,
  override?: { ownerId: string; items: ScopeItem[] },
): Promise<ScopeItem[]> {
  const t = await db.prepare("SELECT * FROM topics WHERE id = ?").bind(topicId).first<TopicRow>();
  if (!t) return [];
  if (t.parent_id) return topicInherited(db, vocab, t.parent_id, [t.id], override);
  const rows = await topicRows(db, topicId);
  const subs = subtopicIds ? rows!.subs.filter((s) => subtopicIds.includes(s.id)) : [];
  return inheritedItems(db, vocab, t, subs, override);
}

/** Version key for a question's scope: the topic's plus the sub-topic's scope_version. */
export async function scopeVersionOf(db: D1Database, topicId: string, subtopicId: string | null): Promise<number> {
  const r = await db.prepare("SELECT COALESCE(SUM(scope_version), 0) AS v FROM topics WHERE id IN (?, ?)").bind(topicId, subtopicId ?? topicId).first<{ v: number }>();
  return r?.v ?? 1;
}

export interface TestScope {
  version: number;
  /** Per test topic: the effective scope used to select, generate and grade its items. */
  topics: Record<string, EffectiveScope>;
  union: EffectiveScope;
}

/** Effective scope of a test (live). `narrowingOverride` previews unsaved test chips. */
export async function testScope(db: D1Database, vocab: Vocabulary, testId: string, narrowingOverride?: ScopeItemInput[]): Promise<TestScope> {
  const test = await db.prepare("SELECT scope_version FROM tests WHERE id = ?").bind(testId).first<{ scope_version: number }>();
  const { results: tt } = await db.prepare("SELECT topic_id, subtopic_ids_json FROM test_topics WHERE test_id = ? ORDER BY position")
    .bind(testId).all<{ topic_id: string; subtopic_ids_json: string }>();
  const testItems = narrowingOverride ?? (await listScopeItems(db, "test", [testId]));
  const topics: Record<string, EffectiveScope> = {};
  for (const r of tt) {
    const rows = await topicRows(db, r.topic_id);
    if (!rows) continue;
    const chosen = parseJson<string[]>(r.subtopic_ids_json, []);
    const subs = chosen.length ? rows.subs.filter((s) => chosen.includes(s.id)) : rows.subs;
    const inherited = await inheritedItems(db, vocab, rows.topic, subs);
    const perTopic = await listScopeItems(db, "test_topic", [`${testId}:${r.topic_id}`]);
    topics[r.topic_id] = resolveScope(vocab, inherited, [...testItems, ...perTopic]);
  }
  return { version: test?.scope_version ?? 1, topics, union: unionScopes(Object.values(topics)) };
}

/** Freeze the effective scope at publish (FR-43). */
export async function snapshotTestScope(db: D1Database, testId: string): Promise<TestScope> {
  const vocab = await loadVocabulary(db);
  const cur = await db.prepare("SELECT scope_version FROM tests WHERE id = ?").bind(testId).first<{ scope_version: number }>();
  const scope = await testScope(db, vocab, testId);
  scope.version = (cur?.scope_version ?? 1) + 1;
  await db.prepare("UPDATE tests SET scope_snapshot_json = ?, scope_version = ? WHERE id = ?").bind(JSON.stringify(scope), scope.version, testId).run();
  return scope;
}

type ScopedTest = TestRow & { scope_snapshot_json?: string | null };
const sessionCache = new WeakMap<object, Promise<TestScope>>();

/** The scope a session runs under: the publish snapshot, or (older tests) the live scope. Cached per test row object. */
export function sessionScope(db: D1Database, test: TestRow): Promise<TestScope> {
  let p = sessionCache.get(test);
  if (!p) {
    const snap = parseJson<TestScope | null>((test as ScopedTest).scope_snapshot_json, null);
    p = snap?.topics ? Promise.resolve(snap) : loadVocabulary(db).then((v) => testScope(db, v, test.id));
    sessionCache.set(test, p);
  }
  return p;
}

async function sessionTopicScope(db: D1Database, test: TestRow, topicId: string): Promise<EffectiveScope> {
  const s = await sessionScope(db, test);
  return s.topics[topicId] ?? resolveScope(await loadVocabulary(db), []);
}

/** What a session ran under, for the staff session page: the frozen (or live) test scope, per topic. */
export async function sessionScopeSummary(db: D1Database, test: TestRow, topicNames: Map<string, string>) {
  const ts = await sessionScope(db, test);
  const label = (t: NamedTerm) => (t.version ? `${t.name} ${t.version}` : t.name);
  return {
    version: ts.version,
    frozen: !!parseJson<TestScope | null>((test as ScopedTest).scope_snapshot_json, null)?.topics,
    topics: Object.entries(ts.topics).map(([topicId, e]) => ({
      topic: topicNames.get(topicId) ?? topicId,
      open: e.open,
      includes: e.includes.map(label),
      excludes: e.excludes.map(label),
      not_named: e.not_named.map(label),
    })),
  };
}

// ---- Prompt rendering -----------------------------------------------------------------------------
const list = (ts: NamedTerm[], max = 40) => {
  const names = ts.map((t) => (t.version ? `${t.name} ${t.version}` : t.name));
  return names.length > max ? `${names.slice(0, max).join(", ")}, …` : names.join(", ");
};

/** The SCOPE block every generating, grading and reporting prompt carries (ARCHITECTURE §6.3 step 1). */
export function renderScope(scope: EffectiveScope): string {
  const lines = ["SCOPE"];
  if (scope.open) {
    lines.push("INCLUDE: only the technologies, frameworks, libraries and concepts the topic and sub-topic name.");
  } else {
    lines.push(`INCLUDE: ${list(scope.includes)}`);
    if (scope.builtins.length) lines.push(`BUILT-INS (core features of the included technologies, allowed): ${list(scope.builtins)}`);
    if (scope.implied.length) lines.push(`IMPLIED (allowed): ${list(scope.implied)}`);
  }
  if (scope.excludes.length) lines.push(`EXCLUDE (never use or mention): ${list(scope.excludes)}`);
  if (scope.not_named.length) lines.push(`NOT NAMED (separate libraries; never require, mention or use them, not even as distractors): ${list(scope.not_named, 25)}`);
  lines.push(
    "RULE: Use only what this scope includes. Core built-in features of a named technology are fine. Never require, mention, " +
      "or use as a distractor any other technology, framework or library.",
  );
  return lines.join("\n");
}

// ---- Code check, judge and the full check ---------------------------------------------------------
export interface ScopeViolation {
  term: string;
  where: string;
  reason: string;
}

export interface CodeCheck {
  ok: boolean;
  /** Term ids the item uses (text and imports). */
  uses: string[];
  violations: ScopeViolation[];
  /** Names the code could not place (unknown packages in an open scope, library-like names). */
  undecided: string[];
}

function violationFor(vocab: Vocabulary, scope: EffectiveScope, termId: string): string | null {
  if (scope.excluded.includes(termId)) return "Excluded by the scope.";
  if (scope.open || scope.allowed.includes(termId)) return null;
  const t = vocab.terms.get(termId);
  const parent = t?.parent ? vocab.terms.get(t.parent) : null;
  if (t?.relation === "ecosystem" && parent) return `A separate library around ${parent.name}; the scope does not name it.`;
  if (t?.relation === "builtin" && parent) return `Part of ${parent.name}, which the scope does not include.`;
  return "Not in the scope.";
}

/** FR-46 step 2: vocabulary and alias matching, plus package names in imports. `declared` is the author's self-check. */
export function codeCheck(vocab: Vocabulary, scope: EffectiveScope, fields: Field[], declared: string[] = []): CodeCheck {
  const d = detectMentions(vocab, fields);
  const violations: ScopeViolation[] = [];
  const uses = new Set<string>();
  const flag = (termId: string, where: string) => {
    uses.add(termId);
    const reason = violationFor(vocab, scope, termId);
    const term = vocab.terms.get(termId)?.name ?? termId;
    if (reason && !violations.some((v) => v.term === term && v.where === where)) violations.push({ term, where, reason });
  };
  for (const m of d.mentions) flag(m.termId, m.where);
  for (const name of declared) {
    const id = lookupTerm(vocab, name);
    if (id) flag(id, "author self-check");
  }
  const undecided: string[] = [];
  for (const p of d.unknownPackages) {
    if (scope.open) undecided.push(p.spec);
    else if (!violations.some((v) => v.term === p.spec)) violations.push({ term: p.spec, where: p.where, reason: "Unknown package; the scope does not name it." });
  }
  for (const n of d.unknownNames) if (!undecided.includes(n.name)) undecided.push(n.name);
  return { ok: violations.length === 0, uses: [...uses].sort(), violations, undecided };
}

export type ScopeStatus = "pass" | "fail" | "pending";
export type JudgeMode = "always" | "undecided" | "never";

export interface ScopeReport {
  status: ScopeStatus;
  checked_at: string;
  open: boolean;
  uses: string[];
  violations: ScopeViolation[];
  undecided: string[];
  judge: { ran: boolean; in_scope?: boolean; assumed_knowledge?: string[]; error?: string } | null;
  override?: { reason: string; by: string; at: string };
}

export interface CheckedItem {
  report: ScopeReport;
  /** Term ids for question_terms. */
  uses: string[];
  assesses: string[];
}

export interface CheckInput {
  fields: Field[];
  /** Text for the judge (defaults to the fields joined). */
  text?: string;
  /** Author self-check (FR-46 step 1). */
  selfCheck?: { uses: string[]; assesses: string[] };
}

/**
 * The full scope check (FR-46): code check first (a violation rejects without asking the judge), then the Scope
 * Judge when `judge` is "always", or "undecided" and the code check left names it could not place.
 * Judge failures: "always" (bank drafts) leaves the item pending; "undecided" (live items, follow-ups) fails closed.
 */
export async function scopeCheck(
  env: Env, vocab: Vocabulary, scope: EffectiveScope, input: CheckInput,
  opts: { judge: JudgeMode; timeoutMs?: number } = { judge: "always" },
): Promise<CheckedItem> {
  const code = codeCheck(vocab, scope, input.fields, input.selfCheck?.uses ?? []);
  const assesses = [...new Set((input.selfCheck?.assesses ?? []).map((n) => lookupTerm(vocab, n)).filter((x): x is string => !!x))];
  const base = {
    checked_at: nowIso(), open: scope.open, uses: code.uses.map((id) => vocab.terms.get(id)?.name ?? id),
    violations: code.violations, undecided: code.undecided,
  };
  if (!code.ok) return { report: { ...base, status: "fail", judge: null }, uses: code.uses, assesses };
  const runJudge = opts.judge === "always" || (opts.judge === "undecided" && code.undecided.length > 0);
  if (!runJudge) {
    // Code-only ("never") is not a full check: the item stays pending until a re-check runs the judge.
    const status = opts.judge === "never" || code.undecided.length ? "pending" : "pass";
    return { report: { ...base, status, judge: null }, uses: code.uses, assesses };
  }
  let verdict: JudgeResult;
  try {
    verdict = await judgeScope(env, {
      scope: renderScope(scope),
      item: input.text ?? input.fields.filter((f) => f.text).map((f) => `${f.where.toUpperCase()}: ${f.text}`).join("\n"),
      undecided: code.undecided,
      excluded: scope.excludes.map((t) => t.name),
    }, opts.timeoutMs);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return {
      report: { ...base, status: opts.judge === "always" ? "pending" : "fail", judge: { ran: false, error } },
      uses: code.uses, assesses,
    };
  }
  const violations = [...code.violations, ...verdict.violations];
  return {
    report: {
      ...base, violations, status: verdict.in_scope && !verdict.violations.length ? "pass" : "fail",
      judge: { ran: true, in_scope: verdict.in_scope, assumed_knowledge: verdict.assumed_knowledge },
    },
    uses: code.uses, assesses,
  };
}

// ---- Storing results on questions -----------------------------------------------------------------
type ScopeCheckColumn = "pending" | "pass" | "fail" | "overridden";

/** Statements that write a check result and question_terms for one question (append to a batch). */
export function questionScopeStatements(db: D1Database, questionId: string, checked: CheckedItem, version: number, flags?: string[]): D1PreparedStatement[] {
  const stmts = [
    db.prepare(
      `UPDATE questions SET scope_check = ?, scope_checked_version = ?, scope_report_json = ?${flags ? ", flags_json = ?" : ""} WHERE id = ?`,
    ).bind(...[checked.report.status as ScopeCheckColumn, version, JSON.stringify(checked.report), ...(flags ? [JSON.stringify(flags)] : []), questionId]),
    db.prepare("DELETE FROM question_terms WHERE question_id = ?").bind(questionId),
  ];
  for (const t of checked.uses) {
    stmts.push(db.prepare("INSERT OR IGNORE INTO question_terms (question_id, term_id, role) VALUES (?, ?, 'uses')").bind(questionId, t));
  }
  for (const t of checked.assesses) {
    stmts.push(db.prepare("INSERT OR IGNORE INTO question_terms (question_id, term_id, role) VALUES (?, ?, 'assesses')").bind(questionId, t));
  }
  return stmts;
}

/** Check a stored question against its own topic/sub-topic scope and save the result (manual edits, re-checks). */
export async function checkStoredQuestion(env: Env, questionId: string, judge: JudgeMode, vocab?: Vocabulary): Promise<CheckedItem | null> {
  const row = await env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(questionId).first<QuestionRow>();
  if (!row) return null;
  const v = vocab ?? (await loadVocabulary(env.DB));
  const scope = await topicScope(env.DB, v, row.topic_id, row.subtopic_id ? [row.subtopic_id] : null);
  const body = rowToBody(row);
  const checked = await scopeCheck(env, v, scope, { fields: questionFields(body), text: questionText(body) }, { judge });
  const version = await scopeVersionOf(env.DB, row.topic_id, row.subtopic_id);
  await env.DB.batch(questionScopeStatements(env.DB, row.id, checked, version));
  return checked;
}

export interface RecheckResult {
  since: string;
  checked: number;
  passed: number;
  failed: number;
  pending: number;
  remaining: number;
}

/** Questions a re-check run still has to look at: ?1 topic (or NULL), ?2 run start, ?3 1 = every question. */
const RECHECK_WHERE = `q.scope_check != 'overridden'
  AND COALESCE(json_extract(q.scope_report_json, '$.checked_at'), '') < ?2
  AND (?3 = 1 OR q.scope_check = 'pending' OR q.scope_checked_version IS NULL
    OR q.scope_checked_version != (SELECT COALESCE(SUM(t.scope_version), 0) FROM topics t WHERE t.id IN (q.topic_id, COALESCE(q.subtopic_id, q.topic_id))))
  AND (?1 IS NULL OR q.topic_id = ?1 OR q.subtopic_id = ?1)`;

/**
 * "Re-check scope" (ARCHITECTURE §8.3, the lite ScopeRecheckWorkflow): code check + Scope Judge over one batch of
 * questions that are unchecked, pending, or whose topic scope changed since their last check (`all` re-checks
 * everything). Pass the returned `since` back and call again while `remaining` > 0; a question checked in this run
 * is never picked twice.
 */
export async function recheckQuestions(env: Env, opts: { topicId?: string | null; since?: string | null; all?: boolean; limit?: number }): Promise<RecheckResult> {
  const limit = Math.max(1, Math.min(50, opts.limit ?? 20));
  const since = opts.since ?? nowIso();
  const binds = [opts.topicId ?? null, since, opts.all ? 1 : 0];
  const { results } = await env.DB.prepare(`SELECT q.id FROM questions q WHERE ${RECHECK_WHERE} ORDER BY q.created_at LIMIT ${limit}`)
    .bind(...binds).all<{ id: string }>();
  const vocab = await loadVocabulary(env.DB);
  const out: RecheckResult = { since, checked: 0, passed: 0, failed: 0, pending: 0, remaining: 0 };
  for (const r of results) {
    const c = await checkStoredQuestion(env, r.id, "always", vocab);
    if (!c) continue;
    out.checked++;
    if (c.report.status === "pass") out.passed++;
    else if (c.report.status === "fail") out.failed++;
    else out.pending++;
  }
  const left = await env.DB.prepare(`SELECT COUNT(*) AS n FROM questions q WHERE ${RECHECK_WHERE}`).bind(...binds).first<{ n: number }>();
  out.remaining = left?.n ?? 0;
  return out;
}

/**
 * Code-only check of questions in a topic that were never checked (questions from before the scope model), so
 * the selection filter has their terms. Runs before bank selection; a no-op once every question is checked.
 */
export async function backfillTopicTerms(env: Env, topicId: string, limit = 50): Promise<number> {
  const { results } = await env.DB.prepare(
    "SELECT id FROM questions WHERE topic_id = ? AND scope_report_json IS NULL LIMIT ?",
  ).bind(topicId, limit).all<{ id: string }>();
  if (!results.length) return 0;
  const vocab = await loadVocabulary(env.DB);
  for (const r of results) await checkStoredQuestion(env, r.id, "never", vocab);
  return results.length;
}

// ---- Selection (FR-47) ----------------------------------------------------------------------------
/**
 * SQL condition (alias `q`) that keeps only questions fitting the scope: not failed, and every term the question
 * uses is allowed (closed scope) or none is excluded (open scope). The term list is one JSON parameter.
 */
export function selectionFilter(scope: EffectiveScope): { sql: string; binds: unknown[] } {
  if (scope.open) {
    return {
      sql: `q.scope_check != 'fail' AND NOT EXISTS (SELECT 1 FROM question_terms qt WHERE qt.question_id = q.id AND qt.role = 'uses'
        AND qt.term_id IN (SELECT value FROM json_each(?)))`,
      binds: [JSON.stringify(scope.excluded)],
    };
  }
  return {
    sql: `q.scope_check != 'fail' AND NOT EXISTS (SELECT 1 FROM question_terms qt WHERE qt.question_id = q.id AND qt.role = 'uses'
      AND qt.term_id NOT IN (SELECT value FROM json_each(?)))`,
    binds: [JSON.stringify(scope.allowed)],
  };
}

/** Selection filter for one topic of a session's test; backfills terms for never-checked questions first. */
export async function bankScopeFilter(env: Env, test: TestRow, topicId: string): Promise<{ sql: string; binds: unknown[] }> {
  await backfillTopicTerms(env, topicId);
  return selectionFilter(await sessionTopicScope(env.DB, test, topicId));
}

// ---- Live items, follow-ups and reports ------------------------------------------------------------
/** Scope for generating one live item in a session, and the synchronous check it must pass before it is shown. */
export async function liveScope(env: Env, test: TestRow, topicId: string) {
  const scope = await sessionTopicScope(env.DB, test, topicId);
  return {
    scope,
    block: renderScope(scope),
    check: async (body: QuestionBody, selfCheck?: { uses: string[]; assesses: string[] }) => {
      const vocab = await loadVocabulary(env.DB);
      return scopeCheck(env, vocab, scope, { fields: questionFields(body), text: questionText(body), selfCheck }, { judge: "undecided", timeoutMs: 3000 });
    },
  };
}

/** What the Grader needs: the SCOPE block, and a fail-closed follow-up check (code + judge within 3 s). */
export async function graderScope(env: Env, test: TestRow | undefined, topicId: string) {
  if (!test) return undefined;
  const scope = await sessionTopicScope(env.DB, test, topicId);
  return {
    block: renderScope(scope),
    checkFollowup: async (f: { question: string; rubric: string }) => {
      try {
        const vocab = await loadVocabulary(env.DB);
        const c = await scopeCheck(env, vocab, scope, {
          fields: [{ where: "followup", text: f.question }, { where: "followup_rubric", text: f.rubric }],
        }, { judge: "undecided", timeoutMs: 3000 });
        return c.report.status === "pass";
      } catch {
        return false;
      }
    },
  };
}

/** What the Report Writer needs: the union SCOPE block and a check that lists out-of-scope terms in report text. */
export async function reportScope(env: Env, test: TestRow) {
  const scope = (await sessionScope(env.DB, test)).union;
  const vocab = await loadVocabulary(env.DB);
  return {
    block: renderScope(scope),
    findViolations: (texts: string[]) =>
      [...new Set(codeCheck(vocab, scope, texts.map((text, i) => ({ where: `report[${i}]`, text }))).violations.map((v) => v.term))],
  };
}

// ---- Bank builds -----------------------------------------------------------------------------------
export interface BankPlace {
  testId: string | null;
  topicId: string;
  subtopicId: string | null;
  /** Extra names to leave out for this build only (e.g. "exclude: Redux" from the Question Author). */
  exclude?: string[];
}

/**
 * Narrow a scope by extra exclusions given as names (unknown names are ignored). Exclusions always win, so the
 * terms and their built-ins leave the allowed set and join the excluded one.
 */
export function excludeNames(vocab: Vocabulary, scope: EffectiveScope, names: string[]): EffectiveScope {
  const ids = [...new Set(names.map((n) => lookupTerm(vocab, n)).filter((x): x is string => !!x))];
  if (!ids.length) return scope;
  const out = new Set(scope.excluded);
  for (const id of ids) {
    out.add(id);
    for (const b of builtinsOf(vocab, id)) out.add(b);
  }
  const keep = (t: NamedTerm) => !out.has(t.id);
  return {
    ...scope,
    includes: scope.includes.filter(keep),
    builtins: scope.builtins.filter(keep),
    implied: scope.implied.filter(keep),
    not_named: scope.not_named.filter(keep),
    excludes: [...scope.excludes, ...ids.filter((id) => !scope.excludes.some((t) => t.id === id)).map((id) => named(vocab, id))],
    allowed: scope.allowed.filter((id) => !out.has(id)),
    excluded: [...out].sort(),
  };
}

/**
 * Scope for one cell of a bank build (FR-46): the test's effective scope for the topic when the build is for a
 * test, otherwise the topic's (or sub-topic's) own scope. `version` is the topic key stored on the question.
 */
export async function bankItemScope(env: Env, place: BankPlace) {
  const vocab = await loadVocabulary(env.DB);
  let scope: EffectiveScope | undefined;
  if (place.testId) scope = (await testScope(env.DB, vocab, place.testId)).topics[place.topicId];
  scope ??= await topicScope(env.DB, vocab, place.topicId, place.subtopicId ? [place.subtopicId] : null);
  if (place.exclude?.length) scope = excludeNames(vocab, scope, place.exclude);
  const version = await scopeVersionOf(env.DB, place.topicId, place.subtopicId);
  return { vocab, scope, version, block: renderScope(scope) };
}

/** The full check for one bank draft (code check, then the Scope Judge; a judge failure leaves it pending). */
export async function checkBankDraft(env: Env, place: BankPlace, body: QuestionBody) {
  const { vocab, scope, version } = await bankItemScope(env, place);
  const checked = await scopeCheck(env, vocab, scope, { fields: questionFields(body), text: questionText(body) }, { judge: "always" });
  return { checked, version };
}

// ---- Generation with the scope gate ---------------------------------------------------------------
export interface CheckedQuestion extends CheckedItem {
  body: QuestionBody;
}

export interface GenerateInScopeResult {
  /** Passed (or pending a judge that was unavailable): save as drafts. */
  accepted: CheckedQuestion[];
  /** Still out of scope after one regeneration: save as flagged drafts (scope_check = fail) for review. */
  flagged: CheckedQuestion[];
  /** Out of scope on the first attempt and replaced by the regeneration (not saved). */
  rejected: { prompt: string; violations: ScopeViolation[] }[];
  scope: EffectiveScope;
  version: number;
}

/**
 * Generate questions for a topic (or sub-topic) and pass each through the scope check (FR-46). Items that fail
 * are regenerated once with the violations as feedback; what still fails is returned as flagged drafts.
 */
export async function generateInScope(
  env: Env, spec: Omit<GenerateSpec, "scope" | "scopeFeedback">, place: { topicId: string; subtopicId: string | null },
): Promise<GenerateInScopeResult> {
  const vocab = await loadVocabulary(env.DB);
  const scope = await topicScope(env.DB, vocab, place.topicId, place.subtopicId ? [place.subtopicId] : null);
  const version = await scopeVersionOf(env.DB, place.topicId, place.subtopicId);
  const block = renderScope(scope);
  const check = async (g: GeneratedQuestion): Promise<CheckedQuestion> => ({
    body: g.body,
    ...(await scopeCheck(env, vocab, scope, { fields: questionFields(g.body), text: questionText(g.body), selfCheck: g }, { judge: "always" })),
  });

  const first = await Promise.all((await generateQuestionsWithSelfCheck(env, { ...spec, scope: block })).map(check));
  const accepted = first.filter((c) => c.report.status !== "fail");
  const failed = first.filter((c) => c.report.status === "fail");
  const result: GenerateInScopeResult = { accepted, flagged: [], rejected: [], scope, version };
  if (!failed.length) return result;

  let retry: CheckedQuestion[] = [];
  try {
    const again = await generateQuestionsWithSelfCheck(env, {
      ...spec,
      count: failed.length,
      scope: block,
      avoid: [...(spec.avoid ?? []), ...first.map((c) => c.body.prompt)],
      scopeFeedback: failed.flatMap((c) => c.report.violations.map((v) => `${v.term}: ${v.reason}`)),
    });
    retry = await Promise.all(again.map(check));
  } catch (e) {
    console.error("scope regeneration failed", e);
  }
  const replaced = retry.filter((c) => c.report.status !== "fail");
  accepted.push(...replaced);
  // Originals replaced by a good regeneration are dropped; the rest stay as flagged drafts for a human.
  failed.forEach((c, i) => {
    if (i < replaced.length) result.rejected.push({ prompt: c.body.prompt, violations: c.report.violations });
    else result.flagged.push(c);
  });
  return result;
}
