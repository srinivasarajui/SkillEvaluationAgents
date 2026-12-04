import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Lock, Plus } from "lucide-react";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Field, FieldSet } from "@/components/field";
import { PageHeader, usePageTitle } from "@/components/page";
import { ErrorState, LoadingState, NoAccess } from "@/components/states";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, errorMessage, unwrap } from "@/lib/api";
import { can } from "@/lib/permissions";
import { type PermissionInfo, permissionsQuery, type Role, rolesQuery } from "@/lib/queries";

export const Route = createFileRoute("/admin/roles")({ component: RolesPage });

function RolesPage() {
  usePageTitle("Roles");
  const { me } = Route.useRouteContext();
  const allowed = can(me, "roles.manage");
  const roles = useQuery({ ...rolesQuery, enabled: allowed });
  const catalog = useQuery({ ...permissionsQuery, enabled: allowed });
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const [deleting, setDeleting] = useState<Role | null>(null);
  const queryClient = useQueryClient();
  const del = useMutation({
    mutationFn: (id: string) => unwrap(api.admin.roles[":id"].$delete({ param: { id } })),
    onSuccess: () => {
      toast("Role deleted");
      void queryClient.invalidateQueries({ queryKey: ["roles"] });
      void queryClient.invalidateQueries({ queryKey: ["users"] });
    },
    onError: (e) => toast(errorMessage(e)),
  });
  if (!allowed) return <NoAccess what="roles" />;
  const labels = new Map((catalog.data?.permissions ?? []).map((p) => [p.id, p.label]));
  return (
    <>
      <PageHeader
        title="Roles"
        description="A role is a set of permissions. People can hold several roles; they can do whatever any of their roles allows."
        actions={
          <Button onClick={() => setEditing("new")} disabled={!catalog.isSuccess}>
            <Plus aria-hidden /> New role
          </Button>
        }
      />
      {roles.isPending ? (
        <LoadingState label="Loading roles" />
      ) : roles.isError ? (
        <ErrorState error={roles.error} onRetry={() => roles.refetch()} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Role</TableHead>
              <TableHead>Permissions</TableHead>
              <TableHead className="text-right">People</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {roles.data.roles.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="align-top">
                  <span className="flex items-center gap-2 font-medium">
                    {r.name}
                    {r.is_system && (
                      <Badge variant="outline">
                        <Lock aria-hidden /> Built-in
                      </Badge>
                    )}
                  </span>
                  {r.description && <span className="block text-xs text-muted-foreground">{r.description}</span>}
                </TableCell>
                <TableCell className="max-w-md align-top whitespace-normal">
                  {r.is_system ? (
                    <span className="text-sm">Every permission</span>
                  ) : r.permissions.length === 0 ? (
                    <span className="text-sm text-muted-foreground">None</span>
                  ) : (
                    <span className="flex flex-wrap gap-1">
                      {r.permissions.map((p) => (
                        <Badge key={p} variant="secondary">
                          {labels.get(p) ?? p}
                        </Badge>
                      ))}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right align-top tabular-nums">{r.user_count}</TableCell>
                <TableCell className="text-right align-top">
                  {r.is_system ? (
                    <Button variant="ghost" size="sm" onClick={() => setEditing(r)}>
                      View
                    </Button>
                  ) : (
                    <span className="flex justify-end gap-1">
                      <Button variant="ghost" size="sm" onClick={() => setEditing(r)} aria-label={`Edit ${r.name}`}>
                        Edit
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setDeleting(r)} aria-label={`Delete ${r.name}`}>
                        Delete
                      </Button>
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {editing && catalog.data && <RoleDialog role={editing === "new" ? null : editing} catalog={catalog.data.permissions} mine={me.permissions} onClose={() => setEditing(null)} />}
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the "{deleting?.name}" role?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting?.user_count ? `${deleting.user_count} ${deleting.user_count === 1 ? "person loses" : "people lose"} the permissions it gives.` : "Nobody holds this role."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction destructive onClick={() => deleting && del.mutate(deleting.id)}>
              Delete role
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

const schema = z.object({
  name: z.string().trim().min(1, "Give the role a name").max(60),
  description: z.string().trim().max(500),
  permissions: z.array(z.string()),
});
type Values = z.infer<typeof schema>;

/** Create or edit a role, choosing permissions from the catalog, grouped and explained. */
function RoleDialog({ role, catalog, mine, onClose }: { role: Role | null; catalog: PermissionInfo[]; mine: string[]; onClose: () => void }) {
  const queryClient = useQueryClient();
  const readOnly = !!role?.is_system;
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { name: role?.name ?? "", description: role?.description ?? "", permissions: role?.permissions ?? [] } });
  const save = useMutation({
    mutationFn: (v: Values) => (role ? unwrap(api.admin.roles[":id"].$patch({ param: { id: role.id }, json: v })) : unwrap(api.admin.roles.$post({ json: v }))),
    onSuccess: () => {
      toast(role ? "Role saved" : "Role created");
      void queryClient.invalidateQueries({ queryKey: ["roles"] });
      void queryClient.invalidateQueries({ queryKey: ["users"] });
      void queryClient.invalidateQueries({ queryKey: ["me"] });
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409 && /named/.test(e.message)) form.setError("name", { message: e.message });
    },
  });
  const groups = [...new Set(catalog.map((p) => p.group))];
  const { errors } = form.formState;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{readOnly ? `${role?.name} role` : role ? `Edit ${role.name}` : "New role"}</DialogTitle>
          <DialogDescription>
            {readOnly ? "The built-in Admin role always has every permission. It can't be changed or deleted." : "You can only give permissions you hold yourself."}
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" error={errors.name?.message}>
              <Input disabled={readOnly} {...form.register("name")} />
            </Field>
            <Field label="Description" optional>
              <Textarea rows={1} disabled={readOnly} {...form.register("description")} />
            </Field>
          </div>
          <Controller
            control={form.control}
            name="permissions"
            render={({ field }) => (
              <div className="grid gap-5">
                {groups.map((g) => (
                  <FieldSet key={g} legend={g}>
                    {catalog
                      .filter((p) => p.group === g)
                      .map((p) => {
                        const notMine = !mine.includes(p.id);
                        return (
                          <div key={p.id} className="flex items-start gap-3">
                            <Checkbox
                              id={`perm-${p.id}`}
                              className="mt-0.5"
                              disabled={readOnly || notMine}
                              checked={readOnly || field.value.includes(p.id)}
                              onCheckedChange={(c) => field.onChange(c === true ? [...field.value, p.id] : field.value.filter((x) => x !== p.id))}
                              aria-describedby={`perm-${p.id}-desc`}
                            />
                            <div className="grid gap-0.5">
                              <label htmlFor={`perm-${p.id}`} className="text-sm font-medium">
                                {p.label} <code className="font-mono text-xs font-normal text-muted-foreground">{p.id}</code>
                              </label>
                              <p id={`perm-${p.id}-desc`} className="text-xs text-muted-foreground">
                                {p.description}
                                {notMine && !readOnly ? " You don't hold this permission, so you can't change it." : ""}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                  </FieldSet>
                ))}
              </div>
            )}
          />
          {save.isError && !(save.error instanceof ApiError && save.error.status === 409 && /named/.test(save.error.message)) && (
            <p role="alert" className="text-sm font-medium text-destructive">
              {errorMessage(save.error)}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              {readOnly ? "Close" : "Cancel"}
            </Button>
            {!readOnly && (
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? "Saving…" : role ? "Save role" : "Create role"}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
