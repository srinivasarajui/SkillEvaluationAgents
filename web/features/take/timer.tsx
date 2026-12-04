import { Clock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatClock, spokenDuration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { announcementFor, isNearEnd } from "./types";

/**
 * Time left, counted down locally from the server's remaining_seconds (the server enforces the deadline).
 * Never alarming: no red, no flashing. Near the end it changes to a calm "nearly done" style, and
 * thresholds (10, 5 and 1 minutes left) are announced politely to screen readers, once each.
 */
export function Timer({ remainingSeconds, syncedAt, totalSeconds, onTimeUp }: { remainingSeconds: number; syncedAt: number; totalSeconds: number; onTimeUp: () => void }) {
  const deadline = syncedAt + remainingSeconds * 1000;
  const [now, setNow] = useState(() => Date.now());
  const [announcement, setAnnouncement] = useState("");
  const previous = useRef(remainingSeconds);
  const lastTimeUpCheck = useRef(0);
  const left = Math.max(0, Math.round((deadline - now) / 1000));

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const msg = announcementFor(previous.current, left, totalSeconds);
    if (msg) setAnnouncement(msg);
    previous.current = left;
    // At zero, ask the server (it ends the session after a short grace period); then back off.
    if (left === 0 && Date.now() - lastTimeUpCheck.current > 10_000) {
      lastTimeUpCheck.current = Date.now();
      onTimeUp();
    }
  }, [left, totalSeconds, onTimeUp]);

  const near = isNearEnd(left, totalSeconds);
  return (
    <div className="flex items-center gap-2">
      <div
        role="timer"
        aria-label={`Time left: ${spokenDuration(left)}`}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-sm font-medium tabular-nums",
          near ? "border-warning/50 text-warning" : "text-foreground",
        )}
      >
        <Clock className="size-4" aria-hidden />
        <span aria-hidden>{formatClock(left)}</span>
        <span className="sr-only">{spokenDuration(left)}</span>
        {near && <span className="hidden font-normal sm:inline">· nearly done</span>}
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
