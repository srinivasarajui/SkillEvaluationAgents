import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { PageHeader, usePageTitle } from "@/components/page";
import { ReportDelayed, ReportView, type ReportData } from "@/components/report-view";
import { ErrorState, LoadingState } from "@/components/states";
import { MyProctoringSummary } from "@/features/proctoring/take";
import { api, unwrap } from "@/lib/api";
import { type PendingReport, reportDelayed, reportRefetchInterval } from "@/lib/report-status";

export const Route = createFileRoute("/me/reports/$sessionId")({ component: MyReport });

function MyReport() {
  const { sessionId } = Route.useParams();
  const queryClient = useQueryClient();
  const key = ["me", "report", sessionId];
  const q = useQuery({
    queryKey: key,
    queryFn: async () => (await unwrap(api.me.sessions[":id"].report.$get({ param: { id: sessionId } }))) as unknown as ReportData & PendingReport & { test?: { title: string } },
    refetchInterval: reportRefetchInterval,
  });
  const delayed = reportDelayed(q.data, queryClient.getQueryState(key)?.dataUpdateCount ?? 0);
  usePageTitle(q.data?.test?.title ? `Report: ${q.data.test.title}` : "Your report");
  return (
    <>
      <PageHeader
        title={q.data?.test?.title ?? "Your report"}
        back={
          <Link to="/me" className="inline-flex items-center gap-1 text-sm text-muted-foreground underline-offset-4 hover:underline">
            <ArrowLeft className="size-4" aria-hidden /> My tests
          </Link>
        }
      />
      {q.isPending ? (
        <LoadingState label="Loading your report" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : delayed ? (
        <ReportDelayed />
      ) : !q.data.ready ? (
        <p role="status" aria-live="polite" className="text-muted-foreground">
          Your report is being prepared. This page updates by itself.
        </p>
      ) : (
        <div className="grid gap-8">
          <ReportView data={q.data} audience="taker" />
          <MyProctoringSummary sessionId={sessionId} />
        </div>
      )}
    </>
  );
}
