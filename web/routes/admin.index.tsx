import type * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { AlertTriangle, Plus } from "lucide-react";
import { visibleNav } from "@/components/app-shell";
import { PageHeader, usePageTitle } from "@/components/page";
import { ScoreBar } from "@/components/score-bar";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatPercent, formatRelative, formatScore, PURPOSE_LABELS } from "@/lib/format";
import { can } from "@/lib/permissions";
import { dashboardQuery, type Dashboard, llmConfigQuery } from "@/lib/queries";

export const Route = createFileRoute("/admin/")({
  beforeLoad: ({ context }) => {
    const me = (context as { me?: Parameters<typeof visibleNav>[0] }).me;
    if (me && !can(me, "dashboard.view")) {
      const first = visibleNav(me)[0];
      if (first) throw redirect({ to: first.to });
    }
  },
  component: DashboardPage,
});

const FLAG_LABELS: Record<string, string> = { low_confidence: "Low AI confidence", integrity: "Integrity signals", evaluation_failed: "Evaluation failed" };

function DashboardPage() {
  usePageTitle("Dashboard");
  const { me } = Route.useRouteContext();
  if (!can(me, "dashboard.view")) {
    return (
      <>
        <PageHeader title="Welcome" />
        <EmptyState title="Your account has no permissions yet">Ask an administrator to give you a role.</EmptyState>
      </>
    );
  }
  return <DashboardContent />;
}

function DashboardContent() {
  const { me } = Route.useRouteContext();
  const q = useQuery(dashboardQuery);
  const canOpenSessions = can(me, "sessions.view");
  return (
    <>
      <PageHeader
        title="Dashboard"
        description="Activity across all tests."
        actions={
          can(me, "tests.manage") && (
            <Button asChild>
              <Link to="/admin/tests/new">
                <Plus aria-hidden /> New test
              </Link>
            </Button>
          )
        }
      />
      {q.isPending ? (
        <LoadingState label="Loading the dashboard" rows={6} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="grid gap-6 [&>*]:min-w-0">
          <Stats d={q.data} />
          <div className="grid gap-6 lg:grid-cols-2 [&>*]:min-w-0">
            <Flags d={q.data} canOpen={canOpenSessions} />
            <Activity d={q.data} canOpen={canOpenSessions} />
          </div>
          <div className="grid gap-6 lg:grid-cols-2 [&>*]:min-w-0">
            <TopicScores d={q.data} />
            <Models />
          </div>
          <TestsOverview d={q.data} />
        </div>
      )}
    </>
  );
}

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <Card className="gap-1 py-4">
      <CardContent className="grid gap-1">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="text-3xl font-semibold tabular-nums">{value}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}

function Stats({ d }: { d: Dashboard }) {
  return (
    <section aria-labelledby="stats-heading">
      <h2 id="stats-heading" className="sr-only">
        Key numbers
      </h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Tests taken this week" value={d.this_week.finished} hint={`${d.this_week.started} started`} />
        <Stat label="In progress now" value={d.in_progress} />
        <Stat label="Evaluated this week" value={d.this_week.evaluated} />
        <Stat label="Average score this week" value={d.this_week.avg_score === null ? "–" : `${formatScore(d.this_week.avg_score)}`} hint="out of 10" />
        <Stat label="Pass rate, last 30 days" value={formatPercent(d.last_30_days.pass_rate)} hint={`Pass = ${d.pass_score}/10 or more, ${d.last_30_days.evaluated} evaluated`} />
      </div>
    </section>
  );
}

function SessionLink({ id, canOpen, children }: { id: string; canOpen: boolean; children: React.ReactNode }) {
  return canOpen ? (
    <Link to="/admin/sessions/$sessionId" params={{ sessionId: id }} className="font-medium underline-offset-4 hover:underline">
      {children}
    </Link>
  ) : (
    <span className="font-medium">{children}</span>
  );
}

