import type * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { visibleNav } from "@/components/app-shell";
import { PageHeader, usePageTitle } from "@/components/page";
import { MugguThumb, TopicMark } from "@/components/muggu";
import { scoreRadius, topicHue } from "@/components/muggu-model";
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
  // Live rows refresh in place every 15 seconds; rows are keyed by session and the columns never move.
  const q = useQuery({ ...dashboardQuery, refetchInterval: 15_000 });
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
        <div className="grid gap-8 [&>*]:min-w-0">
          <Overview d={q.data} />
          <NeedsReview d={q.data} canOpen={canOpenSessions} />
          <LiveSessions d={q.data} canOpen={canOpenSessions} />
          <div className="grid gap-6 lg:grid-cols-2 [&>*]:min-w-0">
            <Activity d={q.data} canOpen={canOpenSessions} />
            <Models />
          </div>
          <TestsOverview d={q.data} />
        </div>
      )}
    </>
  );
}

/** The top row: one band, four readings. Not a row of KPI tiles. */
function Overview({ d }: { d: Dashboard }) {
  const reviewSessions = new Set(d.flags.map((f) => f.session_id)).size;
  return (
    <section aria-labelledby="stats-heading" className="rounded-lg border bg-card p-2">
      <h2 id="stats-heading" className="sr-only">
        This week
      </h2>
      <dl className="grid divide-border sm:grid-cols-2 sm:divide-x lg:grid-cols-[1.2fr_0.7fr_1.5fr_0.8fr] [&>div]:border-b [&>div]:p-3 lg:[&>div]:border-b-0 [&>div:last-child]:border-b-0">
        <div className="grid content-start gap-1">
          <dt className="text-sm text-muted-foreground">Tests taken this week</dt>
          <dd className="flex items-end gap-4">
            <span className="text-3xl font-semibold tabular-nums">{d.this_week.finished}</span>
            <WeekSpark weekly={d.weekly} />
          </dd>
          <dd className="text-xs text-muted-foreground">
            {d.this_week.started} started · {d.this_week.evaluated} evaluated
          </dd>
        </div>
        <div className="grid content-start gap-1">
          <dt className="text-sm text-muted-foreground">In progress now</dt>
          <dd className="text-3xl font-semibold tabular-nums">{d.in_progress}</dd>
        </div>
        <div className="grid content-start gap-2">
          <dt className="text-sm text-muted-foreground">Average score by topic</dt>
          <dd>
            {d.topics.length === 0 ? (
              <p className="text-sm text-muted-foreground">Scores appear here once sessions are evaluated.</p>
            ) : (
              <ul className="grid gap-1 text-sm">
                {d.topics.slice(0, 5).map((t) => (
                  <li key={t.topic_id} className="grid grid-cols-[1fr_auto_2.5rem] items-center gap-2">
                    <TopicMark topicId={t.topic_id} className="min-w-0 truncate">
                      {t.name}
                    </TopicMark>
                    <ScoreDot score={t.avg_score / 10} topicId={t.topic_id} />
                    <span className="text-right tabular-nums">{formatScore(t.avg_score)}</span>
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>
        <div className="grid content-start gap-1">
          <dt className="text-sm text-muted-foreground">Needs review</dt>
          <dd className="text-3xl font-semibold tabular-nums">{reviewSessions}</dd>
          <dd className="text-xs text-muted-foreground">
            Pass rate ({d.pass_score}/10 or more), last 30 days: {formatPercent(d.last_30_days.pass_rate)}
          </dd>
        </div>
      </dl>
    </section>
  );
}

/** Sessions finished per week for 8 weeks; the first week with any tests is marked as the onset. */
function WeekSpark({ weekly }: { weekly: number[] }) {
  const max = Math.max(1, ...weekly);
  const w = 8 * 10;
  const h = 28;
  const pts = weekly.map((n, i) => ({ x: 4 + i * 10, y: h - 4 - (n / max) * (h - 8) }));
  const onset = weekly.findIndex((n) => n > 0);
  const label = `Tests finished per week, last 8 weeks, oldest first: ${weekly.join(", ")}`;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${w} ${h}`} width={w} height={h} className="mb-1 overflow-visible">
      <polyline points={pts.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="var(--chart-1)" strokeWidth={1.4} strokeLinejoin="round" strokeLinecap="round" />
      {pts.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r={i === pts.length - 1 ? 2.6 : 1.4} fill={i === pts.length - 1 ? "var(--muggu-current)" : "var(--chart-1)"} />
      ))}
      {onset >= 0 && <line x1={pts[onset]!.x} x2={pts[onset]!.x} y1={2} y2={h - 1} stroke="var(--muggu-dot)" strokeDasharray="2 2" />}
    </svg>
  );
}

/** A score as a dot on the fixed size scale shared by every muggu. */
function ScoreDot({ score, topicId }: { score: number; topicId: string }) {
  return (
    <svg aria-hidden viewBox="0 0 10 10" width={18} height={18}>
      <circle cx={5} cy={5} r={scoreRadius(score)} fill={topicHue(topicId)} />
    </svg>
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

function NeedsReview({ d, canOpen }: { d: Dashboard; canOpen: boolean }) {
  return (
    <section aria-labelledby="review-heading" className="grid gap-3 [&>*]:min-w-0">
      <div>
        <h2 id="review-heading" className="text-lg font-semibold">
          Needs review
        </h2>
        <p className="text-sm text-muted-foreground">Low-confidence AI grades, sessions with integrity signals, and failed evaluations.</p>
      </div>
      {d.flags.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-6 text-sm text-muted-foreground">Nothing to review right now.</p>
      ) : (
        <div className="rounded-lg border bg-card p-2">
          <Table className="table-fixed">
            <colgroup>
              <col className="w-32" />
              <col className="w-[22%]" />
              <col />
              <col className="w-44" />
              <col className="w-32" />
            </colgroup>
            <TableHeader>
              <TableRow>
                <TableHead>Pattern</TableHead>
                <TableHead>Person</TableHead>
                <TableHead>Why</TableHead>
                <TableHead>Flag</TableHead>
                <TableHead className="text-right">When</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {d.flags.map((f) => (
                <TableRow key={`${f.kind}-${f.session_id}`}>
                  <TableCell>
                    <MugguThumb trail={d.trails[f.session_id] ?? []} label={`${f.person_name}'s questions`} />
                  </TableCell>
                  <TableCell className="truncate">
                    <SessionLink id={f.session_id} canOpen={canOpen}>
                      {f.person_name}
                    </SessionLink>
                    <span className="block truncate text-xs text-muted-foreground">{f.test_title}</span>
                  </TableCell>
                  <TableCell className="text-sm whitespace-normal text-muted-foreground">{f.detail}</TableCell>
                  <TableCell>
                    <Badge variant={f.kind === "low_confidence" ? "warning" : "destructive"}>{FLAG_LABELS[f.kind]}</Badge>
                  </TableCell>
                  <TableCell className="text-right text-sm text-muted-foreground">{formatRelative(f.at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}

function LiveSessions({ d, canOpen }: { d: Dashboard; canOpen: boolean }) {
  const now = Date.now();
  return (
    <section aria-labelledby="live-heading" className="grid gap-3 [&>*]:min-w-0">
      <div>
        <h2 id="live-heading" className="text-lg font-semibold">
          Live sessions
        </h2>
        <p className="text-sm text-muted-foreground">Tests being taken now. Rows update every few seconds.</p>
      </div>
      {d.live.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-6 text-sm text-muted-foreground">No one is taking a test right now.</p>
      ) : (
        <div className="rounded-lg border bg-card p-2">
          <Table className="table-fixed">
            <colgroup>
              <col className="w-32" />
              <col className="w-[22%]" />
              <col />
              <col className="w-36" />
              <col className="w-32" />
            </colgroup>
            <TableHeader>
              <TableRow>
                <TableHead>Pattern</TableHead>
                <TableHead>Person</TableHead>
                <TableHead>Test</TableHead>
                <TableHead className="text-right">Questions</TableHead>
                <TableHead className="text-right">Time left</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {d.live.map((l) => {
                const trail = d.trails[l.id] ?? [];
                const asked = trail.filter((t) => !t.followup).length;
                const left = l.deadline_at ? Math.max(0, Math.round((Date.parse(l.deadline_at) - now) / 60_000)) : null;
                return (
                  <TableRow key={l.id}>
                    <TableCell>
                      <MugguThumb trail={trail} label={`${l.person_name}'s questions so far`} />
                    </TableCell>
                    <TableCell className="truncate">
                      <SessionLink id={l.id} canOpen={canOpen}>
                        {l.person_name}
                      </SessionLink>
                    </TableCell>
                    <TableCell className="truncate text-muted-foreground">{l.test_title}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {asked} of up to {l.max_questions}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{left === null ? "–" : `${left} min`}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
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
          <ul className="grid gap-3 [&>*]:min-w-0">
            {d.activity.map((a) => (
              <li key={a.id} className="flex items-center gap-3 text-sm">
                <MugguThumb trail={d.trails[a.id] ?? []} label={`${a.person_name}'s questions`} />
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                  <SessionLink id={a.id} canOpen={canOpen}>
                    {a.person_name}
                  </SessionLink>
                  <StatusBadge status={a.status} />
                  {a.overall_score !== null && <span className="tabular-nums">{formatScore(a.overall_score)}/10</span>}
                  <span className="basis-full truncate text-muted-foreground">
                    {a.test_title} · {formatRelative(a.at)}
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
