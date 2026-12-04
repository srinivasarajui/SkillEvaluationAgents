import { createFileRoute, Outlet } from "@tanstack/react-router";
import { Brand } from "@/components/brand";
import { UserMenu } from "@/components/user-menu";
import { requireSignedIn } from "@/lib/guards";

/** Signed-in area for test takers with an account ("My tests"). */
export const Route = createFileRoute("/me")({
  beforeLoad: async ({ context, location }) => ({ me: await requireSignedIn(context.queryClient, location.href) }),
  component: MeLayout,
});

function MeLayout() {
  const { me } = Route.useRouteContext();
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <Brand to="/me" />
          <UserMenu me={me} />
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 outline-none sm:px-6">
        <Outlet />
      </main>
    </div>
  );
}
