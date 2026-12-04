import { createFileRoute } from "@tanstack/react-router";
import { GroupsPage } from "@/features/groups/groups-page";

export const Route = createFileRoute("/admin/groups")({ component: GroupsRoute });

function GroupsRoute() {
  const { me } = Route.useRouteContext();
  return <GroupsPage me={me} />;
}
