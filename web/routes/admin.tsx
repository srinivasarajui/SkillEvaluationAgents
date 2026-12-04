import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { requireSignedIn } from "@/lib/guards";

/** Staff console. Participants never get here (and the API refuses them anyway). */
export const Route = createFileRoute("/admin")({
  beforeLoad: async ({ context, location }) => {
    const me = await requireSignedIn(context.queryClient, location.href);
    if (me.kind !== "staff") throw redirect({ to: "/me" });
    return { me };
  },
  component: AdminLayout,
});

function AdminLayout() {
  const { me } = Route.useRouteContext();
  return (
    <AppShell me={me}>
      <Outlet />
    </AppShell>
  );
}
