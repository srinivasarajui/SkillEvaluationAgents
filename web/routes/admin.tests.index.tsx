import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Bot, Plus } from "lucide-react";
import { PageHeader, usePageTitle } from "@/components/page";
import { EmptyState, ErrorState, LoadingState, NoAccess } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate, PURPOSE_LABELS } from "@/lib/format";
import { can } from "@/lib/permissions";
import { testsQuery } from "@/lib/queries";

export const Route = createFileRoute("/admin/tests/")({ component: TestsPage });

function TestsPage() {
  usePageTitle("Tests");
  const { me } = Route.useRouteContext();
  const allowed = can(me, "tests.manage", "tests.publish", "invitations.manage", "sessions.view", "dashboard.view");
  const q = useQuery({ ...testsQuery, enabled: allowed });
  if (!allowed) return <NoAccess what="tests" />;
  const newButton = can(me, "tests.manage") && (
    <Button asChild>
      <Link to="/admin/tests/new">
        <Plus aria-hidden /> New test
      </Link>
    </Button>
  );
  const askButton = can(me, "agents.use") && can(me, "tests.manage") && (
    <Button variant="outline" asChild>
      <Link to="/admin/agents" search={{ mode: "test_builder" }}>
        <Bot aria-hidden /> Ask the assistant
      </Link>
    </Button>
  );
  return (
    <>
      <PageHeader title="Tests" description="Draft, publish and archive tests, invite people, and follow their sessions." actions={(newButton || askButton) && <>{askButton}{newButton}</>} />
      {q.isPending ? (
        <LoadingState label="Loading tests" rows={5} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.data.tests.length === 0 ? (
        <EmptyState title="No tests yet" action={newButton}>
          A test picks topics, a time limit and question types. Publish it to start inviting people.
        </EmptyState>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Title</TableHead>
              <TableHead>Purpose</TableHead>
              <TableHead className="text-right">Time</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Sessions</TableHead>
              <TableHead>Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {q.data.tests.map((t) => (
              <TableRow key={t.id}>
                <TableCell>
                  <Link to="/admin/tests/$testId" params={{ testId: t.id }} className="font-medium underline-offset-4 hover:underline">
                    {t.title}
                  </Link>
                </TableCell>
                <TableCell>{PURPOSE_LABELS[t.purpose] ?? t.purpose}</TableCell>
                <TableCell className="text-right tabular-nums">{t.duration_minutes} min</TableCell>
                <TableCell>
                  <StatusBadge status={t.status} />
                </TableCell>
                <TableCell className="text-right tabular-nums">{t.session_count}</TableCell>
                <TableCell className="text-muted-foreground">{formatDate(t.created_at)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}
