import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stopCamera } from "./camera";
import { ProctoringGate, proctoringInfoQuery } from "./intro";

const TOKEN = "tok_0123456789abcdefghijkl";

function mockApi(level: "off" | "browser" | "camera") {
  const calls: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = init?.body ? JSON.parse(String(init.body)) : (input instanceof Request ? await input.clone().text().then((t) => (t ? JSON.parse(t) : null)) : null);
      calls.push({ url, body });
      if (url.endsWith("/consent")) return Response.json({ level, consent: { ...body, level } });
      return Response.json({ level, consent: null, retention_days: 90, status: "invited" });
    }),
  );
  return calls;
}

function renderGate(onStart = vi.fn(), client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={client}>
      <ProctoringGate token={TOKEN} starting={false} onStart={onStart} />
    </QueryClientProvider>,
  );
  return onStart;
}

const startButton = () => screen.getByRole("button", { name: "Start the assessment" }) as HTMLButtonElement;

describe("ProctoringGate", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("Off: says nothing is recorded and starts without consent", async () => {
    const calls = mockApi("off");
    const onStart = renderGate();
    await screen.findByText(/No proctoring runs during this test/);
    expect(startButton().disabled).toBe(false);
    fireEvent.click(startButton());
    await waitFor(() => expect(onStart).toHaveBeenCalled());
    expect(calls.some((c) => c.url.endsWith("/consent"))).toBe(false);
  });

  it("Browser: explains what, why, who and how long, and needs the box ticked", async () => {
    const calls = mockApi("browser");
    const onStart = renderGate();
    await screen.findByText("What is recorded");
    for (const t of ["Why", "Who sees it", "How long it is kept"]) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.getByText(/never ends your test or changes your score/)).toBeTruthy();
    expect(startButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /I agree/ }));
    expect(startButton().disabled).toBe(false);
    fireEvent.click(startButton());
    await waitFor(() => expect(onStart).toHaveBeenCalled());
    expect(calls.find((c) => c.url.endsWith("/consent"))?.body).toEqual({ agreed: true, camera: "not_needed", face_checks_off: false });
  });

  it("Camera: explains a denied camera and offers a no-camera route that is recorded neutrally", async () => {
    const calls = mockApi("camera");
    vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia: vi.fn(async () => Promise.reject(Object.assign(new Error("no"), { name: "NotAllowedError" }))) } });
    const onStart = renderGate();
    fireEvent.click(await screen.findByRole("button", { name: /Check my camera/ }));
    await screen.findByText("The browser blocked the camera");
    expect(screen.getByText(/allow the camera for this site/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /I agree/ }));
    expect(startButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Continue without the camera/ }));
    expect(startButton().disabled).toBe(false);
    fireEvent.click(startButton());
    await waitFor(() => expect(onStart).toHaveBeenCalled());
    expect(calls.find((c) => c.url.endsWith("/consent"))?.body).toEqual({ agreed: true, camera: "refused", camera_error: "denied", face_checks_off: false });
  });

  it("Camera: a failed check is announced in the live region and focus moves to Try again", async () => {
    mockApi("camera");
    vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia: vi.fn(async () => Promise.reject(Object.assign(new Error("no"), { name: "NotFoundError" }))) } });
    renderGate();
    const check = await screen.findByRole("button", { name: /Check my camera/ });
    check.focus();
    fireEvent.click(check);
    const retry = await screen.findByRole("button", { name: /Try again/ });
    await waitFor(() => expect(document.activeElement).toBe(retry));
    const live = document.querySelector("[aria-live=polite]")!;
    expect(live.textContent).toMatch(/camera/i);
    expect(live.querySelector("[data-slot=alert]")).not.toBeNull();
  });

  it("Camera: a working check moves focus to the result, and Start puts the saved consent in the test page's cache", async () => {
    mockApi("camera");
    const track = { readyState: "live", stop: vi.fn() };
    const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
    vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia: vi.fn(async () => stream) } });
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onStart = renderGate(vi.fn(), client);
    fireEvent.click(await screen.findByRole("button", { name: /Check my camera/ }));
    const ok = await screen.findByText("Your camera is working.");
    await waitFor(() => expect(document.activeElement).toBe(ok.closest("[aria-live=polite]")));
    fireEvent.click(screen.getByRole("checkbox", { name: /I agree/ }));
    fireEvent.click(startButton());
    await waitFor(() => expect(onStart).toHaveBeenCalled());
    const cached = client.getQueryData(proctoringInfoQuery(TOKEN).queryKey) as { consent: { camera: string } | null };
    expect(cached.consent?.camera).toBe("granted");
    expect(track.stop).not.toHaveBeenCalled(); // the test page takes over the same stream
    play.mockRestore();
    stopCamera();
  });
});
