import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { END_KIND_LABELS, SURPRISE_LABELS, TIER_LABELS, TYPE_LABELS } from "@/lib/format";
import type { SessionDetail } from "@/lib/queries";

type Session = SessionDetail["session"];
type Item = SessionDetail["items"][number];
type Calibration = SessionDetail["calibration"][number];
type Exposure = SessionDetail["exposure"];

/** Minutes between two ISO times, one decimal; null when either is missing. */
export function minutesBetween(from: string | null, to: string | null): number | null {
  if (!from || !to) return null;
  return Math.round(((Date.parse(to) - Date.parse(from)) / 60_000) * 10) / 10;
}

/** The staff note for how a session ended: ended early (no score) or left without finishing (score for staff only). */
export function endStateNote(s: Pick<Session, "end_kind" | "started_at" | "ended_at">, stoppedAt: number | null) {
  const used = minutesBetween(s.started_at, s.ended_at);
  const time = used === null ? "" : ` after ${used} minutes`;
  if (s.end_kind === "ended_early") {
    return {
      title: "Ended early",
      body: `The person chose End test${stoppedAt ? ` at question ${stoppedAt}` : ""}${time}. There is no score for this session. The answers are below.`,
    };
  }
  if (s.end_kind === "left_without_finishing") {
    return {
      title: "Left without finishing",
      body: `Time ran out after the person had stopped responding${time}. The score below is for staff only; the person was not shown it.`,
    };
  }
  return null;
}

export function EndStateNotice({ session, items }: { session: Session; items: Item[] }) {
  const stopped = items.find((i) => i.id === session.ended_item_id);
  const note = endStateNote(session, stopped?.seq ?? null);
  if (!note) return null;
  return (
    <Alert variant="info">
      <AlertTitle>{note.title}</AlertTitle>
      <AlertDescription>{note.body}</AlertDescription>
    </Alert>
  );
}

/** One short line per decision: "suggested L3 · chose L4 (harder surprise) · served L4". */
export function decisionSummary(d: Calibration): string {
  const parts: string[] = [];
  if (d.source === "random") parts.push("random first question");
  else if (d.recommended) parts.push(`engine suggested L${d.recommended.difficulty}`);
  if (d.target && d.source !== "random") {
    const who = d.source === "agent" ? "agent chose" : "target";
    parts.push(`${who} L${d.target.difficulty}${d.surprise ? ` (${(SURPRISE_LABELS[d.surprise] ?? d.surprise).toLowerCase()})` : ""}`);
  } else if (d.target) parts.push(`target L${d.target.difficulty}`);
  if (d.served.difficulty !== null) parts.push(`served L${d.served.difficulty}`);
  return parts.join(" · ");
}

export function CalibrationLog({ calibration, items }: { calibration: Calibration[]; items: Item[] }) {
  const bySeq = new Map(items.map((i) => [i.seq, i]));
  return (
    <Card>
      <CardHeader>
        <CardTitle>How questions were chosen</CardTitle>
        <CardDescription>
          For each question: what the engine suggested, the target that was chosen and why, and what was served. The score comes only from the answers, never from these choices.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {calibration.length === 0 ? (
          <p className="text-sm text-muted-foreground">No decisions recorded for this session.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>#</TableHead>
                  <TableHead>Target</TableHead>
                  <TableHead>Decision</TableHead>
                  <TableHead>Served from</TableHead>
                  <TableHead>Reason</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {calibration.map((d) => (
                  <TableRow key={d.seq}>
                    <TableCell className="tabular-nums">{bySeq.get(d.seq)?.seq ?? d.seq}</TableCell>
                    <TableCell>
                      {d.target ? `${d.target.topic} · ${TYPE_LABELS[d.target.type] ?? d.target.type}` : "–"}
                      {d.surprise && (
                        <Badge variant="outline" className="ml-2">
                          {SURPRISE_LABELS[d.surprise] ?? d.surprise}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>{decisionSummary(d)}</TableCell>
                    <TableCell>{d.served.tier ? (TIER_LABELS[d.served.tier] ?? d.served.tier) : "–"}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {d.reason ?? ""}
                      {d.fallback_reason ? ` (fallback: ${d.fallback_reason})` : ""}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function ExposureInfo({ exposure, session, items }: { exposure: Exposure; session: Session; items: Item[] }) {
  const byQuestion = new Map(items.filter((i) => i.question_id).map((i) => [i.question_id!, i]));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Question exposure</CardTitle>
        <CardDescription>
          How often each question served here has been seen in the last {exposure.window_days} days. Cohort: {session.cohort_name ?? "none"}. Team: {session.team_name ?? "none"}. Soft cap: {exposure.soft_cap} per group.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {exposure.questions.length === 0 ? (
          <p className="text-sm text-muted-foreground">No bank questions were served.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>#</TableHead>
                  <TableHead className="text-right">Everyone</TableHead>
                  <TableHead className="text-right">This cohort</TableHead>
                  <TableHead className="text-right">This team</TableHead>
                  <TableHead className="text-right">All time</TableHead>
                  <TableHead>Cap</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {exposure.questions.map((q) => (
                  <TableRow key={q.question_id}>
                    <TableCell className="tabular-nums">{byQuestion.get(q.question_id)?.seq ?? "–"}</TableCell>
                    <TableCell className="text-right tabular-nums">{q.all_window}</TableCell>
                    <TableCell className="text-right tabular-nums">{session.cohort_id ? q.cohort_window : "–"}</TableCell>
                    <TableCell className="text-right tabular-nums">{session.team_id ? q.team_window : "–"}</TableCell>
                    <TableCell className="text-right tabular-nums">{q.all_time}</TableCell>
                    <TableCell>{q.over_cap ? <Badge variant="warning">Over</Badge> : <span className="text-muted-foreground">Under</span>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export const endKindLabel = (kind: string | null | undefined) => (kind ? (END_KIND_LABELS[kind] ?? kind) : null);
