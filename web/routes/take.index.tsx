import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { TakePage } from "@/features/take/take-page";

/** /take#<token>: the private link format the API sends (the token stays out of server logs). */
export const Route = createFileRoute("/take/")({
  component: function TakeFromHash() {
    const hash = useRouterState({ select: (s) => s.location.hash });
    return <TakePage token={decodeURIComponent(hash.replace(/^#/, ""))} />;
  },
});
