import { queryOptions } from "@tanstack/react-query";
import { api, unwrap } from "@/lib/api";
import type { Chip, ScopeKind, ScopeTerm } from "./model";
import { toItems } from "./model";

const scope = api.admin.scope;

export const scopeTermsQuery = queryOptions({
  queryKey: ["scope", "terms"],
  queryFn: () => unwrap(scope.terms.$get()),
  staleTime: 5 * 60_000,
});

export const topicScopeQuery = (id: string) =>
  queryOptions({ queryKey: ["scope", "topic", id], queryFn: () => unwrap(scope.topics[":id"].$get({ param: { id } })) });

export const testScopeQuery = (id: string) =>
  queryOptions({ queryKey: ["scope", "test", id], queryFn: () => unwrap(scope.tests[":id"].$get({ param: { id } })) });

export const questionScopeQuery = (id: string) =>
  queryOptions({ queryKey: ["scope", "question", id], queryFn: () => unwrap(scope.questions[":id"].$get({ param: { id } })) });

export const previewTopicScope = (id: string, chips: Chip[]) =>
  unwrap(scope.topics[":id"].preview.$post({ param: { id }, json: { items: toItems(chips) } }));

export const saveTopicScope = (id: string, chips: Chip[]) =>
  unwrap(scope.topics[":id"].$put({ param: { id }, json: { items: toItems(chips) } }));

export const previewTestScope = (id: string, chips: Chip[]) =>
  unwrap(scope.tests[":id"].preview.$post({ param: { id }, json: { items: toItems(chips) } }));

export const saveTestScope = (id: string, chips: Chip[]) =>
  unwrap(scope.tests[":id"].$put({ param: { id }, json: { items: toItems(chips) } }));

/** Create a vocabulary term and return it in the autocomplete shape. */
export async function createTerm(t: { name: string; kind: ScopeKind }): Promise<ScopeTerm> {
  const r = await unwrap(scope.terms.$post({ json: { name: t.name, kind: t.kind } }));
  return {
    id: r.term.id, kind: r.term.kind, name: r.term.name, aliases: [], versions: [], parent_id: null, parent_name: null,
    relation: null, status: r.term.status as ScopeTerm["status"], builtins: [],
  };
}
