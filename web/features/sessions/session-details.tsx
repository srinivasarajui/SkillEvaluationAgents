import type * as React from "react";
import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SessionDetail } from "@/lib/queries";
import { CalibrationLog, ExposureInfo } from "./lifecycle";
import { SessionScope } from "./session-scope";

export type DetailTab = "integrity" | "choice" | "exposure" | "scope";

/** The tabs shown under the evidence, in order. Integrity is left out when there is nothing to show. */
export function detailTabs(hasIntegrity: boolean): { value: DetailTab; label: string }[] {
  return [
    ...(hasIntegrity ? [{ value: "integrity" as const, label: "Integrity" }] : []),
    { value: "choice", label: "How questions were chosen" },
    { value: "exposure", label: "Exposure" },
    { value: "scope", label: "Scope" },
  ];
}

/**
 * Integrity, calibration, exposure and scope for one session, as tabs under the evidence, so the long
 * page keeps one column and each panel gets the full width.
 */
export function SessionDetails({ detail, integrity }: { detail: SessionDetail; integrity: React.ReactNode | null }) {
  const tabs = detailTabs(!!integrity);
  const [tab, setTab] = useState<DetailTab>(tabs[0]!.value);
  return (
    <section aria-labelledby="session-details-heading" className="grid gap-3">
      <h2 id="session-details-heading" className="text-lg font-semibold tracking-tight">
        More about this session
      </h2>
      <Tabs value={tab} onValueChange={(v) => setTab(v as DetailTab)}>
        <TabsList className="h-auto max-w-full flex-wrap">
          {tabs.map((t) => (
            <TabsTrigger key={t.value} value={t.value}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {integrity && <TabsContent value="integrity">{integrity}</TabsContent>}
        <TabsContent value="choice">
          <CalibrationLog calibration={detail.calibration} items={detail.items} />
        </TabsContent>
        <TabsContent value="exposure">
          <ExposureInfo exposure={detail.exposure} session={detail.session} items={detail.items} />
        </TabsContent>
        <TabsContent value="scope">
          <SessionScope scope={detail.scope} items={detail.items} />
        </TabsContent>
      </Tabs>
    </section>
  );
}
