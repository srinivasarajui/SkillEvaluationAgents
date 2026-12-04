import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const chat = {
  messages: [] as unknown[],
  status: "ready",
  error: undefined as Error | undefined,
  sendMessage: vi.fn(),
  addToolApprovalResponse: vi.fn(),
  clearHistory: vi.fn(),
};
vi.mock("agents/react", () => ({ useAgent: vi.fn(() => ({})) }));
vi.mock("@cloudflare/ai-chat/react", () => ({ useAgentChat: vi.fn(() => chat) }));

const { ChatPanel } = await import("./chat-panel");
const { ChatMarkdown } = await import("./chat-markdown");
const { AgentsPage, pickMode } = await import("./agents-page");

/** Renders inside a router (links) and a query client (build progress). */
async function renderWithRouter(ui: ReactNode) {
  const rootRoute = createRootRoute({ component: () => <>{ui}</> });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ["/"] }) });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
}

const me = (permissions: string[]) => ({ permissions }) as never;

beforeEach(() => {
  chat.messages = [];
  chat.status = "ready";
  chat.error = undefined;
  vi.clearAllMocks();
});

describe("ChatPanel", () => {
  it("offers example openers and sends the typed message", async () => {
    await renderWithRouter(<ChatPanel mode="test_builder" />);
    await userEvent.click(await screen.findByRole("button", { name: "I need a hiring test for frontend developers" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Message to the Test Builder"));
    expect(chat.sendMessage).toHaveBeenCalledWith({ role: "user", parts: [{ type: "text", text: "I need a hiring test for frontend developers" }] });
    await userEvent.type(screen.getByLabelText("Message to the Test Builder"), "Hello{Enter}");
    expect(chat.sendMessage).toHaveBeenLastCalledWith({ role: "user", parts: [{ type: "text", text: "Hello" }] });
  });

  it("Start over clears the conversation and keeps focus in the chat (on the composer)", async () => {
    chat.messages = [{ id: "u1", role: "user", parts: [{ type: "text", text: "Hi" }] }];
    await renderWithRouter(<ChatPanel mode="test_builder" />);
    await userEvent.click(await screen.findByRole("button", { name: /Start over/ }));
    expect(chat.clearHistory).toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText("Message to the Test Builder"));
  });

  it("shows an approval card; Approve and Change answer it, and the composer waits meanwhile", async () => {
    chat.messages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "Hi" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "text", text: "**Frontend screen** (hiring)\n\n- duration: 30 minutes" },
          {
            type: "tool-create_draft_test",
            toolCallId: "c1",
            state: "approval-requested",
            input: { title: "Frontend screen", purpose: "hiring", topics: [{ name: "React", subtopics: [] }] },
            approval: { id: "ap1" },
          },
        ],
      },
    ];
    await renderWithRouter(<ChatPanel mode="test_builder" />);
    const card = await screen.findByRole("region", { name: "Create this draft test?" });
    expect(within(card).getByText("Title: Frontend screen")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Send/ })).toHaveProperty("disabled", true);
    expect(screen.getByText("Waiting for you to approve or change the step above.")).toBeTruthy();
    await userEvent.click(within(card).getByRole("button", { name: "Approve" }));
    expect(chat.addToolApprovalResponse).toHaveBeenCalledWith({ id: "ap1", approved: true });
    expect(document.activeElement).toBe(screen.getByLabelText("Message to the Test Builder"));
    await userEvent.click(within(card).getByRole("button", { name: "Change" }));
    expect(chat.addToolApprovalResponse).toHaveBeenLastCalledWith({ id: "ap1", approved: false });
    expect(document.activeElement).toBe(screen.getByLabelText("Message to the Test Builder"));
  });

  it("links to the created draft test", async () => {
    chat.messages = [
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "tool-create_draft_test", toolCallId: "c1", state: "output-available", input: { title: "T" }, output: { ok: true, test_id: "ts_9" } }],
      },
    ];
    await renderWithRouter(<ChatPanel mode="test_builder" />);
    expect((await screen.findByRole("link", { name: "Open the draft test" })).getAttribute("href")).toBe("/admin/tests/ts_9");
  });
});

describe("ChatMarkdown", () => {
  it("renders bold, lists, tables and internal links only", async () => {
    await renderWithRouter(
      <ChatMarkdown text={"**Plan**\n\n| Sub-topic | Questions |\n| --- | --- |\n| Hooks | 4 |\n\n- one\n- two\n\nSee [the test](/admin/tests/t1) or [bad](javascript:alert(1))."} />,
    );
    expect((await screen.findByText("Plan")).tagName).toBe("STRONG");
    expect(screen.getByRole("columnheader", { name: "Sub-topic" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "4" })).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "the test" }).getAttribute("href")).toBe("/admin/tests/t1");
    expect(screen.queryByRole("link", { name: "bad" })).toBeNull();
  });
});

describe("AgentsPage", () => {
  it("picks an allowed mode", () => {
    expect(pickMode(me(["agents.use", "tests.manage"]), "question_author")).toBe("test_builder");
    expect(pickMode(me(["agents.use", "tests.manage", "questions.manage"]), "question_author")).toBe("question_author");
    expect(pickMode(me(["agents.use"]))).toBeNull();
  });

  it("needs agents.use", async () => {
    await renderWithRouter(<AgentsPage me={me(["tests.manage"])} onModeChange={() => {}} />);
    expect(await screen.findByText("You don't have access to the assistants")).toBeTruthy();
  });

  it("shows the mode switcher with modes the person cannot use disabled", async () => {
    await renderWithRouter(<AgentsPage me={me(["agents.use", "tests.manage"])} onModeChange={() => {}} />);
    expect((await screen.findByRole("tab", { name: "Test Builder" })).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Question Author" })).toHaveProperty("disabled", true);
  });
});
