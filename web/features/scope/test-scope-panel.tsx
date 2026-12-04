import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { errorMessage } from "@/lib/api";
import { useDebounced } from "@/lib/use-debounced";
import { EffectiveScopeView } from "./effective-scope";
import { type Chip, chipLabel, sameChips, toChips, upsertChip } from "./model";
import { previewTestScope, saveTestScope, scopeTermsQuery, testScopeQuery } from "./queries";
import { ScopeChipEditor } from "./scope-chips";

/**
 * A test's scope (FR-43): it inherits its topics' scope and can only narrow it, by leaving things out or pinning
 * a version. To widen it, edit the topic. Published tests show the scope frozen at publish.
 */
export function TestScopePanel({ testId, canEdit }: { testId: string; canEdit: boolean }) {
  const view = useQuery(testScopeQuery(testId));
  const terms = useQuery(scopeTermsQuery);
  const [chips, setChips] = useState<Chip[] | null>(null);
  useEffect(() => {
    if (view.data && chips === null) setChips(toChips(view.data.items));
  }, [view.data, chips]);
  const saved = view.data ? toChips(view.data.items) : [];
  const editable = canEdit && view.data?.status === "draft";
  const dirty = chips !== null && !sameChips(chips, saved);
  const debounced = useDebounced(chips, 300);
  const preview = useQuery({
    queryKey: ["scope", "test", testId, "preview", debounced],
    queryFn: () => previewTestScope(testId, debounced ?? []),
    enabled: editable && debounced !== null && !sameChips(debounced, saved),
    placeholderData: keepPreviousData,
  });
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: () => saveTestScope(testId, chips ?? []),
    onSuccess: (r) => {
      queryClient.setQueryData(testScopeQuery(testId).queryKey, r);
      setChips(toChips(r.items));
      toast("Test scope saved");
    },
  });

  const data = view.data;
  const frozen = data && data.status !== "draft" && data.snapshot;
  const scope = frozen ? data.snapshot! : dirty && preview.data ? preview.data.effective : data?.effective;
  const leaveOut = (c: { term_id: string; name: string; kind: Chip["kind"] }) =>
    setChips((cs) => upsertChip(cs ?? [], { term_id: c.term_id, name: c.name, kind: c.kind, mode: "exclude", version: null, note: "" }));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Scope</CardTitle>
        <CardDescription>
          {frozen
            ? "Frozen when the test was published. Questions, grading and reports stay inside it."
            : "This test uses its topics' scope. You can leave things out or pin a version here. To add something, edit the topic."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {view.isPending || terms.isPending || chips === null ? (
          <LoadingState label="Loading the scope" rows={2} />
        ) : view.isError ? (
          <ErrorState error={view.error} onRetry={() => view.refetch()} />
        ) : terms.isError ? (
          <ErrorState error={terms.error} onRetry={() => terms.refetch()} />
        ) : (
          <>
            {data!.inherited.length === 0 ? (
              <p className="text-sm text-muted-foreground">Choose topics first.</p>
            ) : (
              <ul className="grid gap-2">
                {data!.inherited.map((t) => (
                  <li key={t.topic_id} className="grid gap-1.5">
                    <p className="text-sm font-medium">From {t.name}</p>
                    {t.items.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No chips. Questions follow the topic name.</p>
                    ) : (
                      <ul className="flex flex-wrap gap-2">
                        {t.items.map((i) => {
                          const left = chips.some((c) => c.term_id === i.term_id && c.mode === "exclude");
                          return (
                            <li key={i.term_id} className="inline-flex items-center gap-1 rounded-full border py-0.5 pr-1 pl-3 text-sm">
                              {i.mode === "exclude" && <span className="text-xs">Leave out:</span>}
                              <span className={left || i.mode === "exclude" ? "text-muted-foreground line-through decoration-1" : undefined}>{chipLabel(i)}</span>
                              {editable && i.mode === "include" && !left && (
                                <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => leaveOut(i)} aria-label={`Leave out ${i.name} in this test`}>
                                  Leave out
                                </Button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {!frozen && (
              <ScopeChipEditor
                label="Narrowing for this test"
                hint="Leave out a technology, library or concept, or include an inherited one again to pin its version."
                chips={chips}
                onChange={setChips}
                terms={terms.data.terms}
                disabled={!editable}
                modes={["exclude", "include"]}
              />
            )}
            {scope &&
              Object.entries(scope.topics).map(([topicId, s]) => (
                <EffectiveScopeView key={topicId} scope={s} title={`What ${data!.inherited.find((t) => t.topic_id === topicId)?.name ?? "this topic"} questions may use`} />
              ))}
            {save.isError && (
              <p role="alert" className="text-sm text-destructive">
                {errorMessage(save.error)}
              </p>
            )}
          </>
        )}
      </CardContent>
      {editable && (
        <CardFooter className="justify-end gap-2">
          <Button variant="outline" disabled={!dirty || save.isPending} onClick={() => setChips(saved)}>
            Undo changes
          </Button>
          <Button disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save scope"}
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
