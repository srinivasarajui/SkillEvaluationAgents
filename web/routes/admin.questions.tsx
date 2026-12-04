import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Bot, MoreHorizontal, Plus, Sparkles } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { PageHeader, usePageTitle } from "@/components/page";
import { EmptyState, ErrorState, LoadingState, NoAccess } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useBulkReview } from "@/features/bank/drafts-panel";
import { GenerateDialog } from "@/features/questions/generate-dialog";
import { QuestionDialog } from "@/features/questions/question-dialog";
import { RecheckScopeButton } from "@/features/scope/recheck-button";
import { ScopeBadge } from "@/features/scope/scope-badge";
import { api, errorMessage, unwrap } from "@/lib/api";
import { FOCUS_LABELS, QUESTION_TYPES, SOURCE_LABELS, TYPE_LABELS } from "@/lib/format";
import { can } from "@/lib/permissions";
import { type Question, questionsQuery, topicsQuery } from "@/lib/queries";

const search = z.object({
  topic_id: z.string().optional(),
  subtopic_id: z.string().optional(),
  type: z.enum(QUESTION_TYPES).optional(),
  status: z.enum(["draft", "active", "retired"]).optional(),
  source: z.enum(["manual", "ai", "ai_live"]).optional(),
});

export const Route = createFileRoute("/admin/questions")({ validateSearch: search, component: QuestionsPage });

function QuestionsPage() {
  usePageTitle("Question bank");
  const { me } = Route.useRouteContext();
  if (!can(me, "questions.manage")) return <NoAccess what="the question bank" />;
  return <Bank canReview={can(me, "questions.review")} />;
}

