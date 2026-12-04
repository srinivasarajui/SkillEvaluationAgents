import { Play } from "lucide-react";
import { useState } from "react";

export type LoginVideoConfig = { kind: "youtube"; id: string } | { kind: "file"; src: string };

/**
 * The "Ardhamaindha?" clip on the sign-in page. Nothing plays on its own: a YouTube video loads only
 * after a click (no third-party requests before that), and a file video has normal controls.
 */
export function LoginVideo({ video, caption }: { video: LoginVideoConfig; caption?: string | null }) {
  const [playing, setPlaying] = useState(false);
  const label = "Ardhamaindha? clip";
  return (
    <figure className="grid gap-3" aria-label={label}>
      <div className="relative aspect-video w-full overflow-hidden rounded-lg border bg-muted">
        {video.kind === "file" ? (
          <video className="h-full w-full object-cover" src={video.src} controls preload="metadata" playsInline aria-label={label} />
        ) : playing ? (
          <iframe
            className="h-full w-full"
            src={`https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1&rel=0&modestbranding=1&playsinline=1`}
            title={label}
            allow="autoplay; encrypted-media; picture-in-picture"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        ) : (
          <button
            type="button"
            onClick={() => setPlaying(true)}
            className="group flex h-full w-full flex-col items-center justify-center gap-3 text-foreground focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-ring"
          >
            <span className="flex size-16 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm transition-transform group-hover:scale-105 motion-reduce:transition-none">
              <Play aria-hidden className="size-7 translate-x-0.5" />
            </span>
            <span className="text-sm font-medium">Play the clip</span>
            <span className="text-xs text-muted-foreground">Opens a YouTube player</span>
          </button>
        )}
      </div>
      <figcaption className="text-sm text-muted-foreground">
        {caption || "“Ardham avuthundaa?” Got it? Understood? That's the question we help you answer."}
      </figcaption>
    </figure>
  );
}
