import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { MoreHorizontal, UserPlus } from "lucide-react";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { CopyField } from "@/components/copy-field";
import { Field, FieldSet } from "@/components/field";
import { MailStatus } from "@/components/mail-status";
import { PageHeader, usePageTitle } from "@/components/page";
import { EmptyState, ErrorState, LoadingState, NoAccess } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, ApiError, errorMessage, unwrap } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { can } from "@/lib/permissions";
import { type AccountInvitation, invitationsQuery, type Role, rolesQuery, type User, usersQuery } from "@/lib/queries";
import { useDebounced } from "@/lib/use-debounced";

export const Route = createFileRoute("/admin/users")({ component: UsersPage });

const METHOD_LABELS: Record<string, string> = { credential: "Password", google: "Google", microsoft: "Microsoft" };

function UsersPage() {
  usePageTitle("Users");
  const { me } = Route.useRouteContext();
  const [inviting, setInviting] = useState(false);
  if (!can(me, "users.manage")) return <NoAccess what="users" />;
  return (
    <>
      <PageHeader
        title="Users"
        description="Staff sign in to this console; test takers with an account see only their own tests. Accounts are by invitation only."
        actions={
          <Button onClick={() => setInviting(true)}>
            <UserPlus aria-hidden /> Invite staff
          </Button>
        }
      />
      <Tabs defaultValue="users">
        <TabsList>
          <TabsTrigger value="users">People with accounts</TabsTrigger>
          <TabsTrigger value="invitations">Invitations</TabsTrigger>
        </TabsList>
        <TabsContent value="users">
          <UsersTab />
        </TabsContent>
        <TabsContent value="invitations">
          <InvitationsTab />
        </TabsContent>
      </Tabs>
      {inviting && <InviteStaffDialog onClose={() => setInviting(false)} />}
    </>
  );
}

