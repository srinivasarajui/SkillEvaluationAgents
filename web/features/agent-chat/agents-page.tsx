import { Component, type ReactNode, Suspense } from "react";
import { PageHeader, usePageTitle } from "@/components/page";
import { EmptyState, LoadingState, NoAccess } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { can } from "@/lib/permissions";
import type { Me } from "@/lib/queries";
import { ChatPanel } from "./chat-panel";
import { isStaffMode, MODE_INFO, type StaffMode } from "./chat-model";

const MODES: { id: StaffMode; permission: "tests.manage" | "questions.manage" }[] = [
  { id: "test_builder", permission: "tests.manage" },
  { id: "question_author", permission: "questions.manage" },
];

/** Which mode to open: the one asked for if allowed, else the first allowed one. */
export function pickMode(me: Pick<Me, "permissions">, wanted?: string): StaffMode | null {
  const allowed = MODES.filter((m) => can(me, m.permission)).map((m) => m.id);
  if (isStaffMode(wanted) && allowed.includes(wanted)) return wanted;
  return allowed[0] ?? null;
}

/** Staff assistants: the Test Builder and the Question Author. They only create drafts. */
export function AgentsPage({ me, mode, onModeChange }: { me: Me; mode?: StaffMode; onModeChange: (m: StaffMode) => void }) {
  usePageTitle("Assistants");
  if (!can(me, "agents.use")) return <NoAccess what="the assistants" />;
  const active = pickMode(me, mode);
  const header = (
    <PageHeader title="Assistants" description="Chat with the Test Builder or the Question Author. They only create drafts; you review and publish." />
  );
  if (!active) {
    return (
      <>
        {header}
        <EmptyState title="No assistant is available to you yet">
          The Test Builder needs the “Manage tests” permission, and the Question Author needs “Manage the question bank”. Ask an administrator if
          you need either.
        </EmptyState>
      </>
    );
  }
  return (
    <>
      {header}
      <Tabs value={active} onValueChange={(v) => isStaffMode(v) && onModeChange(v)}>
        <TabsList aria-label="Assistant">
          {MODES.map((m) => (
            <TabsTrigger key={m.id} value={m.id} disabled={!can(me, m.permission)} title={can(me, m.permission) ? undefined : `Needs “${MODE_INFO[m.id].permissionLabel}”`}>
              {MODE_INFO[m.id].label}
            </TabsTrigger>
          ))}
        </TabsList>
        {MODES.map((m) => (
          <TabsContent key={m.id} value={m.id}>
            {m.id === active && (
              <ChatBoundary key={m.id}>
                <Suspense fallback={<LoadingState label="Loading the conversation" rows={3} />}>
                  <ChatPanel mode={m.id} />
                </Suspense>
              </ChatBoundary>
            )}
          </TabsContent>
        ))}
      </Tabs>
    </>
  );
}

/** Keeps a connection or rendering failure inside the chat area. */
class ChatBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <EmptyState
        title="The assistant is not available right now"
        action={
          <Button variant="outline" onClick={() => this.setState({ failed: false })}>
            Try again
          </Button>
        }
      >
        You can still do everything from the console.
      </EmptyState>
    );
  }
}
