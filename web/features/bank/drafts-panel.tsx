import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { QuestionDialog } from "@/features/questions/question-dialog";
import { api, errorMessage, unwrap } from "@/lib/api";
import { QUESTION_TYPES, TYPE_LABELS } from "@/lib/format";
import { type Question, topicsQuery } from "@/lib/queries";
import { flagLabel, LEVELS } from "./model";
import { type Draft, type DraftFilters, buildsQuery, draftsQuery } from "./queries";

export type BulkAction = "approve" | "approve_passing" | "reject" | "retire" | "to_draft" | "accept_level" | "set_level";

/** Run a bulk review action and refresh the bank views. Shared by the drafts view and the question bank page. */
export function useBulkReview(onDone?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { action: BulkAction; ids?: string[]; build_id?: string; difficulty?: number }) =>
      unwrap(api.admin.bank.questions.bulk.$post({ json: { ids: [], ...body } })),
    onSuccess: (r, v) => {
      const n = r.changed;
      const what = n === 1 ? "1 question" : `${n} questions`;
      const verb: Record<BulkAction, string> = {
        approve: "approved", approve_passing: "approved", reject: "rejected", retire: "retired", to_draft: "moved to drafts",
        accept_level: "moved to the suggested level", set_level: "moved to the new level",
      };
      toast(n ? `${what} ${verb[v.action]}` : "Nothing changed. Only drafts can be changed this way.");
      void queryClient.invalidateQueries({ queryKey: ["bank"] });
      void queryClient.invalidateQueries({ queryKey: ["questions"] });
      void queryClient.invalidateQueries({ queryKey: ["topics"] });
      onDone?.();
    },
    onError: (e) => toast(errorMessage(e)),
  });
}

const SIGNALS: Record<string, string> = {
  passing: "Passes every check",
  flagged: "Has a flag",
  level_mismatch: "Level may be off",
  blind_solve: "Solver disagreed",
  near_duplicate: "Similar to another",
  scope: "May be out of scope",
};

