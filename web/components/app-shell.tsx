import { Link } from "@tanstack/react-router";
import { BookOpen, Bot, ClipboardList, FolderTree, KeyRound, Layers, LayoutDashboard, Menu, UserRound, Users, UsersRound } from "lucide-react";
import { useState } from "react";
import type * as React from "react";
import { Brand } from "@/components/brand";
import { UserMenu } from "@/components/user-menu";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { can } from "@/lib/permissions";
import type { Me, Permission } from "@/lib/queries";

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  anyOf: Permission[];
  exact?: boolean;
}

/** Staff navigation. Items show only when the user holds one of their permissions. */
export const NAV: NavItem[] = [
  { to: "/admin", label: "Dashboard", icon: LayoutDashboard, anyOf: ["dashboard.view"], exact: true },
  { to: "/admin/tests", label: "Tests", icon: ClipboardList, anyOf: ["tests.manage", "tests.publish", "invitations.manage", "sessions.view", "dashboard.view"] },
  { to: "/admin/questions", label: "Question bank", icon: BookOpen, anyOf: ["questions.manage"] },
  { to: "/admin/bank", label: "Bank builds", icon: Layers, anyOf: ["questions.manage", "questions.review"] },
  { to: "/admin/topics", label: "Topics", icon: FolderTree, anyOf: ["topics.manage", "questions.manage", "tests.manage"] },
  { to: "/admin/people", label: "Test takers", icon: UserRound, anyOf: ["invitations.manage", "sessions.view"] },
  { to: "/admin/groups", label: "Cohorts and teams", icon: UsersRound, anyOf: ["cohorts.manage"] },
  { to: "/admin/agents", label: "Assistants", icon: Bot, anyOf: ["agents.use"] },
  { to: "/admin/users", label: "Users", icon: Users, anyOf: ["users.manage"] },
  { to: "/admin/roles", label: "Roles", icon: KeyRound, anyOf: ["roles.manage"] },
];

export const visibleNav = (me: Me) => NAV.filter((n) => can(me, ...n.anyOf));

function NavLinks({ me, onNavigate }: { me: Me; onNavigate?: () => void }) {
  return (
    <ul className="grid gap-0.5">
      {visibleNav(me).map((n) => (
        <li key={n.to}>
          <Link
            to={n.to}
            activeOptions={{ exact: !!n.exact }}
            onClick={onNavigate}
            className="group flex min-h-9 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-medium aria-[current=page]:text-sidebar-foreground"
          >
            <n.icon className="size-4 group-aria-[current=page]:text-turmeric" aria-hidden />
            {n.label}
            <span aria-hidden className="ml-auto size-1.5 rounded-full bg-turmeric opacity-0 group-aria-[current=page]:opacity-100" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The staff console layout: sidebar on laptops, a menu dialog on small screens. */
export function AppShell({ me, children }: { me: Me; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-h-dvh">
      <aside className="chrome sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-6 border-r border-sidebar-border bg-sidebar px-3 py-5 md:flex">
        <Brand to="/admin" className="px-2.5" />
        <nav aria-label="Console">
          <NavLinks me={me} />
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b bg-background px-4 sm:px-6">
          <Button variant="ghost" size="icon" className="md:hidden" onClick={() => setOpen(true)} aria-label="Open navigation">
            <Menu aria-hidden />
          </Button>
          <Brand to="/admin" className="md:hidden" />
          <div className="ml-auto">
            <UserMenu me={me} />
          </div>
        </header>
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 outline-none sm:px-6 lg:py-8">
          {children}
        </main>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="chrome top-0 left-0 h-dvh max-h-dvh w-72 max-w-[85vw] translate-x-0 translate-y-0 rounded-none border-r p-4">
          <DialogTitle className="sr-only">Navigation</DialogTitle>
          <DialogDescription className="sr-only">Console sections</DialogDescription>
          <Brand to="/admin" className="px-2.5" />
          <nav aria-label="Console">
            <NavLinks me={me} onNavigate={() => setOpen(false)} />
          </nav>
        </DialogContent>
      </Dialog>
    </div>
  );
}
