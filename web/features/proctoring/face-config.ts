/**
 * MediaPipe Tasks Vision, pinned to 1.2.3 (the package version in package.json; 1.3.0 was a day old when chosen,
 * see docs/IMPLEMENTATION_PLAN.md §1). The WASM runtime is loaded from the official npm CDN at exactly that
 * version, and the BlazeFace short-range model (about 230 KB) from Google's official model storage, version 1.
 * If either fails to load, face checks are skipped and the test carries on (recorded as "face checks could not run").
 *
 * To self-host later (docs/PROCTORING_RESEARCH.md §3), copy node_modules/@mediapipe/tasks-vision/wasm and the model
 * into web/public and point these constants at them.
 */
export const MEDIAPIPE_VERSION = "1.2.3";
export const MEDIAPIPE_WASM_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
export const FACE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";
