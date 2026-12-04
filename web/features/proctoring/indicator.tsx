import { Camera, CameraOff, Maximize, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ProctoringLevel } from "./labels";
import type { Proctoring } from "./use-proctoring";

/**
 * A quiet, always-visible note that proctoring is on (and the camera, when it is), with easy controls: full screen
 * (only on a click) and turning the camera off or on. Status changes are announced politely; never a modal.
 */
export function ProctoringIndicator({ level, p }: { level: ProctoringLevel; p: Proctoring }) {
  if (level === "off" || !p.enabled) return null;
  return (
    <div className="flex shrink-0 items-center gap-1">
      <span
        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-medium text-foreground"
        title={p.camera.on ? "Proctoring is on. The camera is on." : "Proctoring is on."}
      >
        {p.camera.on ? <Camera className="size-3.5" aria-hidden /> : <ShieldCheck className="size-3.5" aria-hidden />}
        {p.camera.on ? "Camera on" : "Proctoring on"}
      </span>
      {/* Each control stays mounted and only changes its state or label, so keyboard focus is never lost. */}
      {p.fullscreen.supported && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={p.fullscreen.active ? p.fullscreen.exit : p.fullscreen.request}
          aria-pressed={p.fullscreen.active}
          title={p.fullscreen.active ? "Leave full screen" : "Full screen"}
        >
          <Maximize aria-hidden /> <span className="sr-only sm:not-sr-only">Full screen</span>
        </Button>
      )}
      {p.camera.available && (
        <Button type="button" variant="ghost" size="sm" onClick={p.camera.withdrawn ? p.camera.turnOn : p.camera.turnOff}>
          {p.camera.withdrawn ? <Camera aria-hidden /> : <CameraOff aria-hidden />}
          <span className="sr-only sm:not-sr-only">{p.camera.withdrawn ? "Turn on camera" : "Turn off camera"}</span>
        </Button>
      )}
      <span className="sr-only" role="status" aria-live="polite">
        {p.announcement}
      </span>
    </div>
  );
}
