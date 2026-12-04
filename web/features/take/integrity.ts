import { useEffect } from "react";

type EventType = "blur" | "focus" | "paste" | "copy" | "visibility_hidden" | "fullscreen_exit";

/**
 * Integrity signals (tab switches, pastes, copies), batched to the server every few seconds while a
 * question is open. They are context for reviewers and never change the score.
 */
export function useIntegritySignals(token: string, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const pending: { type: EventType; detail: string }[] = [];
    const note = (type: EventType, detail = "") => pending.length < 200 && pending.push({ type, detail });
    const flush = (keepalive = false) => {
      if (!pending.length) return;
      const events = pending.splice(0, 50);
      void fetch(`/api/session/${encodeURIComponent(token)}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ events }),
        keepalive,
      }).catch(() => {});
    };
    const onBlur = () => note("blur");
    const onVisibility = () => {
      if (document.hidden) {
        note("visibility_hidden");
        flush(true);
      }
    };
    const onPaste = (e: ClipboardEvent) => note("paste", `${(e.clipboardData?.getData("text") ?? "").length} chars`);
    const onCopy = () => note("copy");
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("paste", onPaste);
    document.addEventListener("copy", onCopy);
    const timer = setInterval(() => flush(), 5000);
    return () => {
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("copy", onCopy);
      clearInterval(timer);
      flush(true);
    };
  }, [token, active]);
}
