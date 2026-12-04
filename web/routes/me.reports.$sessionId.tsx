import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { PageHeader, usePageTitle } from "@/components/page";
import { ReportView, type ReportData } from "@/components/report-view";
import { ErrorState, LoadingState } from "@/components/states";
import { api, unwrap } from "@/lib/api";

export const Route = createFileRoute("/me/reports/$sessionId")({ component: MyReport });

function MyReport() {
  const { sessionId } = Route.useParams();
  const q = useQuery({
    queryKey: ["me", "report", sessionId],
    queryFn: async () => (await unwrap(api.me.sessions[":id"].report.$get({ param: { id: sessionId } }))) as unknown as ReportData & { ready: boolean; test?: { title: string } },
    refetchInterval: (query) => (query.state.data && !query.state.data.ready && query.state.dataUpdateCount < 60 ? 3000 : false),
  });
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
      ) : !q.data.ready ? (
        <p role="status" aria-live="polite" className="text-muted-foreground">
          Your report is being prepared. This page updates by itself.
        </p>
      ) : (
        <ReportView data={q.data} audience="taker" />
      )}
    </>
  );
}
