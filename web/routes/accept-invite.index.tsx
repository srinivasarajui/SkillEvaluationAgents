import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { AcceptInvitePage } from "@/features/accept-invite";

/** /accept-invite#<token>: the link format the API sends (the token never reaches the server in the URL). */
export const Route = createFileRoute("/accept-invite/")({
  component: function AcceptInviteFromHash() {
    const hash = useRouterState({ select: (s) => s.location.hash });
    return <AcceptInvitePage token={decodeURIComponent(hash.replace(/^#/, ""))} />;
  },
});
