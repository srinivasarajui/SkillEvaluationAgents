import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronDown, LayoutDashboard, ListChecks, LogOut } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { errorMessage } from "@/lib/api";
import { signOut } from "@/lib/auth";
import type { Me } from "@/lib/queries";

export function UserMenu({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const out = useMutation({
    mutationFn: signOut,
    onSuccess: async () => {
      queryClient.clear();
      await navigate({ to: "/login" });
    },
    onError: (e) => toast(errorMessage(e)),
  });
  const name = me.user?.name ?? "Admin API key";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="max-w-56 gap-1.5">
          <span className="truncate">{name}</span>
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="grid gap-0.5">
          <span className="truncate">{name}</span>
          <span className="truncate text-xs font-normal text-muted-foreground">
            {me.user?.username ? `@${me.user.username}` : me.user?.email}
            {me.roles.length > 0 && ` · ${me.roles.map((r) => r.name).join(", ")}`}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {me.kind === "staff" ? (
          <DropdownMenuItem asChild>
            <Link to="/admin">
              <LayoutDashboard aria-hidden /> Console
            </Link>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem asChild>
          <Link to="/me">
            <ListChecks aria-hidden /> My tests
          </Link>
        </DropdownMenuItem>
        {me.via === "session" && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => out.mutate()} disabled={out.isPending}>
              <LogOut aria-hidden /> Sign out
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
