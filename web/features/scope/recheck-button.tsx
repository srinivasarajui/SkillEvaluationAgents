import { useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api, errorMessage, unwrap } from "@/lib/api";

/** Totals across the batches of one re-check run. */
export interface RecheckTotals {
  checked: number;
  passed: number;
  failed: number;
  pending: number;
}

export function recheckSummary(t: RecheckTotals): string {
  if (!t.checked) return "Every question was already checked against its current scope.";
  const parts = [`${t.checked} checked`, `${t.passed} in scope`];
  if (t.failed) parts.push(`${t.failed} out of scope`);
  if (t.pending) parts.push(`${t.pending} still waiting for a check`);
  return `${parts.join(", ")}.`;
}

/** "Re-check scope": runs the scope check over questions in batches until none are left. */
export function RecheckScopeButton({ topicId }: { topicId?: string }) {
  const [progress, setProgress] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const run = async () => {
    const totals: RecheckTotals = { checked: 0, passed: 0, failed: 0, pending: 0 };
    let since: string | undefined;
    setProgress("Checking…");
    try {
      for (let guard = 0; guard < 200; guard++) {
        const r = await unwrap(api.admin.scope.recheck.$post({ json: { topic_id: topicId ?? null, since: since ?? null } }));
        since = r.since;
        totals.checked += r.checked;
        totals.passed += r.passed;
        totals.failed += r.failed;
        totals.pending += r.pending;
        if (!r.remaining || !r.checked) break;
        setProgress(`Checked ${totals.checked}, ${r.remaining} to go…`);
      }
      toast(recheckSummary(totals));
      void queryClient.invalidateQueries({ queryKey: ["questions"] });
    } catch (e) {
      toast(errorMessage(e));
    } finally {
      setProgress(null);
    }
  };
  return (
    <Button variant="outline" onClick={() => void run()} disabled={progress !== null} aria-live="polite">
      <ShieldCheck aria-hidden /> {progress ?? "Re-check scope"}
    </Button>
  );
}
