import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Field } from "@/components/field";
import { PageHeader, usePageTitle } from "@/components/page";
import { ErrorState, LoadingState, NoAccess } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiError, errorMessage, unwrap } from "@/lib/api";
import { can } from "@/lib/permissions";
import { cohortsQuery, teamsQuery, type Me } from "@/lib/queries";

const COHORT_KINDS: Record<string, string> = { drive: "Hiring drive", batch: "Batch", other: "Other" };

const nameSchema = z.object({ name: z.string().trim().min(1, "Enter a name").max(120), kind: z.enum(["drive", "batch", "other"]) });
type NameValues = z.infer<typeof nameSchema>;

/**
 * Cohorts (a named hiring drive or batch, picked when inviting) and teams (set on employees). Questions
 * are spread within each group, so people in the same drive or team see varied questions.
 */
export function GroupsPage({ me }: { me: Me }) {
  usePageTitle("Cohorts and teams");
  if (!can(me, "cohorts.manage")) return <NoAccess what="cohorts and teams" />;
  return (
    <>
      <PageHeader
        title="Cohorts and teams"
        description="Group people so questions are spread within each group. Pick a cohort when you invite someone; a team is kept on the person."
      />
      <div className="grid gap-6 lg:grid-cols-2 [&>*]:min-w-0">
        <GroupList kind="cohort" />
        <GroupList kind="team" />
      </div>
    </>
  );
}

function GroupList({ kind }: { kind: "cohort" | "team" }) {
  const queryClient = useQueryClient();
  const cohorts = useQuery({ ...cohortsQuery, enabled: kind === "cohort" });
  const teams = useQuery({ ...teamsQuery, enabled: kind === "team" });
  const q = kind === "cohort" ? cohorts : teams;
  const key = kind === "cohort" ? ["cohorts"] : ["teams"];
  const form = useForm<NameValues>({ resolver: zodResolver(nameSchema), defaultValues: { name: "", kind: "drive" } });
  const create = useMutation({
    mutationFn: (v: NameValues): Promise<unknown> =>
      kind === "cohort" ? unwrap(api.admin.cohorts.$post({ json: v })) : unwrap(api.admin.teams.$post({ json: { name: v.name } })),
    onSuccess: () => {
      toast(kind === "cohort" ? "Cohort added" : "Team added");
      form.reset({ name: "", kind: form.getValues("kind") });
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const archive = useMutation({
    mutationFn: ({ id, archived }: { id: string; archived: boolean }): Promise<unknown> =>
      kind === "cohort"
        ? unwrap(api.admin.cohorts[":id"].$patch({ param: { id }, json: { archived } }))
        : unwrap(api.admin.teams[":id"].$patch({ param: { id }, json: { archived } })),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: key }),
    onError: (e) => toast(errorMessage(e)),
  });
  const rows: { id: string; name: string; detail: string; archived: boolean }[] =
    kind === "cohort"
      ? (cohorts.data?.cohorts ?? []).map((c) => ({ id: c.id, name: c.name, detail: `${COHORT_KINDS[c.kind] ?? c.kind} · ${c.session_count} sessions`, archived: c.archived }))
      : (teams.data?.teams ?? []).map((t) => ({ id: t.id, name: t.name, detail: `${t.member_count} people`, archived: t.archived }));
  const { errors } = form.formState;
  const fieldErrors = create.error instanceof ApiError ? create.error.fieldErrors() : {};
  const title = kind === "cohort" ? "Cohorts" : "Teams";
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          {kind === "cohort" ? "A hiring drive or batch, for example Campus drive Hyderabad 2026." : "A department or group of employees."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <form className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end" noValidate onSubmit={form.handleSubmit((v) => create.mutate(v))}>
          <Field label={kind === "cohort" ? "New cohort" : "New team"} error={errors.name?.message ?? fieldErrors.name}>
            <Input autoComplete="off" {...form.register("name")} />
          </Field>
          {kind === "cohort" ? (
            <Field label="Kind">
              <NativeSelect {...form.register("kind")}>
                {Object.entries(COHORT_KINDS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          ) : (
            <span aria-hidden />
          )}
          <Button type="submit" disabled={create.isPending}>
            <Plus aria-hidden /> Add
          </Button>
          {create.isError && !Object.keys(fieldErrors).length && (
            <p role="alert" className="text-sm text-destructive sm:col-span-3">
              {errorMessage(create.error)}
            </p>
          )}
        </form>
        {q.isPending ? (
          <LoadingState label={`Loading ${title.toLowerCase()}`} rows={2} />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Details</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">
                    {r.name}{" "}
                    {r.archived && (
                      <Badge variant="outline" className="ml-1">
                        Archived
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{r.detail}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="sm" disabled={archive.isPending} onClick={() => archive.mutate({ id: r.id, archived: !r.archived })}>
                      {r.archived ? "Restore" : "Archive"}
                      <span className="sr-only"> {r.name}</span>
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
