import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { CopyField } from "@/components/copy-field";
import { MailStatus } from "@/components/mail-status";
import { PageHeader, usePageTitle } from "@/components/page";
import { EmptyState, ErrorState, LoadingState, NoAccess } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, errorMessage, unwrap } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { can } from "@/lib/permissions";
import { peopleQuery } from "@/lib/queries";
import { useDebounced } from "@/lib/use-debounced";

export const Route = createFileRoute("/admin/people")({ component: PeoplePage });

interface Person {
  id: string;
  name: string;
  email: string;
  kind: string;
  created_at: string;
  has_account: number;
  sessions: number;
}

/** Everyone who has been invited to a test, and whether they have an account. */
function PeoplePage() {
  usePageTitle("Test takers");
  const { me } = Route.useRouteContext();
  const allowed = can(me, "invitations.manage", "sessions.view");
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim());
  const people = useQuery({ ...peopleQuery(q), enabled: allowed });
  const queryClient = useQueryClient();
  const [result, setResult] = useState<{ person: Person; url: string | null; status: string; mail: { channel: string; sent: boolean } | null } | null>(null);
  const give = useMutation({
    mutationFn: (p: Person) => unwrap(api.admin.people[":id"].account.$post({ param: { id: p.id }, json: { notify: true } })),
    onSuccess: (r, p) => {
      setResult({ person: p, url: r.accept_url, status: r.status, mail: r.email });
      void queryClient.invalidateQueries({ queryKey: ["people"] });
    },
    onError: (e) => toast(errorMessage(e)),
  });
  if (!allowed) return <NoAccess what="test takers" />;
  const rows = (people.data?.people ?? []) as unknown as Person[];
  return (
    <>
      <PageHeader title="Test takers" description="People invited to tests. Give someone with only private links an account so their tests and results are in one place." />
      <div className="mb-4 grid max-w-md gap-1.5">
        <Label htmlFor="p-search">Search</Label>
        <Input id="p-search" type="search" placeholder="Name or email" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {people.isPending ? (
        <LoadingState label="Loading test takers" />
      ) : people.isError ? (
        <ErrorState error={people.error} onRetry={() => people.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState title={q ? "Nobody matches" : "Nobody invited yet"}>People appear here when you invite them to a test.</EmptyState>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead className="text-right">Sessions</TableHead>
              <TableHead>Account</TableHead>
              <TableHead>First invited</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((p) => (
              <TableRow key={p.id}>
                <TableCell>
                  <span className="font-medium">{p.name}</span>
                  <span className="block text-xs text-muted-foreground">{p.email}</span>
                </TableCell>
                <TableCell className="capitalize">{p.kind}</TableCell>
                <TableCell className="text-right tabular-nums">{p.sessions}</TableCell>
                <TableCell>{p.has_account ? <Badge variant="success">Has an account</Badge> : <Badge variant="outline">Link only</Badge>}</TableCell>
                <TableCell className="text-muted-foreground">{formatDate(p.created_at)}</TableCell>
                <TableCell className="text-right">
                  {!p.has_account && can(me, "invitations.manage") && (
                    <Button variant="outline" size="sm" disabled={give.isPending} onClick={() => give.mutate(p)}>
                      Give an account
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Dialog open={!!result} onOpenChange={(o) => !o && setResult(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Account for {result?.person.name}</DialogTitle>
            <DialogDescription>
              {result?.status === "has_account" ? "They already had an account; it is now linked." : "Once they accept, their tests and results show under My tests."}
            </DialogDescription>
          </DialogHeader>
          {result?.url && <CopyField label="Account invitation link" value={result.url} />}
          {result && <MailStatus email={result.mail} to={result.person.email} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
