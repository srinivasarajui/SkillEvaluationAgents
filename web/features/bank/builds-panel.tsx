import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Layers } from "lucide-react";
import { toast } from "sonner";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, errorMessage, unwrap } from "@/lib/api";
import { formatRelative, TYPE_LABELS } from "@/lib/format";
import { BUILD_STATUS, buildOutcome, buildProgress, describeSpread, isActiveBuild, REJECT_REASON_LABELS, TARGET_LABELS } from "./model";
import { type Build, buildsQuery } from "./queries";

/** Bank builds with live progress (polled while one runs), outcome, and cancel. */
export function BuildsPanel({ canManage, onNew, onReview }: { canManage: boolean; onNew: () => void; onReview: (buildId: string) => void }) {
  const builds = useQuery(buildsQuery);
  const queryClient = useQueryClient();
  const cancel = useMutation({
    mutationFn: (id: string) => unwrap(api.admin.bank.builds[":id"].cancel.$post({ param: { id } })),
    onSuccess: () => {
      toast("Build cancelled. Drafts made so far are kept.");
      void queryClient.invalidateQueries({ queryKey: ["bank"] });
    },
    onError: (e) => toast(errorMessage(e)),
  });

  if (builds.isPending) return <LoadingState label="Loading builds" />;
  if (builds.isError) return <ErrorState error={builds.error} onRetry={() => builds.refetch()} />;
  if (!builds.data.builds.length) {
    return (
      <EmptyState icon={<Layers className="size-6" />} title="No builds yet" action={canManage && <Button onClick={onNew}>New build</Button>}>
        A build writes questions for a test, a topic, a sub-topic or a type, across several levels at once.
      </EmptyState>
    );
  }
  return (
    <Table>
      <caption className="sr-only">Bank builds</caption>
      <TableHeader>
        <TableRow>
          <TableHead>Build</TableHead>
          <TableHead>Levels</TableHead>
          <TableHead className="w-[28%]">Progress</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {builds.data.builds.map((b) => (
          <BuildRow key={b.id} b={b} canManage={canManage} onCancel={() => cancel.mutate(b.id)} cancelling={cancel.isPending && cancel.variables === b.id} onReview={() => onReview(b.id)} />
        ))}
      </TableBody>
    </Table>
  );
}

function BuildRow({ b, canManage, onCancel, cancelling, onReview }: { b: Build; canManage: boolean; onCancel: () => void; cancelling: boolean; onReview: () => void }) {
  const pct = buildProgress(b);
  const status = BUILD_STATUS[b.status] ?? { label: b.status, tone: "outline" };
  const rejected = Object.entries(b.rejected_by_reason).map(([k, n]) => `${REJECT_REASON_LABELS[k] ?? k}: ${n}`).join(" · ");
  return (
    <TableRow>
      <TableCell className="whitespace-normal">
        <span className="font-medium">{b.scope.label || "Bank build"}</span>
        <span className="block text-xs text-muted-foreground">
          {TARGET_LABELS[b.target_kind]} · {b.scope.types.map((t) => TYPE_LABELS[t] ?? t).join(", ")} · {formatRelative(b.created_at)}
        </span>
      </TableCell>
      <TableCell className="whitespace-normal">{describeSpread(b.spread)}</TableCell>
      <TableCell className="whitespace-normal">
        <div
          role="progressbar"
          aria-label={`Progress of ${b.scope.label || "build"}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          className="h-2 w-full overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
        </div>
        <span className="mt-1 block text-xs text-muted-foreground">{buildOutcome(b)}</span>
        {rejected && <span className="block text-xs text-muted-foreground">{rejected}</span>}
        {b.error && <span className="block text-xs">{b.error}</span>}
      </TableCell>
      <TableCell>
        <StatusBadge status={status.tone} label={status.label} />
      </TableCell>
      <TableCell className="text-right">
        <div className="flex justify-end gap-2">
          {b.made > 0 && (
            <Button size="sm" variant="outline" onClick={onReview}>
              Review drafts
            </Button>
          )}
          {canManage && isActiveBuild(b.status) && (
            <Button size="sm" variant="ghost" onClick={onCancel} disabled={cancelling}>
              Cancel
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}