/** Drafts with their review signals; select many to approve, reject or change level; edit one at a time. */
export function DraftsPanel({ filters, onFilters, canReview }: { filters: DraftFilters; onFilters: (f: DraftFilters) => void; canReview: boolean }) {
  const drafts = useQuery(draftsQuery(filters));
  const topics = useQuery(topicsQuery);
  const builds = useQuery(buildsQuery);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Draft | null>(null);
  const [level, setLevel] = useState("");
  const bulk = useBulkReview(() => setSelected(new Set()));
  const queryClient = useQueryClient();
  const tree = topics.data?.topics ?? [];
  const names = new Map(tree.flatMap((t) => [[t.id, t.name] as const, ...t.subtopics.map((s) => [s.id, s.name] as const)]));
  const rows = drafts.data?.questions ?? [];
  const allOn = rows.length > 0 && rows.every((q) => selected.has(q.id));
  const ids = [...selected];
  const set = (patch: Partial<DraftFilters>) => {
    setSelected(new Set());
    onFilters(Object.fromEntries(Object.entries({ ...filters, ...patch }).filter(([, v]) => v)) as DraftFilters);
  };
  const toggle = (id: string, on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  const recheck = useMutation({
    mutationFn: (id: string) => unwrap(api.admin.bank.questions[":id"].recheck.$post({ param: { id } })),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["bank"] }),
  });

  return (
    <div className="grid gap-4">
      <section aria-label="Filters" className="grid grid-cols-2 gap-3 md:grid-cols-6">
        <Filter id="d-build" label="Build" value={filters.build_id} onChange={(v) => set({ build_id: v })}>
          <option value="">All builds</option>
          {(builds.data?.builds ?? []).map((b) => (
            <option key={b.id} value={b.id}>
              {b.scope.label || b.id} · {new Date(b.created_at).toLocaleDateString()}
            </option>
          ))}
        </Filter>
        <Filter id="d-topic" label="Topic" value={filters.topic_id} onChange={(v) => set({ topic_id: v })}>
          <option value="">All topics</option>
          {tree.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Filter>
        <Filter id="d-type" label="Type" value={filters.type} onChange={(v) => set({ type: v })}>
          <option value="">All types</option>
          {QUESTION_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
        </Filter>
        <Filter id="d-level" label="Level" value={filters.difficulty} onChange={(v) => set({ difficulty: v })}>
          <option value="">All levels</option>
          {LEVELS.map((l) => <option key={l} value={String(l)}>Level {l}</option>)}
        </Filter>
        <Filter id="d-status" label="Status" value={filters.status} onChange={(v) => set({ status: v })}>
          <option value="">Drafts</option>
          <option value="active">Active</option>
          <option value="retired">Retired</option>
          <option value="any">Any status</option>
        </Filter>
        <Filter id="d-signal" label="Signal" value={filters.signal} onChange={(v) => set({ signal: v })}>
          <option value="">Any signal</option>
          {Object.entries(SIGNALS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </Filter>
      </section>

      <div role="toolbar" aria-label="Bulk actions" className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2">
        <span className="px-1 text-sm text-muted-foreground" aria-live="polite">
          {ids.length ? `${ids.length} selected` : "Select drafts to act on several at once"}
        </span>
        {canReview && (
          <>
            <Button size="sm" disabled={!ids.length || bulk.isPending} onClick={() => bulk.mutate({ action: "approve", ids })}>
              Approve
            </Button>
            <Button size="sm" variant="outline" disabled={!ids.length || bulk.isPending} onClick={() => bulk.mutate({ action: "reject", ids })}>
              Reject
            </Button>
          </>
        )}
        <Button size="sm" variant="outline" disabled={!ids.length || bulk.isPending} onClick={() => bulk.mutate({ action: "accept_level", ids })}>
          Accept suggested level
        </Button>
        <div className="flex items-center gap-1">
          <Label htmlFor="d-setlevel" className="sr-only">New level</Label>
          <NativeSelect id="d-setlevel" className="w-32" value={level} onChange={(e) => setLevel(e.target.value)}>
            <option value="">Set level…</option>
            {LEVELS.map((l) => <option key={l} value={String(l)}>Level {l}</option>)}
          </NativeSelect>
          <Button size="sm" variant="outline" disabled={!ids.length || !level || bulk.isPending} onClick={() => bulk.mutate({ action: "set_level", ids, difficulty: Number(level) })}>
            Apply
          </Button>
        </div>
        {canReview && (
          <Button size="sm" variant="ghost" className="ml-auto" disabled={bulk.isPending} onClick={() => bulk.mutate({ action: "approve_passing", build_id: filters.build_id })}>
            Approve all passing{filters.build_id ? " in this build" : ""}
          </Button>
        )}
      </div>

      {drafts.isPending ? (
        <LoadingState label="Loading drafts" rows={5} />
      ) : drafts.isError ? (
        <ErrorState error={drafts.error} onRetry={() => drafts.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState title="Nothing to review here">Drafts from bank builds appear here. Change the filters or start a build.</EmptyState>
      ) : (
        <Table>
          <caption className="sr-only">Drafts ({rows.length})</caption>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8">
                <Checkbox aria-label="Select all shown" checked={allOn} onCheckedChange={(c) => setSelected(c === true ? new Set(rows.map((q) => q.id)) : new Set())} />
              </TableHead>
              <TableHead className="w-[42%]">Question</TableHead>
              <TableHead>Where</TableHead>
              <TableHead className="text-right">Level</TableHead>
              <TableHead>Checks</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((q) => (
              <TableRow key={q.id} data-state={selected.has(q.id) ? "selected" : undefined}>
                <TableCell>
                  <Checkbox aria-label={`Select: ${String(q.prompt).slice(0, 60)}`} checked={selected.has(q.id)} onCheckedChange={(c) => toggle(q.id, c === true)} />
                </TableCell>
                <TableCell className="max-w-0 whitespace-normal">
                  <button type="button" className="line-clamp-2 text-left font-medium underline-offset-4 hover:underline" onClick={() => setEditing(q)}>
                    {String(q.prompt)}
                  </button>
                  {q.note && <span className="mt-1 block text-xs text-muted-foreground">{q.note}</span>}
                </TableCell>
                <TableCell className="whitespace-normal">
                  {names.get(q.topic_id) ?? "–"}
                  {q.subtopic_id && <span className="block text-xs text-muted-foreground">{names.get(q.subtopic_id)}</span>}
                  <span className="block text-xs text-muted-foreground">{TYPE_LABELS[q.type] ?? q.type}</span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {String(q.difficulty)}
                  {q.est_difficulty !== null && q.est_difficulty !== q.difficulty && (
                    <span className="block text-xs text-muted-foreground">suggested {q.est_difficulty}</span>
                  )}
                </TableCell>
                <TableCell className="whitespace-normal">
                  <div className="flex flex-wrap gap-1">
                    {q.status !== "draft" && <StatusBadge status={q.status} />}
                    {q.flags.length === 0 && q.scope_check !== "fail" ? (
                      <Badge variant="success">Checks passed</Badge>
                    ) : (
                      q.flags.map((f) => (
                        <Badge key={f} variant="warning">
                          {flagLabel(f)}
                        </Badge>
                      ))
                    )}
                    {q.blind_solve === "skipped" && <Badge variant="outline">Not solved</Badge>}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {editing && (
        <QuestionDialog
          topics={tree}
          question={editing as unknown as Question}
          onClose={() => {
            // Editing re-runs the code checks (format, scope, near-duplicates).
            recheck.mutate(editing.id);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function Filter({ id, label, value, onChange, children }: { id: string; label: string; value?: string; onChange: (v: string | undefined) => void; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <NativeSelect id={id} value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
        {children}
      </NativeSelect>
    </div>
  );
}
