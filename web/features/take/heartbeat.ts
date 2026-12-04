import { useEffect } from "react";

/** How often the open page says "still here" while the person is using it. */
export const HEARTBEAT_MS = 30_000;
/** Input older than this no longer counts as being here (matches the server's 2-minute rule). */
export const IDLE_AFTER_MS = 2 * 60_000;

/**
 * Whether to send a heartbeat now: the page is visible and the person did something (typed, clicked,
 * scrolled, moved the pointer) recently. A closed or idle page sends nothing, so when time runs out the
 * server can tell walking away from working to the last second.
 */
export function shouldBeat(now: number, lastInput: number, visible: boolean): boolean {
  return visible && now - lastInput < IDLE_AFTER_MS;
}

const INPUT_EVENTS = ["keydown", "pointerdown", "pointermove", "wheel", "scroll", "touchstart", "input"] as const;

/** A light heartbeat from the take page while a question is open. Failures are ignored. */
export function useHeartbeat(token: string, active: boolean) {
  useEffect(() => {
    if (!active) return;
    let lastInput = Date.now();
    const onInput = () => {
      lastInput = Date.now();
    };
    for (const e of INPUT_EVENTS) window.addEventListener(e, onInput, { passive: true, capture: true });
    const beat = () => {
      if (!shouldBeat(Date.now(), lastInput, document.visibilityState === "visible")) return;
      void fetch(`/api/session/${encodeURIComponent(token)}/heartbeat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => {});
    };
    const timer = setInterval(beat, HEARTBEAT_MS);
    return () => {
      clearInterval(timer);
      for (const e of INPUT_EVENTS) window.removeEventListener(e, onInput, { capture: true });
    };
  }, [token, active]);
}
