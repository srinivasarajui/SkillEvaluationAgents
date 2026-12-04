import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { PageHeader, usePageTitle } from "@/components/page";
import { ErrorState, LoadingState, NoAccess } from "@/components/states";
import { TestForm } from "@/features/tests/test-form";
import { api, unwrap } from "@/lib/api";
import { can } from "@/lib/permissions";
import { topicsQuery } from "@/lib/queries";

export const Route = createFileRoute("/admin/tests/new")({ component: NewTest });

function NewTest() {
  usePageTitle("New test");
  const { me } = Route.useRouteContext();
  const topics = useQuery({ ...topicsQuery, enabled: can(me, "tests.manage") });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  if (!can(me, "tests.manage")) return <NoAccess what="creating tests" />;
  return (
    <>
      <PageHeader
        title="New test"
        description="It starts as a draft. You can change everything until you publish it."
        back={
          <Link to="/admin/tests" className="inline-flex items-center gap-1 text-sm text-muted-foreground underline-offset-4 hover:underline">
            <ArrowLeft className="size-4" aria-hidden /> Tests
          </Link>
        }
      />
      {topics.isPending ? (
        <LoadingState label="Loading topics" />
      ) : topics.isError ? (
        <ErrorState error={topics.error} onRetry={() => topics.refetch()} />
      ) : (
        <TestForm
          tree={topics.data.topics}
          submitLabel="Create draft"
          cancelTo={{ to: "/admin/tests" }}
          onSubmit={async (body) => {
            const r = await unwrap(api.admin.tests.$post({ json: body }));
            await queryClient.invalidateQueries({ queryKey: ["tests"] });
            await navigate({ to: "/admin/tests/$testId", params: { testId: r.test.id } });
          }}
        />
      )}
    </>
  );
}
