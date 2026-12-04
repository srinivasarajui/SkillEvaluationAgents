import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, LoadingState } from "@/components/states";
import { api, errorMessage, unwrap } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { CONCERN_LABELS, EVENT_LABELS, LEVEL_LABELS, type ProctoringLevel } from "./labels";

const staff = api.proctoring.sessions[":id"];
export type IntegrityData = InferResponseType<(typeof staff)["$get"], 200>;
type TimelineEvent = IntegrityData["events"][number];
type Snapshot = IntegrityData["snapshots"][number];

export const integrityQuery = (sessionId: string) => ({
  queryKey: ["sessions", sessionId, "integrity"],
  queryFn: () => unwrap(staff.$get({ param: { id: sessionId } })),
});

const concernVariant = { low: "secondary", medium: "warning", high: "destructive" } as const;

function seconds(ms: number | null) {
  if (!ms) return "";
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ""}`.trim();
}

function eventDetail(e: TimelineEvent): string {
  const d = e.detail as Record<string, unknown>;
  const parts: string[] = [];
  if (e.duration_ms) parts.push(seconds(e.duration_ms));
  if (typeof d.chars === "number") parts.push(`${d.chars} characters`);
  if (typeof d.faces === "number") parts.push(`${d.faces} faces`);
  if (typeof d.from === "string" && typeof d.to === "string") parts.push(`${d.from} → ${d.to}`);
  if (typeof d.camera === "string" && e.type === "consent") parts.push(`camera: ${d.camera}`);
  if (typeof d.reason === "string") parts.push(String(d.reason).replace(/_/g, " "));
  return parts.join(" · ");
}

type Row = { at: string; kind: "event"; e: TimelineEvent } | { at: string; kind: "snapshot"; s: Snapshot };

/** Events and snapshots in time order. */
export function timeline(events: TimelineEvent[], snapshots: Snapshot[]): Row[] {
  return [
    ...events.map((e) => ({ at: e.occurred_at, kind: "event" as const, e })),
    ...snapshots.map((s) => ({ at: s.taken_at, kind: "snapshot" as const, s })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

function ReviewForm({ sessionId, data }: { sessionId: string; data: IntegrityData }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState(data.review?.note ?? "");
  const reviewed = data.review?.status === "reviewed";
  const save = useMutation({
    mutationFn: (status: "reviewed" | "open") => unwrap(staff.review.$post({ param: { id: sessionId }, json: { status, note } })),
    onSuccess: (r) => {
      toast(r.review.status === "reviewed" ? "Marked as reviewed" : "Reopened");
      void queryClient.invalidateQueries({ queryKey: ["sessions", sessionId, "integrity"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });
  return (
    <form
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate("reviewed");
      }}
    >
      <Label htmlFor={`integrity-note-${sessionId}`}>Reviewer note</Label>
      <Textarea id={`integrity-note-${sessionId}`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={5000} />
      {reviewed && data.review?.reviewed_at && (
        <p className="text-xs text-muted-foreground">Reviewed {formatDateTime(data.review.reviewed_at)}</p>
      )}
      {save.isError && (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(save.error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={save.isPending}>
          {reviewed ? "Save note" : "Mark as reviewed"}
        </Button>
        {reviewed && (
          <Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate("open")}>
            Reopen
          </Button>
        )}
      </div>
    </form>
  );
}

/** Staff (proctoring.view): advisory summary, timeline with snapshots, and the review with a note. */
export function IntegrityPanel({ sessionId }: { sessionId: string }) {
  const q = useQuery(integrityQuery(sessionId));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Integrity</CardTitle>
        <CardDescription>Proctoring signals for a person to review. They never end a test or change the score, and one event alone never raises the concern.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        {q.isPending ? (
          <LoadingState label="Loading the integrity summary" rows={2} />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <IntegrityBody sessionId={sessionId} data={q.data} />
        )}
      </CardContent>
    </Card>
  );
}

function IntegrityBody({ sessionId, data }: { sessionId: string; data: IntegrityData }) {
  const level = data.level as ProctoringLevel;
  const rows = timeline(data.events, data.snapshots);
  const consent = data.consent as { camera?: string; face_checks_off?: boolean } | null;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant={concernVariant[data.concern]}>{CONCERN_LABELS[data.concern]}</Badge>
        <Badge variant="outline">Proctoring: {LEVEL_LABELS[level]}</Badge>
        {data.review?.status === "reviewed" && <Badge variant="success">Reviewed</Badge>}
        {data.override_reason && (
          <span className="text-muted-foreground">
            Changed from {LEVEL_LABELS[data.test_level as ProctoringLevel]} for this person: {data.override_reason}
          </span>
        )}
      </div>
      {level === "camera" && consent && (
        <p className="text-sm text-muted-foreground">
          Camera: {consent.camera === "granted" ? "used with consent" : "not used"}
          {consent.face_checks_off ? "; face checks turned off at the person's request" : ""}.
        </p>
      )}
      {data.summary.lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">{level === "off" ? "Proctoring was off for this session." : "Nothing was recorded."}</p>
      ) : (
        <ul className="ml-5 grid list-disc gap-1 text-sm">
          {data.summary.lines.map((l) => (
            <li key={l.key}>{l.text}</li>
          ))}
        </ul>
      )}

      {data.snapshots.some((s) => s.url) && (
        <section aria-label="Snapshots" className="grid gap-2">
          <h3 className="text-sm font-semibold">Snapshots</h3>
          <ul className="flex flex-wrap gap-3">
            {data.snapshots
              .filter((s) => s.url)
              .map((s) => (
                <li key={s.id} className="grid gap-1 text-xs text-muted-foreground">
                  <a href={s.url!} target="_blank" rel="noreferrer" className="rounded-md focus-visible:outline-2 focus-visible:outline-ring">
                    <img
                      src={s.url!}
                      alt={`Camera snapshot at ${formatDateTime(s.taken_at)}${s.face_count === null ? "" : `, ${s.face_count} face${s.face_count === 1 ? "" : "s"} detected`}`}
                      loading="lazy"
                      width={160}
                      height={120}
                      className="h-[120px] w-[160px] rounded-md border bg-muted object-cover"
                    />
                  </a>
                  <span>
                    {formatDateTime(s.taken_at)} · {s.reason === "event" ? "on a signal" : "random"}
                  </span>
                </li>
              ))}
          </ul>
          <p className="text-xs text-muted-foreground">Links expire after a few minutes; reload the page to see them again. Snapshots are deleted after {data.retention_days} days.</p>
        </section>
      )}

      {rows.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm font-medium">Timeline ({rows.length})</summary>
          <Table className="mt-2">
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>What</TableHead>
                <TableHead>Detail</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) =>
                r.kind === "event" ? (
                  <TableRow key={`e${r.e.id}`}>
                    <TableCell className="tabular-nums">{formatDateTime(r.at)}</TableCell>
                    <TableCell>{EVENT_LABELS[r.e.type] ?? r.e.type}</TableCell>
                    <TableCell className="text-muted-foreground">{eventDetail(r.e) || "–"}</TableCell>
                  </TableRow>
                ) : (
                  <TableRow key={`s${r.s.id}`}>
                    <TableCell className="tabular-nums">{formatDateTime(r.at)}</TableCell>
                    <TableCell>Snapshot</TableCell>
                    <TableCell className="text-muted-foreground">{r.s.deleted_at ? "Deleted after the retention period" : r.s.reason === "event" ? "Taken on a signal" : "Random"}</TableCell>
                  </TableRow>
                ),
              )}
            </TableBody>
          </Table>
        </details>
      )}
      {level !== "off" && <ReviewForm key={data.review?.reviewed_at ?? "open"} sessionId={sessionId} data={data} />}
    </>
  );
}

/** Older sessions (before proctoring levels) and staff without proctoring.view: the legacy signal counts. */
export function LegacySignals({ events }: { events: { type: string; detail: string; occurred_at: string }[] }) {
  if (events.length === 0) return null;
  const counts = events.reduce<Record<string, number>>((a, e) => ({ ...a, [e.type]: (a[e.type] ?? 0) + 1 }), {});
  return (
    <Card>
      <CardHeader>
        <CardTitle>Integrity signals</CardTitle>
        <CardDescription>Context for reviewers. They never change the score.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-wrap gap-2">
          {Object.entries(counts).map(([k, v]) => (
            <li key={k}>
              <Badge variant="outline">
                {EVENT_LABELS[k] ?? k}: {v}
              </Badge>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
