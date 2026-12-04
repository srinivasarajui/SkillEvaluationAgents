import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Grid3x3 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { api, errorMessage, unwrap } from "@/lib/api";
import { TYPE_LABELS } from "@/lib/format";
import { testsQuery, topicsQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { cellState, coverageGrid, describeCell, LEVELS, type Spread } from "./model";
import { type Coverage, coverageQuery } from "./queries";

/**
 * Coverage matrix: topic → sub-topic rows × levels 1–5, for one question type or all of them. Each cell shows
 * active questions against the target, drafts waiting for review, and a button to fill what is missing.
 */
export function CoveragePanel({ canManage, onBuilt }: { canManage: boolean; onBuilt: () => void }) {
  const tests = useQuery(testsQuery);
  const topics = useQuery(topicsQuery);
  const [scope, setScope] = useState("");
  const [type, setType] = useState("all");
  const [kind, id] = scope.split(":") as ["test" | "topic" | "", string | undefined];
  const cov = useQuery(coverageQuery(kind === "test" ? { test_id: id } : kind === "topic" ? { topic_id: id } : {}));
  const queryClient = useQueryClient();
  const fill = useMutation({
    mutationFn: (cells?: NonNullable<Extract<Spread, { mode: "gaps" }>["cells"]>) => {
      const c = cov.data!.coverage;
      const spread = { mode: "gaps" as const, ...(cells ? { cells } : {}) };
      const json = c.test_id
        ? { target: "test" as const, test_id: c.test_id, spread }
        : { target: "topic" as const, topic_id: c.topic_id!, types: c.types, spread };
      return unwrap(api.admin.bank.builds.$post({ json }));
    },
    onSuccess: (r) => {
      toast(`Fill build started: ${r.build.total} question${r.build.total === 1 ? "" : "s"}. Drafts appear under Drafts.`);
      void queryClient.invalidateQueries({ queryKey: ["bank"] });
      onBuilt();
    },
    onError: (e) => toast(errorMessage(e)),
  });

  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,20rem)_minmax(0,14rem)_1fr] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="c-scope">Show coverage for</Label>
          <NativeSelect id="c-scope" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="">Choose a test or a topic</option>
            <optgroup label="Tests">
              {(tests.data?.tests ?? []).map((t) => <option key={t.id} value={`test:${t.id}`}>{t.title}</option>)}
            </optgroup>
            <optgroup label="Topics">
              {(topics.data?.topics ?? []).map((t) => <option key={t.id} value={`topic:${t.id}`}>{t.name}</option>)}
            </optgroup>
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="c-type">Question type</Label>
          <NativeSelect id="c-type" value={type} onChange={(e) => setType(e.target.value)} disabled={!cov.data}>
            <option value="all">All types</option>
            {(cov.data?.coverage.types ?? []).map((t) => <option key={t} value={t}>{TYPE_LABELS[t] ?? t}</option>)}
          </NativeSelect>
        </div>
        {canManage && cov.data && cov.data.coverage.totals.gap > 0 && (
          <Button className="justify-self-start sm:justify-self-end" variant="outline" disabled={fill.isPending} onClick={() => fill.mutate(type === "all" ? undefined : cov.data!.coverage.rows.map((r) => ({ topic_id: r.topic_id, subtopic_id: r.subtopic_id, type: type as never })))}>
            Fill all gaps{type === "all" ? "" : ` for ${TYPE_LABELS[type] ?? type}`}
          </Button>
        )}
      </div>

      {!scope ? (
        <EmptyState icon={<Grid3x3 className="size-6" />} title="Choose what to look at">
          See how many active questions each sub-topic has at each level, and where the bank is thin.
        </EmptyState>
      ) : cov.isPending ? (
        <LoadingState label="Loading coverage" rows={4} />
      ) : cov.isError ? (
        <ErrorState error={cov.error} onRetry={() => cov.refetch()} />
      ) : (
        <Matrix coverage={cov.data.coverage} type={type} canManage={canManage} busy={fill.isPending}
          onFill={(topic_id, subtopic_id, difficulty) => fill.mutate([{ topic_id, subtopic_id, difficulty, ...(type === "all" ? {} : { type: type as never }) }])} />
      )}
    </div>
  );
}

function Matrix({ coverage, type, canManage, busy, onFill }: { coverage: Coverage; type: string; canManage: boolean; busy: boolean; onFill: (topic: string, sub: string | null, level: number) => void }) {
  const grid = coverageGrid(coverage.rows, coverage.cells, type);
  const t = coverage.totals;
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">
        {t.active} active and {t.draft} draft questions against {t.target} wanted. {t.gap ? `${t.gap} missing.` : "Nothing missing."}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-1 text-sm">
          <caption className="sr-only">Coverage of {coverage.label} by level{type === "all" ? "" : `, ${TYPE_LABELS[type] ?? type}`}</caption>
          <thead>
            <tr>
              <th scope="col" className="px-2 py-1 text-left font-medium">Topic</th>
              {LEVELS.map((l) => <th key={l} scope="col" className="px-2 py-1 text-center font-medium">Level {l}</th>)}
            </tr>
          </thead>
          <tbody>
            {coverage.rows.map((r, i) => {
              const where = r.subtopic_name ? `${r.topic_name} / ${r.subtopic_name}` : r.topic_name;
              return (
                <tr key={`${r.topic_id}|${r.subtopic_id ?? ""}`}>
                  <th scope="row" className="px-2 py-1 text-left font-normal">
                    {r.subtopic_name ?? r.topic_name}
                    {r.subtopic_name && <span className="block text-xs text-muted-foreground">{r.topic_name}</span>}
                  </th>
                  {grid[i]!.map((c, j) => {
                    const state = cellState(c);
                    return (
                      <td
                        key={j}
                        title={describeCell(c, where, j + 1)}
                        className={cn(
                          "min-w-24 rounded-md border px-2 py-1.5 text-center align-top",
                          state === "full" && "border-success/40 bg-success/10",
                          state === "thin" && "border-warning/40 bg-warning/10",
                          state === "empty" && "border-dashed",
                        )}
                      >
                        <span className="sr-only">{describeCell(c, where, j + 1)}</span>
                        <span aria-hidden className="block tabular-nums font-medium">
                          {c.active}/{c.target}
                        </span>
                        {c.draft > 0 && <span aria-hidden className="block text-xs text-muted-foreground">+{c.draft} draft</span>}
                        {canManage && c.gap > 0 && (
                          <Button size="sm" variant="ghost" className="mt-1 h-7 px-2 text-xs" disabled={busy} aria-label={`Fill ${c.gap} missing: ${where}, level ${j + 1}`} onClick={() => onFill(r.topic_id, r.subtopic_id, j + 1)}>
                            Fill {c.gap}
                          </Button>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">Each cell shows active questions against the number wanted. Drafts waiting for review already count towards what is missing.</p>
    </div>
  );
}
