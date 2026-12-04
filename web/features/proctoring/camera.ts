import { averageLuma } from "./signals";

/**
 * The camera stream, shared between the intro screen's camera check and the test itself, so the person is
 * asked for the camera once. Nothing leaves the device except consented low-resolution snapshots.
 */
let current: MediaStream | null = null;

export const isLive = (s: MediaStream | null): s is MediaStream => !!s && s.getVideoTracks().some((t) => t.readyState === "live");

export const cameraSupported = () => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

export async function openCamera(): Promise<MediaStream> {
  if (isLive(current)) return current;
  if (!cameraSupported()) throw Object.assign(new Error("Camera not supported"), { name: "NotFoundError" });
  current = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
    audio: false,
  });
  return current;
}

export const currentCamera = () => (isLive(current) ? current : null);

export function stopCamera() {
  current?.getTracks().forEach((t) => t.stop());
  current = null;
}

/** An off-screen video element playing the stream (for face checks and snapshots). */
export function videoFor(stream: MediaStream): HTMLVideoElement {
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.srcObject = stream;
  void v.play().catch(() => {});
  return v;
}

const SNAPSHOT_WIDTH = 320;
export const SNAPSHOT_MAX_BYTES = 60_000;

/** A low-resolution JPEG of the current frame (320 px wide), kept under SNAPSHOT_MAX_BYTES. */
export async function captureJpeg(video: HTMLVideoElement): Promise<{ blob: Blob; width: number; height: number } | null> {
  if (!video.videoWidth || !video.videoHeight) return null;
  const width = Math.min(SNAPSHOT_WIDTH, video.videoWidth);
  const height = Math.round((video.videoHeight / video.videoWidth) * width);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.drawImage(video, 0, 0, width, height);
  for (const q of [0.6, 0.45, 0.3]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", q));
    if (blob && blob.size <= SNAPSHOT_MAX_BYTES) return { blob, width, height };
  }
  return null;
}

/** Average brightness of the current frame, for the lighting hint (null when it can't be read). */
export function frameLuma(video: HTMLVideoElement): number | null {
  if (!video.videoWidth) return null;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 48;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(video, 0, 0, 64, 48);
  return averageLuma(g.getImageData(0, 0, 64, 48).data);
}
