import { createFileRoute } from "@tanstack/react-router";
import { TakePage } from "@/features/take/take-page";

export const Route = createFileRoute("/take/$token")({
  component: function TakeRoute() {
    const { token } = Route.useParams();
    return <TakePage token={token} />;
  },
});
