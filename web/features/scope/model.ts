import type { InferResponseType } from "hono/client";
import { api } from "@/lib/api";

/** Shapes from the scope API (src/routes/scope.ts). */
export type ScopeTerm = InferResponseType<typeof api.admin.scope.terms.$get, 200>["terms"][number];
export type TopicScopeView = InferResponseType<(typeof api.admin.scope.topics)[":id"]["$get"], 200>;
export type TestScopeView = InferResponseType<(typeof api.admin.scope.tests)[":id"]["$get"], 200>;
export type EffectiveScope = TopicScopeView["effective"];
export type ScopeKind = ScopeTerm["kind"];
export type ScopeCheck = "pending" | "pass" | "fail" | "overridden";

/** One chip as the editor holds it. */
export interface Chip {
  term_id: string;
  name: string;
  kind: ScopeKind;
  mode: "include" | "exclude";
  version: string | null;
  note: string;
}

export const KINDS: ScopeKind[] = ["technology", "framework", "library", "concept"];

export const KIND_LABELS: Record<ScopeKind, string> = {
  technology: "Technologies",
  framework: "Frameworks",
  library: "Libraries",
  concept: "Topics and concepts",
};

export const KIND_SINGULAR: Record<ScopeKind, string> = {
  technology: "Technology",
  framework: "Framework",
  library: "Library",
  concept: "Concept",
};

/** The scope check badge for a bank question. */
export const SCOPE_CHECK: Record<ScopeCheck, { label: string; variant: "success" | "destructive" | "outline" | "info"; hint: string }> = {
  pass: { label: "In scope", variant: "success", hint: "Passed the scope check." },
  fail: { label: "Out of scope", variant: "destructive", hint: "Uses something the topic's scope does not include. It is never served." },
  pending: { label: "Not checked", variant: "outline", hint: "Run “Re-check scope” to check it fully." },
  overridden: { label: "Allowed by staff", variant: "info", hint: "A reviewer allowed it with a reason." },
};

/** Chips grouped by kind, in a fixed order, skipping empty groups. */
export function groupByKind<T extends { kind: ScopeKind }>(items: T[]): { kind: ScopeKind; label: string; items: T[] }[] {
  return KINDS.map((kind) => ({ kind, label: KIND_LABELS[kind], items: items.filter((i) => i.kind === kind) })).filter((g) => g.items.length);
}

/**
 * Autocomplete: terms whose name or an alias matches the query, best first (exact, then prefix, then contains),
 * leaving out terms already chosen. Draft terms are included.
 */
export function suggestTerms(terms: ScopeTerm[], query: string, chosen: Set<string>, limit = 8): ScopeTerm[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const rank = (t: ScopeTerm) => {
    const names = [t.name, ...t.aliases].map((n) => n.toLowerCase());
    if (names.includes(q)) return 0;
    if (names.some((n) => n.startsWith(q))) return 1;
    if (names.some((n) => n.includes(q))) return 2;
    return 3;
  };
  return terms
    .filter((t) => !chosen.has(t.id))
    .map((t) => ({ t, r: rank(t) }))
    .filter((x) => x.r < 3)
    .sort((a, b) => a.r - b.r || a.t.name.length - b.t.name.length || a.t.name.localeCompare(b.t.name))
    .slice(0, limit)
    .map((x) => x.t);
}

/** Add a chip, or replace the one for the same term. */
export function upsertChip(chips: Chip[], chip: Chip): Chip[] {
  const i = chips.findIndex((c) => c.term_id === chip.term_id);
  if (i < 0) return [...chips, chip];
  return chips.map((c, n) => (n === i ? chip : c));
}

export const removeChip = (chips: Chip[], termId: string) => chips.filter((c) => c.term_id !== termId);

/** API body for a list of chips. */
export const toItems = (chips: Chip[]) =>
  chips.map((c) => ({ term_id: c.term_id, mode: c.mode, version: c.version || null, note: c.note }));

/** Chips from API items. */
export const toChips = (items: { term_id: string; name: string; kind: ScopeKind; mode: "include" | "exclude"; version?: string | null; note?: string }[]): Chip[] =>
  items.map((i) => ({ term_id: i.term_id, name: i.name, kind: i.kind, mode: i.mode, version: i.version ?? null, note: i.note ?? "" }));

export const chipLabel = (c: { name: string; version?: string | null }) => (c.version ? `${c.name} ${c.version}` : c.name);

/** Same chips, ignoring order. */
export function sameChips(a: Chip[], b: Chip[]): boolean {
  const key = (cs: Chip[]) => JSON.stringify(toItems(cs).sort((x, y) => x.term_id.localeCompare(y.term_id)));
  return key(a) === key(b);
}
