import { useCallback, useEffect, useRef, useState } from "react";
import { useIdleTimer } from "react-idle-timer";
import { captureJpeg, currentCamera, openCamera, stopCamera, videoFor } from "./camera";
import { createFaceCounter, type FaceCounter } from "./face-monitor";
import type { ProctoringLevel } from "./labels";
import {
  AwayTracker, EventQueue, FaceTracker, FLUSH_INTERVAL_MS, HEARTBEAT_MS, IDLE_TIMEOUT_MS, newLeaseId, nextSampleDelay,
  nextSnapshotDelay, type ProctorEvent,
} from "./signals";

/** How the hook talks to the server (replaceable in tests). Every call is best effort: failures are ignored. */
export interface ProctoringTransport {
  events(token: string, body: { lease_id: string; events: ProctorEvent[] }, keepalive: boolean): Promise<boolean>;
  lease(token: string, leaseId: string): Promise<void>;
  snapshot(token: string, image: Blob, meta: { reason: "random" | "event"; faces: number | null; w: number; h: number }): Promise<void>;
}

const base = (token: string) => `/api/proctoring/session/${encodeURIComponent(token)}`;

export const fetchTransport: ProctoringTransport = {
  async events(token, body, keepalive) {
    try {
      const res = await fetch(`${base(token)}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        keepalive,
      });
      // 4xx: the test ended or the batch was refused; resending won't help.
      return res.ok || res.status < 500;
    } catch {
      return false;
    }
  },
  async lease(token, leaseId) {
    await fetch(`${base(token)}/lease`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lease_id: leaseId }) }).catch(() => {});
  },
  async snapshot(token, image, meta) {
    const q = new URLSearchParams({ reason: meta.reason, w: String(meta.w), h: String(meta.h), ...(meta.faces !== null && meta.faces >= 0 ? { faces: String(meta.faces) } : {}) });
    await fetch(`${base(token)}/snapshots?${q}`, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: image }).catch(() => {});
  },
};

export interface ProctoringOptions {
  token: string;
  level: ProctoringLevel;
  /** True while a question is open (the session is in progress). */
  active: boolean;
  itemId?: string | null;
  /** Camera level only: the person agreed to the camera on the intro screen. */
  cameraConsented?: boolean;
  /** "My camera can't see me well": no face flags. */
  faceChecksOff?: boolean;
  transport?: ProctoringTransport;
  /** Tests: skip the face check worker. */
  faceCounter?: () => Promise<FaceCounter | null>;
}

export interface Proctoring {
  enabled: boolean;
  fullscreen: { supported: boolean; active: boolean; request(): void; exit(): void };
  camera: { on: boolean; available: boolean; withdrawn: boolean; turnOff(): void; turnOn(): void };
  faceChecks: "off" | "starting" | "running" | "unavailable";
  /** Short, polite status for an aria-live region (never a warning). */
  announcement: string;
}

const storage = {
  get(key: string) {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null) {
    try {
      if (value === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, value);
    } catch {
      /* private mode: fine */
    }
  },
};

/** One lease id per tab and session; kept across reloads so a reload is not a "second device". */
function leaseFor(token: string) {
  const key = `proctoring-lease:${token.slice(0, 16)}`;
  const known = storage.get(key);
  if (known && /^[A-Za-z0-9_-]{8,64}$/.test(known)) return known;
  const id = newLeaseId();
  storage.set(key, id);
  return id;
}

const fullscreenSupported = () => typeof document !== "undefined" && !!document.documentElement?.requestFullscreen && document.fullscreenEnabled !== false;

/**
 * Browser (and camera) proctoring for one session. It only records: nothing is blocked, the test is never
 * ended and the score never changes. Replaces the old useIntegritySignals.
 */
export function useProctoring(o: ProctoringOptions): Proctoring {
  const enabled = o.active && o.level !== "off";
  const transport = o.transport ?? fetchTransport;
  const itemRef = useRef(o.itemId ?? null);
  itemRef.current = o.itemId ?? null;
  const noteRef = useRef<(e: Omit<ProctorEvent, "at"> & { at?: string }) => void>(() => {});
  const [fsActive, setFsActive] = useState(() => typeof document !== "undefined" && !!document.fullscreenElement);
  const [announcement, setAnnouncement] = useState("");
  const withdrawnKey = `proctoring-camera-off:${o.token.slice(0, 16)}`;
  const [cameraWithdrawn, setCameraWithdrawn] = useState(() => storage.get(withdrawnKey) === "1");
  const [cameraOn, setCameraOn] = useState(false);
  const [faceChecks, setFaceChecks] = useState<Proctoring["faceChecks"]>("off");
  const wantCamera = enabled && o.level === "camera" && !!o.cameraConsented && !cameraWithdrawn;

  const note = useCallback((e: Omit<ProctorEvent, "at"> & { at?: string }) => noteRef.current(e), []);

  // Idle time is logged only (WCAG 2.2.1: nothing happens to the person).
  const idleSince = useRef<number | null>(null);
  const idle = useIdleTimer({
    timeout: IDLE_TIMEOUT_MS,
    startManually: true,
    stopOnIdle: false,
    onIdle: () => {
      idleSince.current = Date.now() - IDLE_TIMEOUT_MS;
    },
    onActive: () => {
      if (idleSince.current === null) return;
      const at = idleSince.current;
      idleSince.current = null;
      note({ type: "idle", at: new Date(at).toISOString(), duration_ms: Date.now() - at });
    },
  });
  useEffect(() => {
    if (!enabled) return;
    idle.start();
    return () => void idle.pause();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  // ---- Browser signals, batching and the lease -------------------------------------------------------------
  useEffect(() => {
    if (!enabled) {
      noteRef.current = () => {};
      return;
    }
    const queue = new EventQueue();
    const leaseId = leaseFor(o.token);
    noteRef.current = (e) => queue.push({ ...e, at: e.at ?? new Date().toISOString(), ...(itemRef.current ? { item_id: itemRef.current } : {}) });
    let sending = false;
    const flush = async (keepalive = false) => {
      if (sending && !keepalive) return;
      sending = true;
      try {
        while (queue.size) {
          const batch = queue.take();
          if (!(await transport.events(o.token, { lease_id: leaseId, events: batch }, keepalive))) {
            queue.restore(batch);
            break;
          }
        }
      } finally {
        sending = false;
      }
    };
    const away = new AwayTracker((e) => note(e));
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        away.hidden(Date.now());
        void flush(true);
      } else away.visible(Date.now());
    };
    const onBlur = () => away.blur(Date.now());
    const onFocus = () => away.focus(Date.now());
    const onFullscreen = () => {
      const now = !!document.fullscreenElement;
      setFsActive(now);
      if (!now) {
        note({ type: "fullscreen_exit" });
        setAnnouncement("Full screen is off. You can turn it back on with the Full screen button at the top.");
      } else setAnnouncement("");
    };
    // Recorded, never blocked (assistive technology and dictation rely on the clipboard).
    const onCopy = () => note({ type: "copy" });
    const onCut = () => note({ type: "cut" });
    const onPaste = (e: ClipboardEvent) => note({ type: "paste", detail: { chars: (e.clipboardData?.getData("text") ?? "").length } });
    const onContext = () => note({ type: "context_menu" });
    const onPageHide = () => void flush(true);

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("fullscreenchange", onFullscreen);
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);
    document.addEventListener("contextmenu", onContext);
    window.addEventListener("pagehide", onPageHide);

    // A second tab of the same browser (native BroadcastChannel): the tab already open notes the newcomer once.
    const tabId = newLeaseId();
    const seen = new Set<string>();
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(`proctoring:${o.token.slice(0, 16)}`);
      channel.onmessage = (e: MessageEvent<{ kind: string; id: string }>) => {
        if (!e.data || e.data.id === tabId) return;
        if (e.data.kind === "hello" && !seen.has(e.data.id)) {
          seen.add(e.data.id);
          note({ type: "second_tab" });
        }
      };
      channel.postMessage({ kind: "hello", id: tabId });
    }

    void transport.lease(o.token, leaseId);
    const heartbeat = setInterval(() => void transport.lease(o.token, leaseId), HEARTBEAT_MS);
    const flusher = setInterval(() => void flush(), FLUSH_INTERVAL_MS);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("fullscreenchange", onFullscreen);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("contextmenu", onContext);
      window.removeEventListener("pagehide", onPageHide);
      channel?.close();
      clearInterval(heartbeat);
      clearInterval(flusher);
      void flush(true);
      noteRef.current = () => {};
    };
  }, [enabled, o.token, transport, note]);

  // ---- Camera: snapshots and on-device face checks -----------------------------------------------------------
  useEffect(() => {
    if (!wantCamera) {
      setCameraOn(false);
      setFaceChecks("off");
      return;
    }
    let stopped = false;
    let video: HTMLVideoElement | null = null;
    let counter: FaceCounter | null = null;
    let lastFaces: number | null = null;
    let lastSnapshot = 0;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (fn: () => void, ms: number) => {
      const t = setTimeout(() => {
        timers.delete(t);
        if (!stopped) fn();
      }, ms);
      timers.add(t);
    };
    const snapshot = async (reason: "random" | "event") => {
      if (!video || Date.now() - lastSnapshot < 20_000) return;
      lastSnapshot = Date.now();
      const shot = await captureJpeg(video).catch(() => null);
      if (shot && !stopped) await transport.snapshot(o.token, shot.blob, { reason, faces: lastFaces, w: shot.width, h: shot.height });
    };
    const faces = new FaceTracker((e) => note(e), () => void snapshot("event"));

    const sample = async () => {
      if (!video || !counter) return;
      try {
        if (video.videoWidth) {
          const n = await counter.count(await createImageBitmap(video));
          if (n >= 0 && !stopped) {
            lastFaces = n;
            faces.sample(n, Date.now());
          }
        }
      } catch {
        /* a skipped frame is fine */
      }
      later(() => void sample(), nextSampleDelay());
    };
    const randomShots = () =>
      later(() => {
        void snapshot("random");
        randomShots();
      }, nextSnapshotDelay());

    (async () => {
      let stream: MediaStream;
      try {
        stream = currentCamera() ?? (await openCamera());
      } catch {
        if (!stopped) note({ type: "camera_unavailable", detail: { during: "test" } });
        return;
      }
      if (stopped) return;
      video = videoFor(stream);
      setCameraOn(true);
      for (const track of stream.getVideoTracks()) {
        track.addEventListener("ended", () => {
          if (stopped) return;
          note({ type: "camera_lost" });
          setCameraOn(false);
          setAnnouncement("The camera stopped. Your test continues.");
        });
      }
      randomShots();
      if (o.faceChecksOff) return;
      setFaceChecks("starting");
      counter = await (o.faceCounter ?? createFaceCounter)().catch(() => null);
      if (stopped) {
        counter?.close();
        return;
      }
      if (!counter) {
        setFaceChecks("unavailable");
        note({ type: "monitor_unavailable" });
        return;
      }
      setFaceChecks("running");
      later(() => void sample(), nextSampleDelay());
    })();

    return () => {
      stopped = true;
      timers.forEach(clearTimeout);
      faces.end(Date.now());
      counter?.close();
      if (video) video.srcObject = null;
      stopCamera();
    };
  }, [wantCamera, o.token, o.faceChecksOff, transport, note, o.faceCounter]);

  const requestFullscreen = useCallback(() => {
    // Only ever from a click; refusal is fine.
    void document.documentElement.requestFullscreen?.().catch(() => {});
  }, []);
  const exitFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
  }, []);
  const turnOff = useCallback(() => {
    note({ type: "camera_off" });
    storage.set(withdrawnKey, "1");
    setCameraWithdrawn(true);
    setAnnouncement("Camera turned off. Your test continues.");
  }, [note, withdrawnKey]);
  const turnOn = useCallback(() => {
    storage.set(withdrawnKey, null);
    setCameraWithdrawn(false);
    setAnnouncement("Camera turned on.");
  }, [withdrawnKey]);

  return {
    enabled,
    fullscreen: { supported: fullscreenSupported(), active: fsActive, request: requestFullscreen, exit: exitFullscreen },
    camera: { on: cameraOn, available: o.level === "camera" && !!o.cameraConsented, withdrawn: cameraWithdrawn, turnOff, turnOn },
    faceChecks,
    announcement,
  };
}
