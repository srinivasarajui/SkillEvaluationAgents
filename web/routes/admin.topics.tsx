import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Pencil, Plus, Tags, Trash2 } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Field } from "@/components/field";
import { PageHeader, usePageTitle } from "@/components/page";
import { EmptyState, ErrorState, LoadingState, NoAccess } from "@/components/states";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { TopicScopeDialog } from "@/features/scope/topic-scope-dialog";
import { api, ApiError, errorMessage, unwrap } from "@/lib/api";
import { can } from "@/lib/permissions";
import { topicsQuery, type Topic } from "@/lib/queries";

export const Route = createFileRoute("/admin/topics")({ component: TopicsPage });

const schema = z.object({ name: z.string().trim().min(1, "Enter a name").max(100), description: z.string().trim().max(2000) });
type Values = z.infer<typeof schema>;
type Editing = { mode: "create"; parent: Topic | null } | { mode: "edit"; topic: { id: string; name: string; description: string; parent_id: string | null } };

function TopicsPage() {
  usePageTitle("Topics");
  const { me } = Route.useRouteContext();
  const canEdit = can(me, "topics.manage");
  const q = useQuery({ ...topicsQuery, enabled: can(me, "topics.manage", "questions.manage", "tests.manage", "dashboard.view") });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null);
  const [scoping, setScoping] = useState<{ id: string; name: string; parent_id: string | null } | null>(null);
  const queryClient = useQueryClient();
  const del = useMutation({
    mutationFn: (id: string) => unwrap(api.admin.topics[":id"].$delete({ param: { id } })),
    onSuccess: () => {
      toast("Deleted");
      void queryClient.invalidateQueries({ queryKey: ["topics"] });
    },
    onError: (e) => toast(errorMessage(e)),
  });

  if (!can(me, "topics.manage", "questions.manage", "tests.manage", "dashboard.view")) return <NoAccess what="topics" />;
  return (
    <>
      <PageHeader
        title="Topics"
        description="Technologies and their sub-topics. Tests pick topics; questions belong to a topic and, optionally, a sub-topic."
        actions={
          canEdit && (
            <Button onClick={() => setEditing({ mode: "create", parent: null })}>
              <Plus aria-hidden /> New topic
            </Button>
          )
        }
      />
      {q.isPending ? (
        <LoadingState label="Loading topics" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.data.topics.length === 0 ? (
        <EmptyState
          title="No topics yet"
          action={
            canEdit && (
              <Button onClick={() => setEditing({ mode: "create", parent: null })}>
                <Plus aria-hidden /> Add the first topic
              </Button>
            )
          }
        >
          Add a technology such as React or PostgreSQL, then its sub-topics.
        </EmptyState>
      ) : (
        <ul className="grid gap-4">
          {q.data.topics.map((t) => (
            <li key={t.id}>
              <Card>
                <CardHeader>
                  <CardTitle>{t.name}</CardTitle>
                  <CardDescription>
                    {t.description || "No description"} · {t.question_count} question{t.question_count === 1 ? "" : "s"}
                  </CardDescription>
                  {canEdit && (
                    <div data-slot="card-action" className="col-start-2 row-span-2 row-start-1 flex gap-1 self-start justify-self-end">
                      <Button variant="ghost" size="icon-sm" aria-label={`Scope of ${t.name}`} title="Scope" onClick={() => setScoping(t)}>
                        <Tags aria-hidden />
                      </Button>
                      <Button variant="ghost" size="icon-sm" aria-label={`Edit ${t.name}`} onClick={() => setEditing({ mode: "edit", topic: t })}>
                        <Pencil aria-hidden />
                      </Button>
                      <Button variant="ghost" size="icon-sm" aria-label={`Delete ${t.name}`} onClick={() => setDeleting(t)}>
                        <Trash2 aria-hidden />
                      </Button>
                    </div>
                  )}
                </CardHeader>
                <CardContent className="grid gap-3">
                  <h3 className="text-sm font-medium">Sub-topics</h3>
                  {t.subtopics.length === 0 ? (
                    <p className="text-sm text-muted-foreground">None yet. The whole topic is tested as one.</p>
                  ) : (
                    <ul className="divide-y rounded-md border">
                      {t.subtopics.map((s) => (
                        <li key={s.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                          <div className="min-w-0 flex-1">
                            <span className="font-medium">{s.name}</span>
                            <span className="text-muted-foreground">
                              {s.description ? ` · ${s.description}` : ""} · {s.question_count} question{s.question_count === 1 ? "" : "s"}
                            </span>
                          </div>
                          {canEdit && (
                            <>
                              <Button variant="ghost" size="icon-sm" aria-label={`Scope of ${s.name}`} title="Scope" onClick={() => setScoping(s)}>
                                <Tags aria-hidden />
                              </Button>
                              <Button variant="ghost" size="icon-sm" aria-label={`Edit ${s.name}`} onClick={() => setEditing({ mode: "edit", topic: s })}>
                                <Pencil aria-hidden />
                              </Button>
                              <Button variant="ghost" size="icon-sm" aria-label={`Delete ${s.name}`} onClick={() => setDeleting(s)}>
                                <Trash2 aria-hidden />
                              </Button>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {canEdit && (
                    <Button variant="outline" size="sm" className="w-fit" onClick={() => setEditing({ mode: "create", parent: t })}>
                      <Plus aria-hidden /> Add sub-topic
                    </Button>
                  )}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {editing && <TopicDialog editing={editing} onClose={() => setEditing(null)} />}
      {scoping && <TopicScopeDialog topic={scoping} canEdit={canEdit} onClose={() => setScoping(null)} />}
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete "{deleting?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>Topics that have sub-topics, or are used by questions, tests or sessions, can't be deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction destructive onClick={() => deleting && del.mutate(deleting.id)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function TopicDialog({ editing, onClose }: { editing: Editing; onClose: () => void }) {
  const queryClient = useQueryClient();
  const initial = editing.mode === "edit" ? { name: editing.topic.name, description: editing.topic.description } : { name: "", description: "" };
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: initial });
  const save = useMutation({
    mutationFn: (v: Values) =>
      editing.mode === "edit"
        ? unwrap(api.admin.topics[":id"].$patch({ param: { id: editing.topic.id }, json: v }))
        : unwrap(api.admin.topics.$post({ json: { ...v, parent_id: editing.parent?.id ?? null } })),
    onSuccess: () => {
      toast(editing.mode === "edit" ? "Saved" : "Added");
      void queryClient.invalidateQueries({ queryKey: ["topics"] });
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) form.setError("name", { message: e.message });
    },
  });
  const title =
    editing.mode === "edit"
      ? `Edit ${editing.topic.parent_id ? "sub-topic" : "topic"}`
      : editing.parent
        ? `New sub-topic of ${editing.parent.name}`
        : "New topic";
  const { errors } = form.formState;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{editing.mode === "create" && !editing.parent ? "A technology or skill area, e.g. React." : "A narrower area inside the topic, e.g. Hooks."}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))}>
          <Field label="Name" error={errors.name?.message}>
            <Input autoFocus {...form.register("name")} />
          </Field>
          <Field label="Description" optional error={errors.description?.message} hint="Helps the AI write relevant questions.">
            <Textarea rows={3} {...form.register("description")} />
          </Field>
          {save.isError && !(save.error instanceof ApiError && save.error.status === 409) && (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(save.error)}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
