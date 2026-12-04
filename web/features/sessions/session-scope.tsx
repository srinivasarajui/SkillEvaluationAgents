import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ScopeBadge } from "@/features/scope/scope-badge";
import type { SessionDetail } from "@/lib/queries";

type Scope = NonNullable<SessionDetail["scope"]>;
type Item = SessionDetail["items"][number];

/** Counts of the served bank questions by scope check, for the summary line. */
export function scopeCheckCounts(items: Pick<Item, "question_id" | "scope_check">[]) {
  const out: Record<string, number> = {};
  for (const i of items) if (i.question_id && i.scope_check) out[i.scope_check] = (out[i.scope_check] ?? 0) + 1;
  return out;
}

/** One plain line per topic: "React 19, JavaScript · leaves out Redux". */
export function scopeLine(t: Scope["topics"][number]): string {
  const inc = t.open ? "Any technology (no scope named)" : t.includes.join(", ") || "Nothing named";
  return t.excludes.length ? `${inc} · leaves out ${t.excludes.join(", ")}` : inc;
}

/** The scope a session ran under, and the scope check of each question it served. */
export function SessionScope({ scope, items }: { scope: SessionDetail["scope"]; items: Item[] }) {
  const served = items.filter((i) => i.question_id);
  const counts = scopeCheckCounts(served);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Scope</CardTitle>
        <CardDescription>
          {scope
            ? `${scope.frozen ? "Fixed when the test was published" : "The test's current scope"} (version ${scope.version}). Questions, grading and the report stay inside it.`
            : "The scope for this session could not be loaded."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        {scope && scope.topics.length > 0 && (
          <ul className="grid gap-2 text-sm">
            {scope.topics.map((t) => (
              <li key={t.topic} className="grid gap-0.5">
                <span className="font-medium">{t.topic}</span>
                <span className="text-muted-foreground">{scopeLine(t)}</span>
              </li>
            ))}
          </ul>
        )}
        {served.length === 0 ? (
          <p className="text-sm text-muted-foreground">No bank questions were served.</p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              {Object.entries(counts).map(([k, n]) => `${n} ${k === "pass" ? "in scope" : k === "fail" ? "out of scope" : k === "overridden" ? "kept by staff" : "not checked yet"}`).join(" · ")}
            </p>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">Question</TableHead>
                    <TableHead scope="col">Topic</TableHead>
                    <TableHead scope="col">Scope check</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {served.map((i) => (
                    <TableRow key={i.id}>
                      <TableCell>{i.seq}</TableCell>
                      <TableCell>{i.subtopic ? `${i.topic} / ${i.subtopic}` : i.topic}</TableCell>
                      <TableCell>{i.scope_check ? <ScopeBadge status={i.scope_check} /> : <Badge variant="outline">Unknown</Badge>}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