function UsersTab() {
  const { me } = Route.useRouteContext();
  const [kind, setKind] = useState<"" | "staff" | "participant">("");
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim());
  const users = useQuery(usersQuery({ kind: kind || undefined, q: q || undefined }));
  const [editingRoles, setEditingRoles] = useState<User | null>(null);
  const [confirm, setConfirm] = useState<{ user: User; action: "ban" | "unban" | "delete" } | null>(null);
  const queryClient = useQueryClient();
  const act = useMutation({
    mutationFn: ({ user, action }: { user: User; action: "ban" | "unban" | "delete" }) =>
      action === "ban"
        ? unwrap(api.admin.users[":id"].ban.$post({ param: { id: user.id }, json: {} }))
        : action === "unban"
          ? unwrap(api.admin.users[":id"].unban.$post({ param: { id: user.id } }))
          : unwrap(api.admin.users[":id"].$delete({ param: { id: user.id } })),
    onSuccess: (_r, v) => {
      toast(v.action === "ban" ? `${v.user.name} is suspended` : v.action === "unban" ? `${v.user.name} can sign in again` : `${v.user.name}'s account is deleted`);
      void queryClient.invalidateQueries({ queryKey: ["users"] });
      void queryClient.invalidateQueries({ queryKey: ["roles"] });
    },
    onError: (e) => toast(errorMessage(e)),
  });
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
        <div className="grid gap-1.5">
          <Label htmlFor="u-kind">Show</Label>
          <NativeSelect id="u-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="">Everyone</option>
            <option value="staff">Staff</option>
            <option value="participant">Test takers</option>
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="u-search">Search</Label>
          <Input id="u-search" type="search" placeholder="Name, username or email" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>
      {users.isPending ? (
        <LoadingState label="Loading users" />
      ) : users.isError ? (
        <ErrorState error={users.error} onRetry={() => users.refetch()} />
      ) : users.data.users.length === 0 ? (
        <EmptyState title={q || kind ? "Nobody matches" : "No users yet"}>Invite staff with the button above. Test takers get accounts when you invite them to a test.</EmptyState>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead>Roles</TableHead>
              <TableHead>Signs in with</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.data.users.map((u) => {
              const self = me.user?.id === u.id;
              return (
                <TableRow key={u.id}>
                  <TableCell>
                    <span className="font-medium">
                      {u.name}
                      {self && <span className="font-normal text-muted-foreground"> (you)</span>}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {u.username ? `@${u.username} · ` : ""}
                      {u.email}
                    </span>
                  </TableCell>
                  <TableCell>{u.kind === "staff" ? "Staff" : "Test taker"}</TableCell>
                  <TableCell className="whitespace-normal">
                    {u.kind !== "staff" ? (
                      <span className="text-muted-foreground">–</span>
                    ) : u.roles.length ? (
                      <span className="flex flex-wrap gap-1">
                        {u.roles.map((r) => (
                          <Badge key={r.id} variant="secondary">
                            {r.name}
                          </Badge>
                        ))}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">No roles</span>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">{u.sign_in_methods.map((m) => METHOD_LABELS[m] ?? m).join(", ") || "–"}</TableCell>
                  <TableCell>{u.banned ? <Badge variant="destructive">Suspended</Badge> : <Badge variant="secondary">Active</Badge>}</TableCell>
                  <TableCell className="text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${u.name}`}>
                          <MoreHorizontal aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {u.kind === "staff" && <DropdownMenuItem onSelect={() => setEditingRoles(u)}>Change roles</DropdownMenuItem>}
                        {!self &&
                          (u.banned ? (
                            <DropdownMenuItem onSelect={() => act.mutate({ user: u, action: "unban" })}>Reinstate</DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem onSelect={() => setConfirm({ user: u, action: "ban" })}>Suspend</DropdownMenuItem>
                          ))}
                        {!self && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onSelect={() => setConfirm({ user: u, action: "delete" })}>
                              Delete account
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {editingRoles && <RolesDialog user={editingRoles} onClose={() => setEditingRoles(null)} />}
      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.action === "ban" ? `Suspend ${confirm.user.name}?` : `Delete ${confirm?.user.name}'s account?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.action === "ban"
                ? "They are signed out everywhere and can't sign in until reinstated."
                : "They can no longer sign in. Their test results stay. This can't be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction destructive onClick={() => confirm && act.mutate(confirm)}>
              {confirm?.action === "ban" ? "Suspend" : "Delete account"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function RoleChecklist({ roles, value, onChange, mine }: { roles: Role[]; value: string[]; onChange: (v: string[]) => void; mine: string[] }) {
  return (
    <div className="grid gap-3">
      {roles.map((r) => {
        const grantable = r.permissions.every((p) => mine.includes(p));
        return (
          <div key={r.id} className="flex items-start gap-3">
            <Checkbox
              id={`role-${r.id}`}
              className="mt-0.5"
              checked={value.includes(r.id)}
              disabled={!grantable}
              onCheckedChange={(c) => onChange(c === true ? [...value, r.id] : value.filter((x) => x !== r.id))}
              aria-describedby={`role-${r.id}-desc`}
            />
            <div className="grid gap-0.5">
              <label htmlFor={`role-${r.id}`} className="text-sm font-medium">
                {r.name}
              </label>
              <p id={`role-${r.id}-desc`} className="text-xs text-muted-foreground">
                {r.is_system ? "Every permission." : r.description || `${r.permissions.length} permission${r.permissions.length === 1 ? "" : "s"}`}
                {!grantable && " You can't grant this role: it has permissions you don't hold."}
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function RolesDialog({ user, onClose }: { user: User; onClose: () => void }) {
  const { me } = Route.useRouteContext();
  const roles = useQuery(rolesQuery);
  const [value, setValue] = useState(user.roles.map((r) => r.id));
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: () => unwrap(api.admin.users[":id"].roles.$put({ param: { id: user.id }, json: { role_ids: value } })),
    onSuccess: () => {
      toast(`Roles updated for ${user.name}`);
      void queryClient.invalidateQueries({ queryKey: ["users"] });
      void queryClient.invalidateQueries({ queryKey: ["roles"] });
      void queryClient.invalidateQueries({ queryKey: ["me"] });
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Roles for {user.name}</DialogTitle>
          <DialogDescription>They can do whatever any of their roles allows.</DialogDescription>
        </DialogHeader>
        {roles.isPending ? (
          <LoadingState rows={3} />
        ) : roles.isError ? (
          <ErrorState error={roles.error} onRetry={() => roles.refetch()} />
        ) : (
          <FieldSet legend="Roles">
            <RoleChecklist roles={roles.data.roles} value={value} onChange={setValue} mine={me.permissions} />
          </FieldSet>
        )}
        {save.isError && (
          <p role="alert" className="text-sm font-medium text-destructive">
            {errorMessage(save.error)}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !roles.isSuccess}>
            {save.isPending ? "Saving…" : "Save roles"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address")),
  name: z.string().trim().max(200),
  role_ids: z.array(z.string()).min(1, "Choose at least one role"),
  notify: z.boolean(),
});
type InviteValues = z.infer<typeof inviteSchema>;

function InviteStaffDialog({ onClose }: { onClose: () => void }) {
  const { me } = Route.useRouteContext();
  const roles = useQuery(rolesQuery);
  const queryClient = useQueryClient();
  const form = useForm<InviteValues>({ resolver: zodResolver(inviteSchema), defaultValues: { email: "", name: "", role_ids: [], notify: true } });
  const invite = useMutation({
    mutationFn: (v: InviteValues) => unwrap(api.admin.invitations.$post({ json: { ...v, kind: "staff" } })),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["invitations"] }),
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) form.setError("email", { message: e.message });
    },
  });
  const { errors } = form.formState;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite a staff member</DialogTitle>
          <DialogDescription>They choose a username and password from the link (or use single sign-on with this email).</DialogDescription>
        </DialogHeader>
        {invite.isSuccess ? (
          <div className="grid gap-4" role="status">
            <p className="text-sm">
              Invitation created for <span className="font-medium">{invite.data.invitation.email}</span>.
            </p>
            <CopyField label="Invitation link" value={invite.data.accept_url} hint={`Works once, until ${formatDate(invite.data.invitation.expires_at)}.`} />
            <MailStatus email={invite.data.email} to={invite.data.invitation.email} />
            <DialogFooter>
              <Button onClick={onClose}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form className="grid gap-4" noValidate onSubmit={form.handleSubmit((v) => invite.mutate(v))}>
            <Field label="Email" error={errors.email?.message}>
              <Input type="email" autoComplete="off" {...form.register("email")} />
            </Field>
            <Field label="Name" optional>
              <Input autoComplete="off" {...form.register("name")} />
            </Field>
            {roles.isPending ? (
              <LoadingState rows={2} />
            ) : roles.isError ? (
              <ErrorState error={roles.error} />
            ) : (
              <Controller
                control={form.control}
                name="role_ids"
                render={({ field }) => (
                  <FieldSet legend="Roles" error={errors.role_ids?.message}>
                    <RoleChecklist roles={roles.data.roles} value={field.value} onChange={field.onChange} mine={me.permissions} />
                  </FieldSet>
                )}
              />
            )}
            <Controller
              control={form.control}
              name="notify"
              render={({ field }) => (
                <Label className="font-normal">
                  <Switch checked={field.value} onCheckedChange={field.onChange} /> Email the invitation
                </Label>
              )}
            />
            {invite.isError && !(invite.error instanceof ApiError && invite.error.status === 409) && (
              <p role="alert" className="text-sm font-medium text-destructive">
                {errorMessage(invite.error)}
              </p>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={invite.isPending}>
                {invite.isPending ? "Inviting…" : "Create invitation"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function InvitationsTab() {
  const [state, setState] = useState<"pending" | "accepted" | "revoked" | "expired" | "all">("pending");
  const q = useQuery(invitationsQuery({ state }));
  const roles = useQuery(rolesQuery);
  const roleNames = new Map((roles.data?.roles ?? []).map((r) => [r.id, r.name]));
  const queryClient = useQueryClient();
  const [renewed, setRenewed] = useState<{ email: string; url: string; mail: { channel: string; sent: boolean } | null } | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => unwrap(api.admin.invitations[":id"].revoke.$post({ param: { id } })),
    onSuccess: () => {
      toast("Invitation withdrawn");
      void queryClient.invalidateQueries({ queryKey: ["invitations"] });
    },
    onError: (e) => toast(errorMessage(e)),
  });
  const renew = useMutation({
    mutationFn: (inv: AccountInvitation) => unwrap(api.admin.invitations[":id"].renew.$post({ param: { id: inv.id }, json: { notify: true } })),
    onSuccess: (r) => {
      setRenewed({ email: r.invitation.email, url: r.accept_url, mail: r.email });
      void queryClient.invalidateQueries({ queryKey: ["invitations"] });
    },
    onError: (e) => toast(errorMessage(e)),
  });
  return (
    <div className="grid gap-4">
      <div className="grid max-w-48 gap-1.5">
        <Label htmlFor="i-state">Show</Label>
        <NativeSelect id="i-state" value={state} onChange={(e) => setState(e.target.value as typeof state)}>
          <option value="pending">Pending</option>
          <option value="expired">Expired</option>
          <option value="accepted">Accepted</option>
          <option value="revoked">Withdrawn</option>
          <option value="all">All</option>
        </NativeSelect>
      </div>
      {q.isPending ? (
        <LoadingState label="Loading invitations" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.data.invitations.length === 0 ? (
        <EmptyState title={`No ${state === "all" ? "" : state} invitations`} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Invited</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead>Roles</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Expires</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {q.data.invitations.map((inv) => (
              <TableRow key={inv.id}>
                <TableCell>
                  <span className="font-medium">{inv.name || inv.email}</span>
                  {inv.name && <span className="block text-xs text-muted-foreground">{inv.email}</span>}
                </TableCell>
                <TableCell>{inv.kind === "staff" ? "Staff" : "Test taker"}</TableCell>
                <TableCell className="text-sm">{inv.role_ids.map((r) => roleNames.get(r) ?? r).join(", ") || "–"}</TableCell>
                <TableCell>
                  <StatusBadge status={inv.state} label={inv.state === "revoked" ? "Withdrawn" : undefined} />
                </TableCell>
                <TableCell className="text-muted-foreground">{formatDate(inv.expires_at)}</TableCell>
                <TableCell className="text-right">
                  {(inv.state === "pending" || inv.state === "expired") && (
                    <span className="flex justify-end gap-1">
                      <Button variant="ghost" size="sm" onClick={() => renew.mutate(inv)} disabled={renew.isPending}>
                        New link
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => revoke.mutate(inv.id)} disabled={revoke.isPending}>
                        Withdraw
                      </Button>
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Dialog open={!!renewed} onOpenChange={(o) => !o && setRenewed(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New invitation link</DialogTitle>
            <DialogDescription>The previous link no longer works.</DialogDescription>
          </DialogHeader>
          {renewed && (
            <>
              <CopyField label="Invitation link" value={renewed.url} />
              <MailStatus email={renewed.mail} to={renewed.email} />
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