function Bank({ canReview }: { canReview: boolean }) {
  const { me } = Route.useRouteContext();
  const filters = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const topics = useQuery(topicsQuery);
  const questions = useQuery(questionsQuery(filters));
  const [dialog, setDialog] = useState<{ kind: "new" } | { kind: "edit"; q: Question } | { kind: "generate" } | null>(null);
  const [deleting, setDeleting] = useState<Question | null>(null);
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [level, setLevel] = useState("");
  const bulk = useBulkReview(() => setSelected(new Set()));
  const tree = topics.data?.topics ?? [];
  const names = new Map(tree.flatMap((t) => [[t.id, t.name] as const, ...t.subtopics.map((s) => [s.id, s.name] as const)]));
  const subtopics = tree.find((t) => t.id === filters.topic_id)?.subtopics ?? [];

  const setFilter = (patch: Partial<z.infer<typeof search>>) => {
    setSelected(new Set());
    return navigate({ search: (prev) => Object.fromEntries(Object.entries({ ...prev, ...patch }).filter(([, v]) => v)) as z.infer<typeof search>, replace: true });
  };

  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "draft" | "active" | "retired" }) => unwrap(api.admin.questions[":id"].$patch({ param: { id }, json: { status } })),
    onSuccess: (r) => {
      toast(r.question.status === "active" ? "Activated" : r.question.status === "retired" ? "Retired" : "Moved to drafts");
      void queryClient.invalidateQueries({ queryKey: ["questions"] });
    },
    onError: (e) => toast(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: (id: string) => unwrap(api.admin.questions[":id"].$delete({ param: { id } })),
    onSuccess: () => {
      toast("Question deleted");
      void queryClient.invalidateQueries({ queryKey: ["questions"] });
      void queryClient.invalidateQueries({ queryKey: ["topics"] });
    },
    onError: (e) => toast(errorMessage(e)),
  });

  const noTopics = topics.isSuccess && tree.length === 0;
  return (
    <>
      <PageHeader
        title="Question bank"
        description="Questions tests draw from. AI drafts wait here until you activate them."
        actions={
          !noTopics && (
            <>
              <RecheckScopeButton topicId={filters.subtopic_id ?? filters.topic_id} />
              {can(me, "agents.use") && (
                <Button variant="outline" asChild>
                  <Link to="/admin/agents" search={{ mode: "question_author" }}>
                    <Bot aria-hidden /> Ask the assistant
                  </Link>
                </Button>
              )}
              <Button variant="outline" onClick={() => setDialog({ kind: "generate" })} disabled={!topics.isSuccess}>
                <Sparkles aria-hidden /> Generate with AI
              </Button>
              <Button onClick={() => setDialog({ kind: "new" })} disabled={!topics.isSuccess}>
                <Plus aria-hidden /> New question
              </Button>
            </>
          )
        }
      />
      <section aria-label="Filters" className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <div className="grid gap-1.5">
          <Label htmlFor="f-topic">Topic</Label>
          <NativeSelect id="f-topic" value={filters.topic_id ?? ""} onChange={(e) => setFilter({ topic_id: e.target.value || undefined, subtopic_id: undefined })}>
            <option value="">All topics</option>
            {tree.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="f-sub">Sub-topic</Label>
          <NativeSelect id="f-sub" value={filters.subtopic_id ?? ""} disabled={!filters.topic_id} onChange={(e) => setFilter({ subtopic_id: e.target.value || undefined })}>
            <option value="">All</option>
            {subtopics.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="f-type">Type</Label>
          <NativeSelect id="f-type" value={filters.type ?? ""} onChange={(e) => setFilter({ type: (e.target.value || undefined) as never })}>
            <option value="">All types</option>
            {QUESTION_TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABELS[t]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="f-status">Status</Label>
          <NativeSelect id="f-status" value={filters.status ?? ""} onChange={(e) => setFilter({ status: (e.target.value || undefined) as never })}>
            <option value="">Any status</option>
            <option value="draft">Draft</option>
            <option value="active">Active</option>
            <option value="retired">Retired</option>
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="f-source">Source</Label>
          <NativeSelect id="f-source" value={filters.source ?? ""} onChange={(e) => setFilter({ source: (e.target.value || undefined) as never })}>
            <option value="">Any source</option>
            {Object.entries(SOURCE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </NativeSelect>
        </div>
      </section>

      {!noTopics && (
        <div role="toolbar" aria-label="Bulk actions" className="mb-3 flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2">
          <span className="px-1 text-sm text-muted-foreground" aria-live="polite">
            {selected.size ? `${selected.size} selected` : "Select questions to act on several at once"}
          </span>
          {canReview && (
            <>
              <Button size="sm" disabled={!selected.size || bulk.isPending} onClick={() => bulk.mutate({ action: "approve", ids: [...selected] })}>
                Approve
              </Button>
              <Button size="sm" variant="outline" disabled={!selected.size || bulk.isPending} onClick={() => bulk.mutate({ action: "reject", ids: [...selected] })}>
                Reject drafts
              </Button>
            </>
          )}
          <Button size="sm" variant="outline" disabled={!selected.size || bulk.isPending} onClick={() => bulk.mutate({ action: "retire", ids: [...selected] })}>
            Retire
          </Button>
          <Button size="sm" variant="outline" disabled={!selected.size || bulk.isPending} onClick={() => bulk.mutate({ action: "to_draft", ids: [...selected] })}>
            Move to drafts
          </Button>
          <div className="flex items-center gap-1">
            <Label htmlFor="q-setlevel" className="sr-only">New level for selected drafts</Label>
            <NativeSelect id="q-setlevel" className="w-32" value={level} onChange={(e) => setLevel(e.target.value)}>
              <option value="">Set level…</option>
              {[1, 2, 3, 4, 5].map((l) => (
                <option key={l} value={String(l)}>
                  Level {l}
                </option>
              ))}
            </NativeSelect>
            <Button size="sm" variant="outline" disabled={!selected.size || !level || bulk.isPending} onClick={() => bulk.mutate({ action: "set_level", ids: [...selected], difficulty: Number(level) })}>
              Apply
            </Button>
          </div>
          <Link to="/admin/bank" search={{ tab: "drafts" }} className="ml-auto px-1 text-sm underline-offset-4 hover:underline">
            Review drafts with their checks
          </Link>
        </div>
      )}
      {noTopics ? (
        <EmptyState title="Add topics first">Questions belong to a topic. Create one on the Topics page.</EmptyState>
      ) : questions.isPending || topics.isPending ? (
        <LoadingState label="Loading questions" rows={6} />
      ) : questions.isError ? (
        <ErrorState error={questions.error} onRetry={() => questions.refetch()} />
      ) : topics.isError ? (
        <ErrorState error={topics.error} onRetry={() => topics.refetch()} />
      ) : questions.data.questions.length === 0 ? (
        <EmptyState
          title={Object.keys(filters).length ? "No questions match these filters" : "The bank is empty"}
          action={
            <Button variant="outline" onClick={() => setDialog({ kind: "generate" })}>
              <Sparkles aria-hidden /> Generate with AI
            </Button>
          }
        >
          Write questions yourself or let the AI draft some for you to review.
        </EmptyState>
      ) : (
        <Table>
          <caption className="sr-only">Questions ({questions.data.questions.length})</caption>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8">
                <Checkbox
                  aria-label="Select all shown"
                  checked={questions.data.questions.length > 0 && questions.data.questions.every((q) => selected.has(q.id))}
                  onCheckedChange={(c) => setSelected(c === true ? new Set(questions.data.questions.map((q) => q.id)) : new Set())}
                />
              </TableHead>
              <TableHead className="w-[45%]">Question</TableHead>
              <TableHead>Topic</TableHead>
              <TableHead>Type</TableHead>
              <TableHead className="text-right">Difficulty</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {questions.data.questions.map((q) => (
              <TableRow key={q.id} data-state={selected.has(q.id) ? "selected" : undefined}>
                <TableCell>
                  <Checkbox
                    aria-label={`Select: ${String(q.prompt).slice(0, 60)}`}
                    checked={selected.has(q.id)}
                    onCheckedChange={(c) =>
                      setSelected((prev) => {
                        const next = new Set(prev);
                        if (c === true) next.add(q.id);
                        else next.delete(q.id);
                        return next;
                      })
                    }
                  />
                </TableCell>
                <TableCell className="max-w-0 whitespace-normal">
                  <button type="button" className="line-clamp-2 text-left font-medium underline-offset-4 hover:underline" onClick={() => setDialog({ kind: "edit", q })}>
                    {String(q.prompt)}
                  </button>
                </TableCell>
                <TableCell>
                  {names.get(q.topic_id) ?? "–"}
                  {q.subtopic_id && <span className="block text-xs text-muted-foreground">{names.get(q.subtopic_id)}</span>}
                </TableCell>
                <TableCell>
                  {TYPE_LABELS[q.type] ?? q.type}
                  <span className="block text-xs text-muted-foreground">{FOCUS_LABELS[String(q.focus)] ?? String(q.focus)}</span>
                </TableCell>
                <TableCell className="text-right tabular-nums">{String(q.difficulty)}</TableCell>
                <TableCell>
                  <span className="flex flex-wrap gap-1">
                    <StatusBadge status={q.status} />
                    <ScopeBadge status={q.scope_check} />
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {SOURCE_LABELS[q.source] ?? q.source} · used {q.times_used}×
                  </span>
                </TableCell>
                <TableCell className="text-right">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label="Question actions">
                        <MoreHorizontal aria-hidden />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setDialog({ kind: "edit", q })}>Edit</DropdownMenuItem>
                      {q.status !== "active" && <DropdownMenuItem onSelect={() => setStatus.mutate({ id: q.id, status: "active" })}>Activate</DropdownMenuItem>}
                      {q.status !== "retired" && <DropdownMenuItem onSelect={() => setStatus.mutate({ id: q.id, status: "retired" })}>Retire</DropdownMenuItem>}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(q)}>
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {dialog?.kind === "new" && <QuestionDialog topics={tree} defaults={filters} onClose={() => setDialog(null)} />}
      {dialog?.kind === "edit" && <QuestionDialog topics={tree} question={dialog.q} onClose={() => setDialog(null)} />}
      {dialog?.kind === "generate" && (
        <GenerateDialog topics={tree} defaults={filters} onClose={() => setDialog(null)} onGenerated={(topic_id) => setFilter({ topic_id, status: "draft", subtopic_id: undefined })} />
      )}
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this question?</AlertDialogTitle>
            <AlertDialogDescription>Questions already used in a session can't be deleted; retire them instead.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction destructive onClick={() => deleting && del.mutate(deleting.id)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
