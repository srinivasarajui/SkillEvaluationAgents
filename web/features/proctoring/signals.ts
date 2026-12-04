/**
 * Pure building blocks for browser proctoring (no React, no DOM listeners), so the debounce rules and
 * face-check thresholds are unit-testable. Thresholds follow docs/PROCTORING_RESEARCH.md §3.
 */

export type ClientEventType =
  | "tab_hidden" | "window_blur" | "fullscreen_exit" | "copy" | "cut" | "paste" | "context_menu" | "second_tab" | "idle"
  | "camera_lost" | "camera_off" | "camera_unavailable" | "no_face" | "multiple_faces" | "face_checks_off" | "monitor_unavailable";

export interface ProctorEvent {
  type: ClientEventType;
  /** Browser clock (ISO), for ordering only. */
  at: string;
  duration_ms?: number;
  item_id?: string;
  detail?: Record<string, string | number | boolean>;
}

/** A blur shorter than this is a flicker, not leaving the window. */
export const BLUR_MIN_MS = 2_000;
/** A hidden tab shorter than this is not counted. */
export const HIDDEN_MIN_MS = 1_000;
/** No face for at least this long is one "no face" period. */
export const NO_FACE_MIN_MS = 10_000;
/** No keyboard or mouse activity for this long is noted (log only, WCAG 2.2.1). */
export const IDLE_TIMEOUT_MS = 2 * 60_000;
/** Events sent per request, and pending at most (older ones are kept, the rest dropped). */
export const BATCH_SIZE = 50;
export const MAX_PENDING = 300;
export const FLUSH_INTERVAL_MS = 10_000;
export const HEARTBEAT_MS = 30_000;

const iso = (ms: number) => new Date(ms).toISOString();

export class EventQueue {
  private items: ProctorEvent[] = [];
  push(e: ProctorEvent) {
    if (this.items.length < MAX_PENDING) this.items.push(e);
  }
  take(n = BATCH_SIZE): ProctorEvent[] {
    return this.items.splice(0, n);
  }
  /** Put a batch back at the front after a failed send. */
  restore(batch: ProctorEvent[]) {
    this.items = [...batch, ...this.items].slice(0, MAX_PENDING);
  }
  get size() {
    return this.items.length;
  }
}

/**
 * Leaving the tab (visibilitychange) and the window (blur/focus), debounced. Switching tabs fires blur and then
 * hidden; that counts once, as a hidden tab.
 */
export class AwayTracker {
  private hiddenAt: number | null = null;
  private blurAt: number | null = null;
  private blurCovered = false;
  constructor(private emit: (e: ProctorEvent) => void) {}

  hidden(at: number) {
    if (this.hiddenAt === null) this.hiddenAt = at;
    if (this.blurAt !== null) this.blurCovered = true;
  }
  visible(at: number) {
    if (this.hiddenAt === null) return;
    const d = at - this.hiddenAt;
    if (d >= HIDDEN_MIN_MS) this.emit({ type: "tab_hidden", at: iso(this.hiddenAt), duration_ms: d });
    this.hiddenAt = null;
  }
  blur(at: number) {
    if (this.blurAt !== null) return;
    this.blurAt = at;
    this.blurCovered = this.hiddenAt !== null;
  }
  focus(at: number) {
    if (this.blurAt === null) return;
    const d = at - this.blurAt;
    if (!this.blurCovered && d >= BLUR_MIN_MS) this.emit({ type: "window_blur", at: iso(this.blurAt), duration_ms: d });
    this.blurAt = null;
    this.blurCovered = false;
  }
}

/**
 * Face count samples → "no face" periods (≥ 10 s, with their length) and "more than one face" (once per
 * episode). `onFlag` fires when a flag starts, so the caller can take an event snapshot.
 */
export class FaceTracker {
  private noFaceSince: number | null = null;
  private noFaceFlagged = false;
  private multi = false;
  constructor(
    private emit: (e: ProctorEvent) => void,
    private onFlag: (type: "no_face" | "multiple_faces") => void = () => {},
  ) {}

  sample(count: number, at: number) {
    if (count === 0) {
      if (this.noFaceSince === null) this.noFaceSince = at;
      else if (!this.noFaceFlagged && at - this.noFaceSince >= NO_FACE_MIN_MS) {
        this.noFaceFlagged = true;
        this.onFlag("no_face");
      }
    } else {
      this.end(at);
    }
    if (count > 1 && !this.multi) {
      this.multi = true;
      this.emit({ type: "multiple_faces", at: iso(at), detail: { faces: count } });
      this.onFlag("multiple_faces");
    } else if (count <= 1) {
      this.multi = false;
    }
  }

  /** Close an open "no face" period (a face came back, or monitoring stopped). */
  end(at: number) {
    if (this.noFaceSince === null) return;
    const d = at - this.noFaceSince;
    if (d >= NO_FACE_MIN_MS) this.emit({ type: "no_face", at: iso(this.noFaceSince), duration_ms: d });
    this.noFaceSince = null;
    this.noFaceFlagged = false;
  }
}

/** Snapshots at random intervals of 1 to 5 minutes. */
export const nextSnapshotDelay = (rand = Math.random) => 60_000 + Math.floor(rand() * 240_000);
/** One face check every 2 to 5 seconds. */
export const nextSampleDelay = (rand = Math.random) => 2_000 + Math.floor(rand() * 3_000);

export type CameraErrorKind = "denied" | "not_found" | "in_use" | "other";

export function cameraErrorKind(err: unknown): CameraErrorKind {
  const name = err && typeof err === "object" && "name" in err ? String((err as { name: unknown }).name) : "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") return "not_found";
  if (name === "NotReadableError" || name === "AbortError" || name === "TrackStartError") return "in_use";
  return "other";
}

/** What went wrong with the camera, and what to do next (WCAG: errors must say what to do). */
export const CAMERA_ERROR_HELP: Record<CameraErrorKind, { title: string; help: string }> = {
  denied: {
    title: "The browser blocked the camera",
    help: "Click the camera or lock icon in the address bar, allow the camera for this site, then press Try again. Or continue without the camera.",
  },
  not_found: {
    title: "We couldn't find a camera",
    help: "Check that a camera is connected and switched on, then press Try again. Or continue without the camera.",
  },
  in_use: {
    title: "The camera is being used by another app",
    help: "Close other apps that use the camera, such as video calls, then press Try again. Or continue without the camera.",
  },
  other: {
    title: "The camera didn't start",
    help: "Press Try again. If it still doesn't work, continue without the camera.",
  },
};

/** Average brightness (0–255) of RGBA pixels, sampling every 4th pixel. */
export function averageLuma(data: Uint8ClampedArray): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i + 2 < data.length; i += 16) {
    sum += 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
    n++;
  }
  return n ? sum / n : 0;
}

/** A gentle lighting hint for the camera check, or null when the light looks fine. */
export function lightingHint(luma: number): string | null {
  if (luma < 60) return "The picture looks dark. If you can, add light in front of you, for example a lamp or a window.";
  if (luma > 215) return "The picture looks very bright. If you can, move away from a bright light behind or beside you.";
  return null;
}

export const newLeaseId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `lease-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
