export const PROCTORING_LEVELS = ["off", "browser", "camera"] as const;
export type ProctoringLevel = (typeof PROCTORING_LEVELS)[number];

export const LEVEL_LABELS: Record<ProctoringLevel, string> = {
  off: "Off",
  browser: "Browser",
  camera: "Camera",
};

/** For staff choosing a level. */
export const LEVEL_HINTS: Record<ProctoringLevel, string> = {
  off: "Nothing is monitored.",
  browser: "Notes tab switches, full screen exits, copy and paste, a second tab or device. Nothing is blocked.",
  camera: "Browser signals plus occasional low-resolution camera snapshots and an on-device face check. Needs the person's consent.",
};

export const defaultLevelFor = (purpose: string): ProctoringLevel => (purpose === "hiring" ? "browser" : "off");

/** Timeline wording for staff: neutral facts, never accusations. */
export const EVENT_LABELS: Record<string, string> = {
  consent: "Agreed to the proctoring notice",
  tab_hidden: "Left the test tab",
  window_blur: "Left the test window",
  fullscreen_exit: "Left full screen",
  copy: "Copied",
  cut: "Cut",
  paste: "Pasted",
  context_menu: "Right-click menu",
  second_tab: "Test open in another tab",
  second_device: "Test open in another browser or device",
  ip_change: "Network address changed",
  ua_change: "Browser changed",
  idle: "No activity for a while",
  camera_lost: "Camera stopped",
  camera_off: "Camera turned off by the person",
  camera_unavailable: "Camera not used",
  no_face: "No face visible",
  multiple_faces: "More than one face visible",
  face_checks_off: "Face checks turned off at the person's request",
  monitor_unavailable: "Face checks could not run",
  // Legacy integrity signals (sessions before proctoring levels).
  blur: "Left the window",
  focus: "Came back",
  visibility_hidden: "Switched tab",
};

export const CONCERN_LABELS: Record<"low" | "medium" | "high", string> = {
  low: "Low concern",
  medium: "Medium concern",
  high: "High concern",
};
