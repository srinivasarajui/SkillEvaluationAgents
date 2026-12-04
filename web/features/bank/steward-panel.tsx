import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardCheck } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, errorMessage, unwrap } from "@/lib/api";
import { formatRelative } from "@/lib/format";
import { PROPOSAL_LABELS, proposalEvidence } from "./model";
import { proposalsQuery } from "./queries";

/** Bank Steward proposals with their evidence; staff approve or reject them, one by one or in bulk. */
export function StewardPanel({ canReview }: { canReview: boolean }) {
  const [status, setStatus] = useState("pending");
  const proposals = useQuery(proposalsQuery(status));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const queryClient = useQueryClient();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["bank"] });
    void queryClient.invalidateQueries({ queryKey: ["questions"] });
  };
  const run = useMutation({
    mutationFn: () => unwrap(api.admin.bank.steward.run.$post()),
    onSuccess: (r) => {
      toast(r.run.created ? `${r.run.created} new proposal${r.run.created === 1 ? "" : "s"} to review` : "The bank looks fine. No new proposals.");
      refresh();
    },
    onError: (e) => toast(errorMessage(e)),
  });
  const decide = useMutation({
    mutationFn: (body: { ids: string[]; action: "approve" | "reject" }) => unwrap(api.admin.bank.proposals.bulk.$post({ json: { ...body, note: "" } })),
    onSuccess: (r, v) => {
      const n = r.decided.length;
      toast(v.action === "approve" ? `${n} proposal${n === 1 ? "" : "s"} approved and applied` : `${n} proposal${n === 1 ? "" : "s"} rejected`);
      setSelected(new Set());
      refresh();
    },
    onError: (e) => toast(errorMessage(e)),
  });
  const rows = proposals.data?.proposals ?? [];
  const ids = [...selected];
  const pending = status === "pending";

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="p-status">Show</Label>
          <NativeSelect id="p-status" className="w-44" value={status} onChange={(e) => { setStatus(e.target.value); setSelected(new Set()); }}>
            <option value="pending">Waiting for review</option>
            <option value="applied">Applied</option>
            <option value="rejected">Rejected</option>
            <option value="any">All</option>
          </NativeSelect>
        </div>
        <p className="max-w-prose flex-1 text-sm text-muted-foreground">
          The Steward checks the bank every week and suggests changes. Nothing changes until someone approves it.
        </p>
        <Button variant="outline" disabled={run.isPending} onClick={() => run.mutate()}>
          {run.isPending ? "Checking the bank…" : "Check the bank now"}
        </Button>
      </div>

      {pending && canReview && rows.length > 0 && (
        <div role="toolbar" aria-label="Proposal actions" className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2">
          <span className="px-1 text-sm text-muted-foreground" aria-live="polite">{ids.length ? `${ids.length} selected` : "Select proposals to decide on several at once"}</span>
          <Button size="sm" disabled={!ids.length || decide.isPending} onClick={() => decide.mutate({ ids, action: "approve" })}>Approve</Button>
          <Button size="sm" variant="outline" disabled={!ids.length || decide.isPending} onClick={() => decide.mutate({ ids, action: "reject" })}>Reject</Button>
        </div>
      )}

      {proposals.isPending ? (
        <LoadingState label="Loading proposals" />
      ) : proposals.isError ? (
        <ErrorState error={proposals.error} onRetry={() => proposals.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState icon={<ClipboardCheck className="size-6" />} title={pending ? "Nothing to review" : "No proposals here"}>
          {pending ? "When the Steward finds questions to relabel, rest, retire or gaps to fill, they appear here." : "Change the filter to see other proposals."}
        </EmptyState>
      ) : (
        <Table>
          <caption className="sr-only">Steward proposals</caption>
          <TableHeader>
            <TableRow>
              {pending && canReview && (
                <TableHead className="w-8">
                  <Checkbox aria-label="Select all" checked={rows.every((p) => selected.has(p.id))} onCheckedChange={(c) => setSelected(c === true ? new Set(rows.map((p) => p.id)) : new Set())} />
                </TableHead>
              )}
              <TableHead>Proposal</TableHead>
              <TableHead className="w-[45%]">Why</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((p) => (
              <TableRow key={p.id}>
                {pending && canReview && (
                  <TableCell>
                    <Checkbox
                      aria-label={`Select: ${PROPOSAL_LABELS[p.kind] ?? p.kind}`}
                      checked={selected.has(p.id)}
                      onCheckedChange={(c) => setSelected((s) => { const n = new Set(s); if (c === true) n.add(p.id); else n.delete(p.id); return n; })}
                    />
                  </TableCell>
                )}
                <TableCell className="whitespace-normal">
                  <span className="font-medium">{PROPOSAL_LABELS[p.kind] ?? p.kind}</span>
                  {p.prompt && <span className="line-clamp-2 block text-xs text-muted-foreground">{p.prompt}</span>}
                  <span className="block text-xs text-muted-foreground">{formatRelative(p.created_at)}</span>
                </TableCell>
                <TableCell className="whitespace-normal text-sm">
                  {proposalEvidence(p.kind, p.evidence, p.payload)}
                  {p.note && <span className="block text-xs text-muted-foreground">{p.note}</span>}
                </TableCell>
                <TableCell>
                  <StatusBadge status={p.status === "applied" ? "evaluated" : p.status === "rejected" ? "revoked" : p.status} label={p.status === "pending" ? "Waiting" : p.status === "applied" ? "Applied" : p.status === "rejected" ? "Rejected" : undefined} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
