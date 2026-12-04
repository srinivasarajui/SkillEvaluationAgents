import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { PageHeader, usePageTitle } from "@/components/page";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { END_REASON_LABELS, formatDate, formatScore } from "@/lib/format";
import { mySessionsQuery, type MySession } from "@/lib/queries";

export const Route = createFileRoute("/me/")({ component: MyTests });

/** The in-app path of a link from the API (same origin), so navigation stays inside the app. */
const inApp = (url: string) => {
  const u = new URL(url, window.location.origin);
  return `${u.pathname}${u.hash}`;
};

function MyTests() {
  usePageTitle("My tests");
  const { me } = Route.useRouteContext();
  const q = useQuery(mySessionsQuery);
  const sessions = q.data?.sessions ?? [];
  const upcoming = sessions.filter((s) => s.status === "invited");
  const inProgress = sessions.filter((s) => s.status === "in_progress");
  const finished = sessions.filter((s) => s.status === "ended");
  const closed = sessions.filter((s) => s.status === "revoked" || s.status === "expired");
  return (
    <>
      <PageHeader title="My tests" description={`Signed in as ${me.user?.name ?? ""}. Your invitations, tests in progress and results.`} />
      {q.isPending ? (
        <LoadingState label="Loading your tests" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : sessions.length === 0 ? (
        <EmptyState title="No tests yet">When someone invites you to a test, it appears here.</EmptyState>
      ) : (
        <div className="grid gap-10">
          <Section title="In progress" sessions={inProgress} />
          <Section title="Upcoming" sessions={upcoming} />
          <Section title="Finished" sessions={finished} />
          <Section title="Closed" sessions={closed} />
        </div>
      )}
    </>
  );
}

function Section({ title, sessions }: { title: string; sessions: MySession[] }) {
  if (!sessions.length) return null;
  const id = `section-${title.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="grid gap-3">
      <h2 id={id} className="text-lg font-semibold">
        {title} <span className="text-sm font-normal text-muted-foreground">({sessions.length})</span>
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2">
        {sessions.map((s) => (
          <li key={s.id}>
            <SessionCard s={s} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function SessionCard({ s }: { s: MySession }) {
  return (
    <Card className="h-full">
      <CardHeader>
        <CardTitle as="h3">{s.test.title}</CardTitle>
        <CardDescription>
          {s.test.duration_minutes} minutes
          {s.status === "invited" && ` · open until ${formatDate(s.invite_expires_at)}`}
          {s.status === "ended" && s.ended_at && ` · finished ${formatDate(s.ended_at)}`}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge
            status={s.evaluated ? "evaluated" : s.status}
            label={s.status === "ended" && !s.evaluated ? (s.evaluation === "failed" ? "Submitted" : "Being evaluated") : undefined}
          />
          {s.end_reason && <span className="text-muted-foreground">{END_REASON_LABELS[s.end_reason] ?? s.end_reason}</span>}
        </div>
        {s.overall_score !== null && (
          <p>
            Score: <span className="font-semibold tabular-nums">{formatScore(s.overall_score)} / 10</span>
            {s.overall_level && <span className="text-muted-foreground"> · {s.overall_level}</span>}
          </p>
        )}
        {s.status === "ended" && (!s.report_available_to_you || s.evaluation === "failed") && (
          <p className="text-muted-foreground">The evaluation team will share the results with you.</p>
        )}
      </CardContent>
      <CardFooter>
        {s.action === "start" && s.url && (
          <Button asChild>
            <a href={inApp(s.url)}>Start test</a>
          </Button>
        )}
        {s.action === "continue" && s.url && (
          <Button asChild>
            <a href={inApp(s.url)}>Continue test</a>
          </Button>
        )}
        {s.action === "view_report" && s.evaluation !== "failed" && (
          <Button asChild variant="outline">
            <Link to="/me/reports/$sessionId" params={{ sessionId: s.id }}>
              {s.evaluated ? "View report" : "Check report status"}
            </Link>
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}
