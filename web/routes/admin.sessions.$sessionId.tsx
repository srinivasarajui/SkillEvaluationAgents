import type * as React from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { CopyField } from "@/components/copy-field";
import { Field } from "@/components/field";
import { MailStatus } from "@/components/mail-status";
import { Markdown } from "@/components/markdown";
import { PageHeader, usePageTitle } from "@/components/page";
import { type ReportData, ReportView } from "@/components/report-view";
import { ErrorState, LoadingState, NoAccess } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CalibrationLog, EndStateNotice, endKindLabel, ExposureInfo } from "@/features/sessions/lifecycle";
import { api, errorMessage, requestJson, unwrap } from "@/lib/api";
import { END_REASON_LABELS, FOCUS_LABELS, formatDateTime, formatPercent, TYPE_LABELS } from "@/lib/format";
import { can } from "@/lib/permissions";
import { sessionQuery, type SessionDetail } from "@/lib/queries";

export const Route = createFileRoute("/admin/sessions/$sessionId")({ component: SessionPage });

type Item = SessionDetail["items"][number];

function SessionPage() {
  const { sessionId } = Route.useParams();
  const { me } = Route.useRouteContext();
  const allowed = can(me, "sessions.view");
  const q = useQuery({
    ...sessionQuery(sessionId),
    enabled: allowed,
    refetchInterval: (query) => (["evaluating", "completed"].includes(query.state.data?.session.status ?? "") ? 3000 : false),
  });
  const queryClient = useQueryClient();
  const [confirmRegrade, setConfirmRegrade] = useState(false);
  usePageTitle(q.data ? `${q.data.person?.name ?? "Session"}: ${q.data.test.title}` : "Session");
  const reevaluate = useMutation({
    mutationFn: (regrade: boolean) =>
      regrade
        ? requestJson(`/api/admin/sessions/${encodeURIComponent(sessionId)}/reevaluate?regrade=true`, { body: {} })
        : unwrap(api.admin.sessions[":id"].reevaluate.$post({ param: { id: sessionId } })),
    onSuccess: () => {
      toast("Evaluation started. This page updates when it finishes.");
      void queryClient.invalidateQueries({ queryKey: ["sessions", sessionId] });
    },
    onError: (e) => toast(errorMessage(e)),
  });

  if (!allowed) return <NoAccess what="results" />;
  const back = q.data ? (
    <Link to="/admin/tests/$testId" params={{ testId: q.data.test.id }} className="inline-flex items-center gap-1 text-sm text-muted-foreground underline-offset-4 hover:underline">
      <ArrowLeft className="size-4" aria-hidden /> {q.data.test.title}
    </Link>
  ) : null;
  if (q.isPending) {
    return (
      <>
        <PageHeader title="Session" />
        <LoadingState label="Loading the session" rows={6} />
      </>
    );
  }
  if (q.isError) {
    return (
      <>
        <PageHeader title="Session" />
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </>
    );
  }
  const d = q.data;
  const s = d.session;
  const person = d.person as { id: string; name: string; email: string; kind: string; has_account: number } | null;
  const canReview = can(me, "sessions.review");
  const evaluating = s.status === "evaluating" || s.status === "completed";
  const reEvaluable = ["completed", "evaluated", "failed"].includes(s.status);
  return (
    <>
      <PageHeader
        back={back}
        title={
          <span className="flex flex-wrap items-center gap-3">
            {person?.name ?? "Session"} <StatusBadge status={s.status} />
          </span>
        }
        description={
          <>
            {person?.email} · {person?.kind} · started {formatDateTime(s.started_at)}
            {s.end_kind ? ` · ${endKindLabel(s.end_kind)}` : s.end_reason ? ` · ${END_REASON_LABELS[s.end_reason] ?? s.end_reason}` : ""}
          </>
        }
        actions={
          canReview &&
          reEvaluable && (
            <>
              <Button variant="outline" disabled={reevaluate.isPending || evaluating} onClick={() => reevaluate.mutate(false)}>
                <RefreshCw aria-hidden /> Re-evaluate
              </Button>
              <Button variant="outline" disabled={reevaluate.isPending || evaluating} onClick={() => setConfirmRegrade(true)}>
                Re-grade AI answers
              </Button>
            </>
          )
        }
      />
      <div className="grid gap-6 [&>*]:min-w-0">
        <p className="sr-only" role="status" aria-live="polite">
          {evaluating ? "Evaluation in progress." : s.status === "evaluated" ? "Evaluation finished." : ""}
        </p>
        {evaluating && (
          <Alert variant="info">
            <AlertTitle>Evaluating</AlertTitle>
            <AlertDescription>Grading and the report are being prepared. This page updates by itself.</AlertDescription>
          </Alert>
        )}
        {s.error && (
          <Alert variant="destructive">
            <AlertTitle>The evaluation failed</AlertTitle>
            <AlertDescription>{s.error}</AlertDescription>
          </Alert>
        )}
        <EndStateNotice session={s} items={d.items} />
        {person && !person.has_account && can(me, "invitations.manage") && <AccountCard personId={person.id} name={person.name} email={person.email} sessionId={sessionId} />}
        <Card>
          <CardContent>
            <ReportView data={d as unknown as ReportData} audience="staff" purpose={d.test.purpose} />
          </CardContent>
        </Card>
        <Evidence items={d.items} canReview={canReview && reEvaluable} sessionId={sessionId} />
        <CalibrationLog calibration={d.calibration} items={d.items} />
        <ExposureInfo exposure={d.exposure} session={s} items={d.items} />
        <Integrity events={d.events as { type: string; detail: string; occurred_at: string }[]} />
      </div>
      <AlertDialog open={confirmRegrade} onOpenChange={setConfirmRegrade}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Re-grade all AI-graded answers?</AlertDialogTitle>
            <AlertDialogDescription>The AI grades written, coding and follow-up answers again, then scores and the report are recomputed. Scores you set by hand are kept.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => reevaluate.mutate(true)}>Re-grade</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function AccountCard({ personId, name, email, sessionId }: { personId: string; name: string; email: string; sessionId: string }) {
  const queryClient = useQueryClient();
  const give = useMutation({
    mutationFn: () => unwrap(api.admin.people[":id"].account.$post({ param: { id: personId }, json: { notify: true } })),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["sessions", sessionId] }),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{name} takes tests by private link</CardTitle>
        <CardDescription>Give them an account to see their tests and results under My tests.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {give.isSuccess ? (
          <>
            {give.data.accept_url && <CopyField label="Account invitation link" value={give.data.accept_url} />}
            <MailStatus email={give.data.email} to={email} />
          </>
        ) : (
          <>
            {give.isError && (
              <p role="alert" className="text-sm text-destructive">
                {errorMessage(give.error)}
              </p>
            )}
            <Button variant="outline" className="w-fit" disabled={give.isPending} onClick={() => give.mutate()}>
              {give.isPending ? "Creating…" : "Give them an account"}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function answerText(i: Item): React.ReactNode {
  const r = i.response as Record<string, unknown> | null;
  const c = i.content as Record<string, unknown>;
  const list = (x: unknown) => (Array.isArray(x) ? (x as string[]) : []);
  if (!r) return <span className="text-muted-foreground">No answer</span>;
  switch (i.type) {
    case "mcq_single":
      return typeof r.selected === "number" ? <Markdown text={list(c.options)[r.selected]} inlineOnly /> : <span className="text-muted-foreground">No answer</span>;
    case "mcq_multi": {
      const sel = Array.isArray(r.selected) ? (r.selected as number[]) : [];
      return sel.length ? (
        <ul className="ml-5 list-disc">
          {sel.map((k) => (
            <li key={k}>
              <Markdown text={list(c.options)[k]} inlineOnly />
            </li>
          ))}
        </ul>
      ) : (
        <span className="text-muted-foreground">No answer</span>
      );
    }
    case "matching": {
      const m = Array.isArray(r.matches) ? (r.matches as (number | null)[]) : [];
      return (
        <ul className="grid gap-0.5">
          {list(c.left).map((l, k) => (
            <li key={k}>
              {l} → {m[k] === null || m[k] === undefined ? <span className="text-muted-foreground">no match</span> : list(c.right)[m[k]!]}
            </li>
          ))}
        </ul>
      );
    }
    case "ordering": {
      const o = Array.isArray(r.order) ? (r.order as number[]) : [];
      return (
        <ol className="ml-5 list-decimal">
          {o.map((k) => (
            <li key={k}>{list(c.items)[k]}</li>
          ))}
        </ol>
      );
    }
    case "coding":
      return <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-sm">{String(r.code ?? "")}</pre>;
    default:
      return <Markdown text={String(r.text ?? "")} />;
  }
}

function Evidence({ items, canReview, sessionId }: { items: Item[]; canReview: boolean; sessionId: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Questions and answers</CardTitle>
        <CardDescription>Every question asked, the answer given, and how it was graded. Follow-ups are indented.</CardDescription>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No questions were answered.</p>
        ) : (
          <ol className="grid gap-4">
            {items.map((i) => (
              <li key={i.id} className={i.parent_item_id ? "ml-4 border-l-2 pl-4 sm:ml-8" : ""}>
                <article aria-labelledby={`item-${i.id}`} className="grid gap-3 rounded-md border p-4">
                  <header className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <h3 id={`item-${i.id}`} className="text-sm font-semibold text-foreground">
                      #{i.seq} {i.parent_item_id ? "Follow-up" : (TYPE_LABELS[i.type] ?? i.type)}
                    </h3>
                    <span>
                      {i.topic}
                      {i.subtopic ? ` / ${i.subtopic}` : ""} · {FOCUS_LABELS[i.focus] ?? i.focus} · difficulty {i.difficulty}
                    </span>
                    <StatusBadge status={i.status} />
                  </header>
                  <Markdown text={i.prompt} />
                  <div className="grid gap-1 text-sm">
                    <span className="font-medium">Answer</span>
                    <div>{answerText(i)}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">Score: {formatPercent(i.score)}</span>
                    {i.graded_by && <Badge variant={i.graded_by === "human" ? "info" : "secondary"}>{i.graded_by === "ai" ? "AI" : i.graded_by === "auto" ? "Automatic" : "Reviewer"}</Badge>}
                    {i.graded_by === "ai" && i.confidence !== null && (
                      <span className={i.confidence < 0.6 ? "text-warning" : "text-muted-foreground"}>confidence {formatPercent(i.confidence)}</span>
                    )}
                  </div>
                  {i.feedback && <p className="text-sm text-muted-foreground">{i.feedback}</p>}
                  {canReview && (i.status === "answered" || i.status === "graded") && <Override item={i} sessionId={sessionId} />}
                </article>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

const overrideSchema = z.object({
  score: z.string().regex(/^\d{1,3}$/, "Enter 0 to 100").refine((v) => Number(v) <= 100, "Enter 0 to 100"),
  feedback: z.string().trim().max(5000),
});

function Override({ item, sessionId }: { item: Item; sessionId: string }) {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const form = useForm<z.infer<typeof overrideSchema>>({
    resolver: zodResolver(overrideSchema),
    defaultValues: { score: item.score === null ? "" : String(Math.round(item.score * 100)), feedback: "" },
  });
  const save = useMutation({
    mutationFn: (v: z.infer<typeof overrideSchema>) =>
      unwrap(api.admin.items[":id"].$patch({ param: { id: item.id }, json: { score: Number(v.score) / 100, ...(v.feedback ? { feedback: v.feedback } : {}) } })),
    onSuccess: () => {
      toast("Score updated");
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["sessions", sessionId] });
    },
  });
  if (!open)
    return (
      <Button variant="outline" size="sm" className="w-fit" onClick={() => setOpen(true)}>
        Override score
      </Button>
    );
  const { errors } = form.formState;
  return (
    <form className="grid gap-3 rounded-md bg-muted/50 p-3 sm:grid-cols-[8rem_1fr_auto] sm:items-end" noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))}>
      <Field label="Score (%)" error={errors.score?.message}>
        <Input type="number" inputMode="numeric" min={0} max={100} autoFocus {...form.register("score")} />
      </Field>
      <Field label="Reviewer note" optional>
        <Input {...form.register("feedback")} />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      {save.isError && (
        <p role="alert" className="text-sm text-destructive sm:col-span-3">
          {errorMessage(save.error)}
        </p>
      )}
    </form>
  );
}

const EVENT_LABELS: Record<string, string> = {
  blur: "Left the window",
  focus: "Came back",
  paste: "Pasted",
  copy: "Copied",
  visibility_hidden: "Switched tab",
  fullscreen_exit: "Left full screen",
};

function Integrity({ events }: { events: { type: string; detail: string; occurred_at: string }[] }) {
  const counts = events.reduce<Record<string, number>>((a, e) => ({ ...a, [e.type]: (a[e.type] ?? 0) + 1 }), {});
  return (
    <Card>
      <CardHeader>
        <CardTitle>Integrity signals</CardTitle>
        <CardDescription>Context for reviewers. They never change the score.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">None recorded.</p>
        ) : (
          <>
            <ul className="flex flex-wrap gap-2">
              {Object.entries(counts).map(([k, v]) => (
                <li key={k}>
                  <Badge variant="outline">
                    {EVENT_LABELS[k] ?? k}: {v}
                  </Badge>
                </li>
              ))}
            </ul>
            <details>
              <summary className="cursor-pointer text-sm font-medium">Show all {events.length}</summary>
              <Table className="mt-2">
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>What</TableHead>
                    <TableHead>Detail</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {events.map((e, k) => (
                    <TableRow key={k}>
                      <TableCell className="tabular-nums">{formatDateTime(e.occurred_at)}</TableCell>
                      <TableCell>{EVENT_LABELS[e.type] ?? e.type}</TableCell>
                      <TableCell className="text-muted-foreground">{e.detail || "–"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </details>
          </>
        )}
      </CardContent>
    </Card>
  );
}
