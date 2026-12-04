import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DraftsPanel } from "./drafts-panel";

const draft = (id: string, prompt: string, extra: Record<string, unknown> = {}) => ({
  id, topic_id: "t1", subtopic_id: null, status: "draft", source: "ai", times_used: 0, created_at: "", updated_at: "",
  type: "mcq_single", prompt, difficulty: 3, focus: "knowledge", options: ["A", "B", "C"], correct: 0, explanation: "",
  build_id: "b1", scope_check: "pending", blind_solve: "pass", est_difficulty: 3, flags: [], rest_until: null, retired_reason: null,
  reviewed_by: null, reviewed_at: null, difficulty_version: 1, note: null, ...extra,
});

function mockApi() {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, body });
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.includes("/api/admin/bank/drafts")) {
      return json({ questions: [draft("q1", "First draft question?"), draft("q2", "Second draft question?", { flags: ["level_mismatch"], est_difficulty: 5 })] });
    }
    if (url.includes("/api/admin/bank/builds")) return json({ builds: [] });
    if (url.includes("/api/admin/topics")) return json({ topics: [{ id: "t1", name: "React", description: "", parent_id: null, created_at: "", question_count: 2, subtopics: [] }] });
    if (url.includes("/api/admin/bank/questions/bulk")) return json({ changed: (body as { ids: string[] }).ids.length, ids: (body as { ids: string[] }).ids });
    return json({});
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

function renderPanel(canReview: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DraftsPanel filters={{ build_id: "b1" }} onFilters={() => {}} canReview={canReview} />
    </QueryClientProvider>,
  );
}

describe("DraftsPanel", () => {
  it("shows signals and approves the selected drafts", async () => {
    const calls = mockApi();
    renderPanel(true);
    expect(await screen.findByText("First draft question?")).toBeTruthy();
    expect(screen.getByText("Checks passed")).toBeTruthy();
    expect(screen.getByText("Level may be off", { selector: "span" })).toBeTruthy();
    expect(screen.getByText("suggested 5")).toBeTruthy();

    const user = userEvent.setup();
    const approve = screen.getByRole("button", { name: "Approve" });
    expect((approve as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: "Select: Second draft question?" }));
    expect(screen.getByText("1 selected")).toBeTruthy();
    await user.click(approve);
    await waitFor(() => expect(calls.some((c) => c.url.includes("/questions/bulk"))).toBe(true));
    expect(calls.find((c) => c.url.includes("/questions/bulk"))!.body).toEqual({ ids: ["q2"], action: "approve" });
  });

  it("hides approve and reject without the review permission", async () => {
    mockApi();
    renderPanel(false);
    await screen.findByText("First draft question?");
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    expect(screen.getByRole("button", { name: "Accept suggested level" })).toBeTruthy();
  });
});
