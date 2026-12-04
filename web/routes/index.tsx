import { createFileRoute, redirect } from "@tanstack/react-router";
import { homeFor } from "@/lib/guards";
import { meQuery } from "@/lib/queries";

/** "/" sends people where they belong: staff to the console, test takers to My tests, others to sign in. */
export const Route = createFileRoute("/")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    throw redirect({ to: me ? homeFor(me) : "/login" });
  },
});
