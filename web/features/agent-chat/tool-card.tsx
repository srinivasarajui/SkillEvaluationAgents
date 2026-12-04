import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, CircleAlert, Loader2, PencilLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, unwrap } from "@/lib/api";
import { buildProgress, type ToolView } from "./chat-model";

/**
 * One write step in the conversation: an approval card while it waits (Approve / Change), then what
 * came of it. Approving is the only way anything is written.
 */
export function ToolCard({ view, onApprove, onChange, busy }: { view: ToolView; onApprove: () => void; onChange: () => void; busy: boolean }) {
  if (view.kind === "changed") {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <PencilLine className="size-4" aria-hidden /> {view.title}
      </p>
    );
  }
  if (view.kind === "failed") {
    return (
      <div className="flex gap-2 rounded-md border bg-muted/40 p-3 text-sm" role="note">
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div>
          <p className="font-medium">{view.title}</p>
          <p className="text-muted-foreground">{view.message}</p>
        </div>
      </div>
    );
  }
  const lines = (
    <ul className="grid gap-0.5 text-sm text-muted-foreground">
      {view.lines.map((l) => (
        <li key={l}>{l}</li>
      ))}
    </ul>
  );
  if (view.kind === "pending") {
    return (
      <section aria-label={view.title} className="grid gap-3 rounded-lg border border-primary/40 bg-card p-4 shadow-xs">
        <h3 className="font-medium">{view.title}</h3>
        {lines}
        <p className="text-sm">It is created as a draft. Nothing is published or sent to anyone.</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={onApprove} disabled={busy}>
            Approve
          </Button>
          <Button variant="outline" onClick={onChange} disabled={busy}>
            Change
          </Button>
        </div>
      </section>
    );
  }
  if (view.kind === "working") {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> {view.title}…
      </p>
    );
  }
  return (
    <section aria-label={view.title} className="grid gap-2 rounded-lg border bg-card p-4">
      <h3 className="flex items-center gap-2 font-medium">
        <CheckCircle2 className="size-4 text-primary" aria-hidden /> {view.title}
      </h3>
      {lines}
      {view.buildId && <BuildProgress id={view.buildId} />}
      {view.link && (
        <Link to={view.link.to as never} className="w-fit text-sm font-medium underline underline-offset-4">
          {view.link.label}
        </Link>
      )}
    </section>
  );
}

/** Polls the build while it runs (bank_builds is the only source of progress). */
function BuildProgress({ id }: { id: string }) {
  const q = useQuery({
    queryKey: ["agents", "builds", id],
    queryFn: () => unwrap(api.agents.builds[":id"].$get({ param: { id } })),
    refetchInterval: (query) => (["running", "queued"].includes(String(query.state.data?.build.status ?? "running")) ? 2000 : false),
  });
  if (!q.data) return null;
  const b = q.data.build as { status: string; total: number; made: number; rejected: number; error: string | null };
  const p = buildProgress(b);
  return (
    <div className="grid gap-1">
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label="Build progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(p.fraction * 100)}
      >
        <div className="h-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${p.fraction * 100}%` }} />
      </div>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {p.text}
      </p>
    </div>
  );
}
