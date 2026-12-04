import { act, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProctoringIndicator } from "./indicator";
import { FLUSH_INTERVAL_MS, HEARTBEAT_MS, IDLE_TIMEOUT_MS, type ProctorEvent } from "./signals";
import { type ProctoringOptions, type ProctoringTransport, useProctoring } from "./use-proctoring";

function fakeTransport() {
  const sent: ProctorEvent[] = [];
  const leases: string[] = [];
  const t: ProctoringTransport = {
    events: vi.fn(async (_token, body) => {
      sent.push(...body.events);
      return true;
    }),
    lease: vi.fn(async (_token, id) => void leases.push(id)),
    snapshot: vi.fn(async () => {}),
  };
  return { t, sent, leases };
}

const TOKEN = "tok_0123456789abcdefghijkl";

function setVisibility(state: "hidden" | "visible") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("useProctoring", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    sessionStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    setVisibility("visible");
  });

  const run = (o: Partial<ProctoringOptions> & { transport: ProctoringTransport }) =>
    renderHook((p: ProctoringOptions) => useProctoring(p), { initialProps: { token: TOKEN, level: "browser", active: true, itemId: "it_1", ...o } });

  it("does nothing when proctoring is off", async () => {
    const { t } = fakeTransport();
    run({ transport: t, level: "off" });
    fireEvent.paste(document);
    await act(async () => void vi.advanceTimersByTime(FLUSH_INTERVAL_MS * 2));
    expect(t.events).not.toHaveBeenCalled();
    expect(t.lease).not.toHaveBeenCalled();
  });

  it("records debounced signals and sends them in batches with the item", async () => {
    const { t, sent } = fakeTransport();
    run({ transport: t });
    setVisibility("hidden");
    await act(async () => void vi.advanceTimersByTime(3_000));
    setVisibility("visible");
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    document.dispatchEvent(paste);
    fireEvent.copy(document);
    fireEvent.contextMenu(document);
    await act(async () => void vi.advanceTimersByTime(FLUSH_INTERVAL_MS));
    expect(sent.map((e) => e.type)).toEqual(["tab_hidden", "paste", "copy", "context_menu"]);
    expect(sent[0]).toMatchObject({ duration_ms: 3_000, item_id: "it_1" });
    // Never blocks the clipboard or the context menu.
    expect(paste.defaultPrevented).toBe(false);
  });

  it("sends a heartbeat lease, keeping the same lease id across a reload", async () => {
    const { t, leases } = fakeTransport();
    const first = run({ transport: t });
    await act(async () => void vi.advanceTimersByTime(HEARTBEAT_MS));
    first.unmount();
    run({ transport: t });
    expect(leases.length).toBeGreaterThanOrEqual(3);
    expect(new Set(leases).size).toBe(1);
  });

  it("flushes with keepalive when the page is hidden or the test ends", async () => {
    const { t } = fakeTransport();
    const h = run({ transport: t });
    fireEvent.copy(document);
    setVisibility("hidden");
    await act(async () => {});
    expect(t.events).toHaveBeenLastCalledWith(TOKEN, expect.objectContaining({ events: [expect.objectContaining({ type: "copy" })] }), true);
    setVisibility("visible");
    fireEvent.cut(document);
    h.unmount();
    await act(async () => {});
    expect(t.events).toHaveBeenLastCalledWith(TOKEN, expect.objectContaining({ events: [expect.objectContaining({ type: "cut" })] }), true);
  });

  it("keeps events when the network fails and sends them later", async () => {
    const { t, sent } = fakeTransport();
    let fail = true;
    t.events = vi.fn(async (_token, body) => {
      if (fail) return false;
      sent.push(...body.events);
      return true;
    });
    run({ transport: t });
    fireEvent.copy(document);
    await act(async () => void vi.advanceTimersByTime(FLUSH_INTERVAL_MS));
    expect(sent).toEqual([]);
    fail = false;
    await act(async () => void vi.advanceTimersByTime(FLUSH_INTERVAL_MS));
    expect(sent.map((e) => e.type)).toEqual(["copy"]);
  });

  it("logs idle time only after activity returns", async () => {
    const { t, sent } = fakeTransport();
    run({ transport: t });
    await act(async () => void vi.advanceTimersByTime(IDLE_TIMEOUT_MS + 30_000));
    expect(sent.some((e) => e.type === "idle")).toBe(false);
    // Activity returns (the idle timer's throttle may swallow the first event).
    fireEvent.mouseMove(document);
    await act(async () => void vi.advanceTimersByTime(500));
    fireEvent.mouseMove(document);
    await act(async () => void vi.advanceTimersByTime(FLUSH_INTERVAL_MS));
    const idle = sent.find((e) => e.type === "idle");
    expect(idle?.duration_ms).toBeGreaterThanOrEqual(IDLE_TIMEOUT_MS);
  });

  it("notes a second tab of the same test once", async () => {
    if (typeof BroadcastChannel === "undefined") return;
    vi.useRealTimers();
    const a = fakeTransport();
    const b = fakeTransport();
    const first = run({ transport: a.t });
    const second = run({ transport: b.t });
    await new Promise((r) => setTimeout(r, 50));
    first.unmount();
    second.unmount();
    await new Promise((r) => setTimeout(r, 10));
    expect(a.sent.filter((e) => e.type === "second_tab")).toHaveLength(1);
  });

  it("records leaving full screen and announces how to return, politely", async () => {
    const { t, sent } = fakeTransport();
    const h = run({ transport: t });
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: null });
    document.dispatchEvent(new Event("fullscreenchange"));
    await act(async () => void vi.advanceTimersByTime(FLUSH_INTERVAL_MS));
    expect(sent.map((e) => e.type)).toEqual(["fullscreen_exit"]);
    expect(h.result.current.announcement).toMatch(/Full screen is off/);
  });
});

