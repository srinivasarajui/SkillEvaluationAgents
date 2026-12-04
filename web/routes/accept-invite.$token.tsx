import { createFileRoute } from "@tanstack/react-router";
import { AcceptInvitePage } from "@/features/accept-invite";

export const Route = createFileRoute("/accept-invite/$token")({
  component: function AcceptInviteRoute() {
    const { token } = Route.useParams();
    return <AcceptInvitePage token={token} />;
  },
});
