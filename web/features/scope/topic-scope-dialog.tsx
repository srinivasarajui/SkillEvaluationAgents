import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { errorMessage } from "@/lib/api";
import { useDebounced } from "@/lib/use-debounced";
import { EffectiveScopeView } from "./effective-scope";
import { type Chip, chipLabel, sameChips, toChips } from "./model";
import { createTerm, previewTopicScope, saveTopicScope, scopeTermsQuery, topicScopeQuery } from "./queries";
import { ScopeChipEditor } from "./scope-chips";

/** Scope chips of one topic or sub-topic, with a live preview of what questions may use. */
export function TopicScopeDialog({ topic, canEdit, onClose }: { topic: { id: string; name: string; parent_id: string | null }; canEdit: boolean; onClose: () => void }) {
  const view = useQuery(topicScopeQuery(topic.id));
  const terms = useQuery(scopeTermsQuery);
  const [chips, setChips] = useState<Chip[] | null>(null);
  useEffect(() => {
    if (view.data && chips === null) setChips(toChips(view.data.items));
  }, [view.data, chips]);
  const saved = view.data ? toChips(view.data.items) : [];
  const dirty = chips !== null && !sameChips(chips, saved);
  const debounced = useDebounced(chips, 300);
  const preview = useQuery({
    queryKey: ["scope", "topic", topic.id, "preview", debounced],
    queryFn: () => previewTopicScope(topic.id, debounced ?? []),
    enabled: canEdit && debounced !== null && !sameChips(debounced, saved),
    placeholderData: keepPreviousData,
  });
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: () => saveTopicScope(topic.id, chips ?? []),
    onSuccess: (r) => {
      queryClient.setQueryData(topicScopeQuery(topic.id).queryKey, r);
      void queryClient.invalidateQueries({ queryKey: ["scope"] });
      toast("Scope saved. Run “Re-check scope” in the question bank to check existing questions.");
      onClose();
    },
  });
  const effective = dirty && preview.data ? preview.data.effective : view.data?.effective;
  const kind = topic.parent_id ? "sub-topic" : "topic";

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Scope of {topic.name}</DialogTitle>
          <DialogDescription>
            Name what questions on this {kind} may use. Core built-in features of a named technology are always fine. Anything not named is left out.
          </DialogDescription>
        </DialogHeader>
        {view.isPending || terms.isPending || chips === null ? (
          <LoadingState label="Loading the scope" />
        ) : view.isError ? (
          <ErrorState error={view.error} onRetry={() => view.refetch()} />
        ) : terms.isError ? (
          <ErrorState error={terms.error} onRetry={() => terms.refetch()} />
        ) : (
          <div className="grid gap-4">
            {view.data.inherited.length > 0 && (
              <p className="text-sm text-muted-foreground">
                {topic.parent_id ? "Also applies from the topic and names: " : "From the name: "}
                {view.data.inherited.map((i) => `${i.mode === "exclude" ? "not " : ""}${chipLabel(i)}`).join(", ")}.
              </p>
            )}
            <ScopeChipEditor
              label="Scope chips"
              hint="Technologies, frameworks and libraries (with a version if it matters), topics and concepts, and things to leave out."
              chips={chips}
              onChange={setChips}
              terms={terms.data.terms}
              disabled={!canEdit}
              onCreateTerm={async (t) => {
                const term = await createTerm(t);
                await queryClient.invalidateQueries({ queryKey: scopeTermsQuery.queryKey });
                return term;
              }}
            />
            {effective && <EffectiveScopeView scope={effective} />}
            {save.isError && (
              <p role="alert" className="text-sm text-destructive">
                {errorMessage(save.error)}
              </p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {canEdit ? "Cancel" : "Close"}
          </Button>
          {canEdit && (
            <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
              {save.isPending ? "Saving…" : "Save scope"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
