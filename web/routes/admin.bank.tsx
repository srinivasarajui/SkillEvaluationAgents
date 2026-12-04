import { createFileRoute } from "@tanstack/react-router";
import { BankPage } from "@/features/bank/bank-page";

export const Route = createFileRoute("/admin/bank")({ component: BankRoute });

function BankRoute() {
  const { me } = Route.useRouteContext();
  return <BankPage me={me} />;
}
