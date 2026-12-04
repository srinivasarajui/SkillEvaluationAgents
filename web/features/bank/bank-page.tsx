import { Layers } from "lucide-react";
import { PageHeader, usePageTitle } from "@/components/page";
import { EmptyState, NoAccess } from "@/components/states";
import { can } from "@/lib/permissions";
import type { Me } from "@/lib/queries";

/** Bank builds and coverage (WP D replaces the body). */
export function BankPage({ me }: { me: Me }) {
  usePageTitle("Bank builds");
  if (!can(me, "questions.manage", "questions.review")) return <NoAccess what="bank builds" />;
  return (
    <>
      <PageHeader title="Bank builds" description="Generate questions across several levels at once, review drafts, and see where the bank is thin." />
      <EmptyState icon={<Layers className="size-6" />} title="Nothing here yet">
        Bank builds and the coverage view are on their way.
      </EmptyState>
    </>
  );
}
