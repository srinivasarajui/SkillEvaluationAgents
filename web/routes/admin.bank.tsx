import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { BankPage } from "@/features/bank/bank-page";

const search = z.object({ tab: z.enum(["builds", "drafts", "coverage", "steward"]).optional() });

export const Route = createFileRoute("/admin/bank")({ validateSearch: search, component: BankRoute });

function BankRoute() {
  const { me } = Route.useRouteContext();
  const { tab } = Route.useSearch();
  return <BankPage key={tab ?? "builds"} me={me} tab={tab} />;
}
