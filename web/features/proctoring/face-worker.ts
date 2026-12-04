/// <reference lib="webworker" />
import { FaceDetector, FilesetResolver } from "@mediapipe/tasks-vision";
import { FACE_MODEL_URL, MEDIAPIPE_WASM_BASE } from "./face-config";

/**
 * Face count on the device, in a Web Worker (MediaPipe Face Detector, BlazeFace short range). Only the count
 * leaves this worker: no images, embeddings or recognition.
 *
 * Messages in:  { type: "detect", id, frame: ImageBitmap }
 * Messages out: { type: "ready" } | { type: "error", message } | { type: "result", id, faces }
 */
const ctx = self as unknown as { postMessage(m: unknown): void; onmessage: ((e: MessageEvent) => void) | null };
let detector: FaceDetector | null = null;

/** Module workers (Vite dev) need MediaPipe's ES-module loader; classic workers (production build) the script one. */
function isModuleWorker() {
  try {
    (self as unknown as { importScripts: () => void }).importScripts();
    return false;
  } catch {
    return true;
  }
}

async function init() {
  try {
    const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_BASE, isModuleWorker());
    detector = await FaceDetector.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate: "CPU" },
      runningMode: "IMAGE",
      minDetectionConfidence: 0.5,
    });
    ctx.postMessage({ type: "ready" });
  } catch (e) {
    ctx.postMessage({ type: "error", message: e instanceof Error ? e.message : String(e) });
  }
}

ctx.onmessage = (e: MessageEvent<{ type: "detect"; id: number; frame: ImageBitmap }>) => {
  const { id, frame } = e.data;
  if (e.data.type !== "detect") return;
  try {
    const faces = detector ? detector.detect(frame).detections.length : -1;
    ctx.postMessage({ type: "result", id, faces });
  } catch {
    ctx.postMessage({ type: "result", id, faces: -1 });
  } finally {
    frame.close();
  }
};

void init();
