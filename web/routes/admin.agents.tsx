import { createFileRoute } from "@tanstack/react-router";
import { AgentsPage } from "@/features/agent-chat/agents-page";

export const Route = createFileRoute("/admin/agents")({ component: AgentsRoute });

function AgentsRoute() {
  const { me } = Route.useRouteContext();
  return <AgentsPage me={me} />;
}