function Flags({ d, canOpen }: { d: Dashboard; canOpen: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Needs a look</CardTitle>
        <CardDescription>Low-confidence AI grades, sessions with many integrity signals, and failed evaluations.</CardDescription>
      </CardHeader>
      <CardContent>
        {d.flags.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing to review right now.</p>
        ) : (
          <ul className="grid gap-3">
            {d.flags.map((f) => (
              <li key={`${f.kind}-${f.session_id}`} className="flex gap-3">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                <div className="grid gap-0.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <SessionLink id={f.session_id} canOpen={canOpen}>
                      {f.person_name}
                    </SessionLink>
                    <Badge variant={f.kind === "evaluation_failed" ? "destructive" : "warning"}>{FLAG_LABELS[f.kind]}</Badge>
                  </div>
                  <span className="text-muted-foreground">
                    {f.test_title} · {f.detail} · {formatRelative(f.at)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function Activity({ d, canOpen }: { d: Dashboard; canOpen: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent activity</CardTitle>
      </CardHeader>
      <CardContent>
        {d.activity.length === 0 ? (
          <p className="text-sm text-muted-foreground">No sessions yet. Invite someone to a published test to get started.</p>
        ) : (
          <ul className="grid gap-3">
            {d.activity.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <SessionLink id={a.id} canOpen={canOpen}>
                  {a.person_name}
                </SessionLink>
                <StatusBadge status={a.status} />
                {a.overall_score !== null && <span className="tabular-nums">{formatScore(a.overall_score)}/10</span>}
                <span className="basis-full text-muted-foreground">
                  {a.test_title} · {formatRelative(a.at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function TopicScores({ d }: { d: Dashboard }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Average score by topic</CardTitle>
        <CardDescription>All evaluated sessions.</CardDescription>
      </CardHeader>
      <CardContent>
        {d.topics.length === 0 ? (
          <p className="text-sm text-muted-foreground">Scores appear here once sessions are evaluated.</p>
        ) : (
          <div className="grid gap-4">
            {d.topics.map((t) => (
              <ScoreBar key={t.topic_id} label={t.name} score={Math.round(t.avg_score * 10) / 10} detail={`${t.sessions} session${t.sessions === 1 ? "" : "s"}`} />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Models() {
  const q = useQuery(llmConfigQuery);
  return (
    <Card>
      <CardHeader>
        <CardTitle>AI agents</CardTitle>
        <CardDescription>
          Set with the LLM_DEFAULT, LLM_GENERATOR, LLM_GRADER and LLM_REPORTER variables (<code className="font-mono">provider:model</code>).
        </CardDescription>
      </CardHeader>
      <CardContent>
        {q.isPending ? (
          <LoadingState rows={2} />
        ) : q.isError ? (
          <ErrorState error={q.error} />
        ) : (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            {Object.entries(q.data.agents).map(([agent, model]) => (
              <div key={agent} className="contents">
                <dt className="capitalize text-muted-foreground">{agent}</dt>
                <dd className="font-mono text-xs break-all">{String(model)}</dd>
              </div>
            ))}
            <dt className="text-muted-foreground">AI Gateway</dt>
            <dd>{q.data.gateway || "Not configured"}</dd>
          </dl>
        )}
      </CardContent>
    </Card>
  );
}

function TestsOverview({ d }: { d: Dashboard }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Published tests</CardTitle>
      </CardHeader>
      <CardContent>
        {d.tests.length === 0 ? (
          <p className="text-sm text-muted-foreground">No published tests yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Test</TableHead>
                <TableHead>Purpose</TableHead>
                <TableHead className="text-right">Sessions</TableHead>
                <TableHead className="text-right">Evaluated</TableHead>
                <TableHead className="text-right">Average</TableHead>
                <TableHead className="text-right">Pass rate</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {d.tests.map((t) => (
                <TableRow key={t.id}>
                  <TableCell>
                    <Link to="/admin/tests/$testId" params={{ testId: t.id }} className="font-medium underline-offset-4 hover:underline">
                      {t.title}
                    </Link>
                  </TableCell>
                  <TableCell>{PURPOSE_LABELS[t.purpose] ?? t.purpose}</TableCell>
                  <TableCell className="text-right tabular-nums">{t.sessions}</TableCell>
                  <TableCell className="text-right tabular-nums">{t.evaluated}</TableCell>
                  <TableCell className="text-right tabular-nums">{t.avg_score === null ? "–" : formatScore(t.avg_score)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatPercent(t.pass_rate)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
