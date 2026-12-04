import type * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, MoreHorizontal, Pencil } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CopyField } from "@/components/copy-field";
import { MailStatus } from "@/components/mail-status";
import { PageHeader, usePageTitle } from "@/components/page";
import { EmptyState, ErrorState, LoadingState, NoAccess } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LEVEL_LABELS, type ProctoringLevel } from "@/features/proctoring/labels";
import { TestScopePanel } from "@/features/scope/test-scope-panel";
import { InviteForm } from "@/features/tests/invite-form";
import { api, errorMessage, unwrap } from "@/lib/api";
import { formatDate, formatScore, PURPOSE_LABELS, RECOMMENDATION_LABELS, SOURCE_MODE_LABELS, surpriseLabel, TYPE_LABELS, VISIBILITY_LABELS } from "@/lib/format";
import { can } from "@/lib/permissions";
import { testQuery, testSessionsQuery } from "@/lib/queries";

export const Route = createFileRoute("/admin/tests/$testId/")({ component: TestPage });

type Confirm = "publish" | "archive" | "delete" | null;

function TestPage() {
  const { testId } = Route.useParams();
  const { me } = Route.useRouteContext();
  const allowed = can(me, "tests.manage", "tests.publish", "invitations.manage", "sessions.view", "dashboard.view");
  const q = useQuery({ ...testQuery(testId), enabled: allowed });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<Confirm>(null);
  usePageTitle(q.data?.test.title ?? "Test");

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["tests"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const publish = useMutation({
    mutationFn: () => unwrap(api.admin.tests[":id"].publish.$post({ param: { id: testId } })),
    onSuccess: () => {
      toast("Published. You can invite people now.");
      refresh();
    },
    onError: (e) => toast(errorMessage(e)),
  });
  const archive = useMutation({
    mutationFn: () => unwrap(api.admin.tests[":id"].archive.$post({ param: { id: testId } })),
    onSuccess: () => {
      toast("Archived");
      refresh();
    },
    onError: (e) => toast(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => unwrap(api.admin.tests[":id"].$delete({ param: { id: testId } })),
    onSuccess: async () => {
      toast("Draft deleted");
      queryClient.removeQueries({ queryKey: ["tests", testId] });
      refresh();
      await navigate({ to: "/admin/tests" });
    },
    onError: (e) => toast(errorMessage(e)),
  });

  if (!allowed) return <NoAccess what="tests" />;
  const back = (
    <Link to="/admin/tests" className="inline-flex items-center gap-1 text-sm text-muted-foreground underline-offset-4 hover:underline">
      <ArrowLeft className="size-4" aria-hidden /> Tests
    </Link>
  );
  if (q.isPending) {
    return (
      <>
        <PageHeader title="Test" back={back} />
        <LoadingState label="Loading the test" />
      </>
    );
  }
  if (q.isError) {
    return (
      <>
        <PageHeader title="Test" back={back} />
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </>
    );
  }
  const t = q.data.test;
  const isDraft = t.status === "draft";
  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            {t.title} <StatusBadge status={t.status} />
          </span>
        }
        back={back}
        description={`${PURPOSE_LABELS[t.purpose]} · ${t.duration_minutes} minutes · up to ${t.max_questions} questions`}
        actions={
          <>
            {isDraft && can(me, "tests.manage") && (
              <Button variant="outline" asChild>
                <Link to="/admin/tests/$testId/edit" params={{ testId }}>
                  <Pencil aria-hidden /> Edit
                </Link>
              </Button>
            )}
            {isDraft && can(me, "tests.publish") && (
              <Button onClick={() => setConfirm("publish")} disabled={publish.isPending}>
                {publish.isPending ? "Publishing…" : "Publish"}
              </Button>
            )}
            {((t.status !== "archived" && can(me, "tests.publish")) || (isDraft && can(me, "tests.manage"))) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label="More test actions">
                    <MoreHorizontal aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {t.status !== "archived" && can(me, "tests.publish") && <DropdownMenuItem onSelect={() => setConfirm("archive")}>Archive</DropdownMenuItem>}
                  {isDraft && can(me, "tests.manage") && (
                    <DropdownMenuItem variant="destructive" onSelect={() => setConfirm("delete")}>
                      Delete draft
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        }
      />
      <div className="grid gap-6 [&>*]:min-w-0">
        <Card>
          <CardHeader>
            <CardTitle>Setup</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            {t.description && <p className="text-sm">{t.description}</p>}
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
              <Meta label="Topics">
                {t.topics.map((x) => (
                  <span key={x.topic_id} className="block">
                    {x.name} <span className="text-muted-foreground">×{x.weight}</span>
                    {x.subtopics.length > 0 && <span className="text-muted-foreground"> ({x.subtopics.map((s) => s.name).join(", ")})</span>}
                  </span>
                ))}
              </Meta>
              <Meta label="Question types">{t.question_types.map((x) => TYPE_LABELS[x] ?? x).join(", ")}</Meta>
              <Meta label="Questions from">{SOURCE_MODE_LABELS[t.source_mode]}</Meta>
              <Meta label="Starting difficulty">{t.start_difficulty} of 5</Meta>
              <Meta label="Follow-ups">{t.followups_enabled ? `Up to ${t.max_followups} per question` : "None"}</Meta>
              <Meta label="Report for the person">{VISIBILITY_LABELS[t.report_visibility]}</Meta>
              <Meta label="Proctoring">{LEVEL_LABELS[(t.proctoring_level ?? "off") as ProctoringLevel] ?? t.proctoring_level}</Meta>
              <Meta label="Surprise questions">{surpriseLabel(t.surprise_rate)}</Meta>
            </dl>
          </CardContent>
        </Card>

        {can(me, "tests.manage", "topics.manage", "questions.manage", "questions.review") && (
          <TestScopePanel testId={testId} canEdit={isDraft && can(me, "tests.manage")} />
        )}

        {t.status === "published" && can(me, "invitations.manage") && <InviteForm testId={testId} />}
        {isDraft && <p className="text-sm text-muted-foreground">Publish the test to invite people. After publishing it can no longer be edited.</p>}

        {can(me, "sessions.view", "invitations.manage") && <Sessions testId={testId} />}
      </div>

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === "publish" ? "Publish this test?" : confirm === "archive" ? "Archive this test?" : "Delete this draft?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "publish"
                ? "People can then be invited. A published test can't be edited."
                : confirm === "archive"
                  ? "No new invitations can be sent. Sessions and results stay."
                  : "This can't be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              destructive={confirm === "delete"}
              onClick={() => (confirm === "publish" ? publish.mutate() : confirm === "archive" ? archive.mutate() : remove.mutate())}
            >
              {confirm === "publish" ? "Publish" : confirm === "archive" ? "Archive" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

interface SessionRow {
  id: string;
  status: string;
  delivery: string;
  invite_expires_at: string;
  overall_score: number | null;
  error: string | null;
  person_id: string;
  person_name: string;
  person_email: string;
  person_kind: string;
  person_has_account: number;
  recommendation: string | null;
  questions: number;
  created_at: string;
}

function Sessions({ testId }: { testId: string }) {
  const { me } = Route.useRouteContext();
  const q = useQuery(testSessionsQuery(testId));
  const queryClient = useQueryClient();
  const [account, setAccount] = useState<{ name: string; email: string; accept_url: string | null; status: string; mail: { channel: string; sent: boolean } | null } | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => unwrap(api.admin.sessions[":id"].revoke.$post({ param: { id } })),
    onSuccess: () => {
      toast("Invitation revoked");
      void queryClient.invalidateQueries({ queryKey: ["tests", testId, "sessions"] });
    },
    onError: (e) => toast(errorMessage(e)),
  });
  const giveAccount = useMutation({
    mutationFn: (s: SessionRow) => unwrap(api.admin.people[":id"].account.$post({ param: { id: s.person_id }, json: { notify: true } })),
    onSuccess: (r, s) => {
      setAccount({ name: s.person_name, email: s.person_email, accept_url: r.accept_url, status: r.status, mail: r.email });
      void queryClient.invalidateQueries({ queryKey: ["tests", testId, "sessions"] });
    },
    onError: (e) => toast(errorMessage(e)),
  });
  const rows = (q.data?.sessions ?? []) as unknown as SessionRow[];
  // Scores and results need sessions.view; invitation managers see who was invited and the status.
  const results = can(me, "sessions.view");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sessions</CardTitle>
      </CardHeader>
      <CardContent>
        {q.isPending ? (
          <LoadingState label="Loading sessions" />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="No one invited yet">Invitations and their results appear here.</EmptyState>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Person</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Questions</TableHead>
                {results && <TableHead className="text-right">Score</TableHead>}
                {results && <TableHead>Recommendation</TableHead>}
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((s) => (
                <TableRow key={s.id}>
                  <TableCell>
                    {can(me, "sessions.view") ? (
                      <Link to="/admin/sessions/$sessionId" params={{ sessionId: s.id }} className="font-medium underline-offset-4 hover:underline">
                        {s.person_name}
                      </Link>
                    ) : (
                      <span className="font-medium">{s.person_name}</span>
                    )}
                    <span className="block text-xs text-muted-foreground">
                      {s.person_email} · {s.person_kind} · {s.delivery === "account" ? "account" : "link"}
                    </span>
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={s.status} />
                    {s.status === "invited" && <span className="block text-xs text-muted-foreground">until {formatDate(s.invite_expires_at)}</span>}
                    {results && s.error && <span className="block text-xs text-destructive">{s.error}</span>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{s.questions}</TableCell>
                  {results && <TableCell className="text-right tabular-nums">{s.overall_score === null ? "–" : `${formatScore(s.overall_score)}/10`}</TableCell>}
                  {results && <TableCell>{s.recommendation ? (RECOMMENDATION_LABELS[s.recommendation] ?? s.recommendation) : "–"}</TableCell>}
                  <TableCell className="text-right">
                    {can(me, "invitations.manage") && (s.status === "invited" || !s.person_has_account) && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${s.person_name}`}>
                            <MoreHorizontal aria-hidden />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {s.status === "invited" && <DropdownMenuItem onSelect={() => revoke.mutate(s.id)}>Revoke invitation</DropdownMenuItem>}
                          {!s.person_has_account && <DropdownMenuItem onSelect={() => giveAccount.mutate(s)}>Give them an account</DropdownMenuItem>}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      <Dialog open={!!account} onOpenChange={(o) => !o && setAccount(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Account for {account?.name}</DialogTitle>
            <DialogDescription>
              {account?.status === "has_account" ? "They already had an account; their tests now show under My tests." : "Once they accept, their tests and results show under My tests."}
            </DialogDescription>
          </DialogHeader>
          {account?.accept_url && <CopyField label="Account invitation link" value={account.accept_url} />}
          {account && <MailStatus email={account.mail} to={account.email} />}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
