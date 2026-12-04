import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { AgentsPage } from "@/features/agent-chat/agents-page";

const search = z.object({ mode: z.enum(["test_builder", "question_author"]).optional() });

export const Route = createFileRoute("/admin/agents")({ validateSearch: search, component: AgentsRoute });

function AgentsRoute() {
  const { me } = Route.useRouteContext();
  const { mode } = Route.useSearch();
  const navigate = Route.useNavigate();
  return <AgentsPage me={me} mode={mode} onModeChange={(m) => void navigate({ search: { mode: m }, replace: true })} />;
}
