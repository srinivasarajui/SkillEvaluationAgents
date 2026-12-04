import { Bot } from "lucide-react";
import { PageHeader, usePageTitle } from "@/components/page";
import { EmptyState, NoAccess } from "@/components/states";
import { can } from "@/lib/permissions";
import type { Me } from "@/lib/queries";

/** Staff assistants chat (WP E replaces the body). */
export function AgentsPage({ me }: { me: Me }) {
  usePageTitle("Assistants");
  if (!can(me, "agents.use")) return <NoAccess what="the assistants" />;
  return (
    <>
      <PageHeader title="Assistants" description="Chat with the Question Author or the Test Builder. They only create drafts; you review and publish." />
      <EmptyState icon={<Bot className="size-6" />} title="Nothing here yet">
        The assistants are on their way.
      </EmptyState>
    </>
  );
}
