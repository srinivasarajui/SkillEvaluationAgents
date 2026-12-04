import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrityPanel, timeline } from "./integrity-panel";

const DATA = {
  session_id: "ss_1",
  level: "camera",
  test_level: "camera",
  override_reason: null,
  consent: { camera: "granted", face_checks_off: false },
  concern: "medium",
  summary: { concern: "medium", points: 2, level: "camera", lines: [{ key: "away", text: "Left the test tab or window 8 times, 24 s in total.", count: 8, weighs: true }], counts: {}, away_ms: 24_000, snapshots: 1 },
  review: { status: "open", note: "", reviewed_by: null, reviewed_at: null, computed_at: "2026-12-04T10:00:00.000Z" },
  events: [
    { id: 2, type: "window_blur", severity: "low", duration_ms: 3_000, item_id: null, client_at: null, occurred_at: "2026-12-04T10:02:00.000Z", detail: {} },
    { id: 1, type: "consent", severity: "info", duration_ms: null, item_id: null, client_at: null, occurred_at: "2026-12-04T10:00:00.000Z", detail: { camera: "granted" } },
  ],
  snapshots: [
    { id: "sn_1", reason: "random", face_count: 1, width: 320, height: 240, taken_at: "2026-12-04T10:01:00.000Z", deleted_at: null, url: "/api/proctoring/snapshots/sn_1?exp=1&sig=x" },
  ],
  retention_days: 90,
};

describe("IntegrityPanel", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("orders events and snapshots by time", () => {
    const rows = timeline(DATA.events as never, DATA.snapshots as never);
    expect(rows.map((r) => r.kind)).toEqual(["event", "snapshot", "event"]);
  });

  it("shows the concern, neutral summary lines, snapshots, and marks the session reviewed with a note", async () => {
    const posts: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith("/review")) {
          const body = init?.body ? JSON.parse(String(init.body)) : JSON.parse(await (input as Request).clone().text());
          posts.push(body);
          return Response.json({ review: { ...DATA.review, ...body, reviewed_at: "2026-12-04T11:00:00.000Z" } });
        }
        return Response.json(DATA);
      }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <IntegrityPanel sessionId="ss_1" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Medium concern")).toBeTruthy();
    expect(screen.getByText("Left the test tab or window 8 times, 24 s in total.")).toBeTruthy();
    expect(screen.getByRole("img", { name: /Camera snapshot at .*1 face detected/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Reviewer note"), { target: { value: "Spoke to them; fine." } });
    fireEvent.click(screen.getByRole("button", { name: "Mark as reviewed" }));
    await waitFor(() => expect(posts).toEqual([{ status: "reviewed", note: "Spoke to them; fine." }]));
  });
});