describe("ProctoringIndicator", () => {
  const base = {
    enabled: true,
    fullscreen: { supported: true, active: false, request: vi.fn(), exit: vi.fn() },
    camera: { on: false, available: false, withdrawn: false, turnOff: vi.fn(), turnOn: vi.fn() },
    faceChecks: "off" as const,
    announcement: "",
  };

  it("shows a quiet 'proctoring on' note and a full screen button that only acts on a click", () => {
    const view = render(<ProctoringIndicator level="browser" p={base} />);
    expect(view.getByText("Proctoring on")).toBeTruthy();
    expect(base.fullscreen.request).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("button", { name: /full screen/i }));
    expect(base.fullscreen.request).toHaveBeenCalledTimes(1);
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.getByRole("status").getAttribute("aria-live")).toBe("polite");
  });

  it("shows 'camera on' with an easy way to turn the camera off", () => {
    const p = { ...base, camera: { ...base.camera, on: true, available: true } };
    const view = render(<ProctoringIndicator level="camera" p={p} />);
    expect(view.getByText("Camera on")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: /turn off camera/i }));
    expect(p.camera.turnOff).toHaveBeenCalled();
  });

  it("keeps the same buttons mounted when they are used, so keyboard focus stays on them", () => {
    const on = { ...base, camera: { ...base.camera, on: true, available: true } };
    const view = render(<ProctoringIndicator level="camera" p={on} />);
    const cam = view.getByRole("button", { name: /turn off camera/i });
    const fs = view.getByRole("button", { name: /full screen/i });
    cam.focus();
    view.rerender(<ProctoringIndicator level="camera" p={{ ...on, camera: { ...on.camera, on: false, withdrawn: true } }} />);
    expect(view.getByRole("button", { name: /turn on camera/i })).toBe(cam);
    expect(document.activeElement).toBe(cam);
    view.rerender(<ProctoringIndicator level="camera" p={{ ...on, camera: { ...on.camera, on: false, withdrawn: false } }} />);
    expect(view.getByRole("button", { name: /turn off camera/i })).toBe(cam);
    fs.focus();
    view.rerender(<ProctoringIndicator level="camera" p={{ ...on, fullscreen: { ...on.fullscreen, active: true } }} />);
    expect(document.activeElement).toBe(fs);
    expect(fs.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(fs);
    expect(on.fullscreen.exit).toHaveBeenCalled();
  });

  it("renders nothing when proctoring is off", () => {
    const view = render(<ProctoringIndicator level="off" p={{ ...base, enabled: false }} />);
    expect(view.container.textContent).toBe("");
  });
});
