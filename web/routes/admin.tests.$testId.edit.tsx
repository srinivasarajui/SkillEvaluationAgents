import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { PageHeader, usePageTitle } from "@/components/page";
import { ErrorState, LoadingState, NoAccess } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { TestScopePanel } from "@/features/scope/test-scope-panel";
import { TestForm } from "@/features/tests/test-form";
import { api, unwrap } from "@/lib/api";
import { can } from "@/lib/permissions";
import { testQuery, topicsQuery } from "@/lib/queries";

export const Route = createFileRoute("/admin/tests/$testId/edit")({ component: EditTest });

function EditTest() {
  const { testId } = Route.useParams();
  const { me } = Route.useRouteContext();
  const allowed = can(me, "tests.manage");
  const test = useQuery({ ...testQuery(testId), enabled: allowed });
  const topics = useQuery({ ...topicsQuery, enabled: allowed });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  usePageTitle(test.data ? `Edit ${test.data.test.title}` : "Edit test");
  if (!allowed) return <NoAccess what="editing tests" />;
  const back = (
    <Link to="/admin/tests/$testId" params={{ testId }} className="inline-flex items-center gap-1 text-sm text-muted-foreground underline-offset-4 hover:underline">
      <ArrowLeft className="size-4" aria-hidden /> {test.data?.test.title ?? "Test"}
    </Link>
  );
  return (
    <>
      <PageHeader title="Edit test" back={back} />
      {test.isPending || topics.isPending ? (
        <LoadingState label="Loading the test" />
      ) : test.isError ? (
        <ErrorState error={test.error} onRetry={() => test.refetch()} />
      ) : topics.isError ? (
        <ErrorState error={topics.error} onRetry={() => topics.refetch()} />
      ) : test.data.test.status !== "draft" ? (
        <Alert variant="info">
          <AlertTitle>Only drafts can be edited</AlertTitle>
          <AlertDescription>This test is {test.data.test.status}. Create a new test to change it.</AlertDescription>
        </Alert>
      ) : (
        <div className="grid gap-6">
          <TestForm
            tree={topics.data.topics}
            test={test.data.test}
            submitLabel="Save changes"
            cancelTo={{ to: "/admin/tests/$testId", params: { testId } }}
            onSubmit={async (body) => {
              await unwrap(api.admin.tests[":id"].$patch({ param: { id: testId }, json: body }));
              await queryClient.invalidateQueries({ queryKey: ["tests"] });
              await navigate({ to: "/admin/tests/$testId", params: { testId } });
            }}
          />
          <TestScopePanel testId={testId} canEdit={allowed} />
        </div>
      )}
    </>
  );
}
