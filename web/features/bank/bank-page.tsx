import { Plus } from "lucide-react";
import { useState } from "react";
import { PageHeader, usePageTitle } from "@/components/page";
import { NoAccess } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { can } from "@/lib/permissions";
import type { Me } from "@/lib/queries";
import { BuildsPanel } from "./builds-panel";
import { CoveragePanel } from "./coverage-panel";
import { DraftsPanel } from "./drafts-panel";
import { NewBuildDialog } from "./new-build-dialog";
import type { DraftFilters } from "./queries";
import { StewardPanel } from "./steward-panel";

export type BankTab = "builds" | "drafts" | "coverage" | "steward";

/** Bank builds, drafts review, coverage and Steward proposals (FR-49–55). */
export function BankPage({ me, tab: initialTab = "builds" }: { me: Me; tab?: BankTab }) {
  usePageTitle("Bank builds");
  const [tab, setTab] = useState<BankTab>(initialTab);
  const [creating, setCreating] = useState(false);
  const [filters, setFilters] = useState<DraftFilters>({});
  if (!can(me, "questions.manage", "questions.review")) return <NoAccess what="bank builds" />;
  const canManage = can(me, "questions.manage");
  const canReview = can(me, "questions.review");

  return (
    <>
      <PageHeader
        title="Bank builds"
        description="Write questions across several levels at once, review the drafts, and see where the bank is thin."
        actions={
          canManage && (
            <Button onClick={() => setCreating(true)}>
              <Plus aria-hidden /> New build
            </Button>
          )
        }
      />
      <Tabs value={tab} onValueChange={(v) => setTab(v as BankTab)}>
        <TabsList>
          <TabsTrigger value="builds">Builds</TabsTrigger>
          <TabsTrigger value="drafts">Drafts</TabsTrigger>
          <TabsTrigger value="coverage">Coverage</TabsTrigger>
          <TabsTrigger value="steward">Steward</TabsTrigger>
        </TabsList>
        <TabsContent value="builds">
          <BuildsPanel
            canManage={canManage}
            onNew={() => setCreating(true)}
            onReview={(build_id) => {
              setFilters({ build_id });
              setTab("drafts");
            }}
          />
        </TabsContent>
        <TabsContent value="drafts">
          <DraftsPanel filters={filters} onFilters={setFilters} canReview={canReview} />
        </TabsContent>
        <TabsContent value="coverage">
          <CoveragePanel canManage={canManage} onBuilt={() => setTab("builds")} />
        </TabsContent>
        <TabsContent value="steward">
          <StewardPanel canReview={canReview} />
        </TabsContent>
      </Tabs>
      {creating && <NewBuildDialog onClose={() => setCreating(false)} onStarted={() => setTab("builds")} />}
    </>
  );
}
