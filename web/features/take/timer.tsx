import { Clock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatClock, spokenDuration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { announcementFor, isNearEnd } from "./types";

/** While the clock shows 0:00, ask the server this often until it reports the test has ended. */
export const TIME_UP_RETRY_MS = 10_000;

/**
 * Time left, counted down locally from the server's remaining_seconds (the server enforces the deadline).
 * Quiet text, never alarming: no red, no flashing. Near the end it turns turmeric with a calm "nearly done", and
 * thresholds (10, 5 and 1 minutes left) are announced politely to screen readers, once each.
 * At zero it calls onTimeUp at once and then every TIME_UP_RETRY_MS: the server ends the session only
 * after a short grace period, so the first check usually still sees the test in progress.
 */
export function Timer({ remainingSeconds, syncedAt, totalSeconds, onTimeUp }: { remainingSeconds: number; syncedAt: number; totalSeconds: number; onTimeUp: () => void }) {
  const deadline = syncedAt + remainingSeconds * 1000;
  const [now, setNow] = useState(() => Date.now());
  const [announcement, setAnnouncement] = useState("");
  const previous = useRef(remainingSeconds);
  const onTimeUpRef = useRef(onTimeUp);
  const left = Math.max(0, Math.round((deadline - now) / 1000));
  const timeUp = left === 0;

  useEffect(() => {
    onTimeUpRef.current = onTimeUp;
  }, [onTimeUp]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const msg = announcementFor(previous.current, left, totalSeconds);
    if (msg) setAnnouncement(msg);
    previous.current = left;
  }, [left, totalSeconds]);

  // Keyed on reaching zero only, so re-renders (or a new onTimeUp) don't restart or multiply the checks.
  useEffect(() => {
    if (!timeUp) return;
    onTimeUpRef.current();
    const t = setInterval(() => onTimeUpRef.current(), TIME_UP_RETRY_MS);
    return () => clearInterval(t);
  }, [timeUp]);

  const near = isNearEnd(left, totalSeconds);
  return (
    <div className="flex items-center gap-2">
      <div
        role="timer"
        aria-label={`Time left: ${spokenDuration(left)}`}
        className={cn(
          "inline-flex items-center gap-1.5 px-1 py-1 text-sm font-medium tabular-nums transition-colors duration-500",
          near ? "text-warning" : "text-foreground",
        )}
      >
        <Clock className="size-4" aria-hidden />
        <span aria-hidden>{formatClock(left)}</span>
        {near && <span className="hidden font-normal sm:inline">· nearly done</span>}
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
