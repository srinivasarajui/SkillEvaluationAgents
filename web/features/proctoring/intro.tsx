import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, VideoOff } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { COMPANY_NAME } from "@/components/brand";
import { ErrorState, LoadingState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { api, errorMessage, unwrap } from "@/lib/api";
import { cameraSupported, currentCamera, frameLuma, openCamera, stopCamera } from "./camera";
import type { ProctoringLevel } from "./labels";
import { CAMERA_ERROR_HELP, cameraErrorKind, type CameraErrorKind, lightingHint } from "./signals";

const p = api.proctoring.session[":token"];

export const proctoringInfoQuery = (token: string) => ({
  queryKey: ["take", token, "proctoring"],
  queryFn: () => unwrap(p.$get({ param: { token } })),
  staleTime: 60_000,
});

/** What is recorded, why, who sees it, how long it is kept. Plain words, no warnings. */
export function ProctoringNotice({ level, retentionDays }: { level: ProctoringLevel; retentionDays: number }) {
  if (level === "off") {
    return <p>No proctoring runs during this test. Nothing about your screen, browser or camera is recorded.</p>;
  }
  return (
    <div className="grid gap-3">
      <dl className="grid gap-3">
        <div>
          <dt className="font-medium">What is recorded</dt>
          <dd className="text-muted-foreground">
            When you leave this tab or window and for how long, leaving full screen, when you copy, cut or paste (not what), right-clicks, the test being open in another tab or device, changes to
            your network address or browser, and long pauses.
            {level === "camera" &&
              " With the camera: a small, low-resolution photo every few minutes and when one of these signals happens. A face check runs only on your device to notice when no face, or more than one face, is in view. There is no face recognition and no sound."}
          </dd>
        </div>
        <div>
          <dt className="font-medium">Why</dt>
          <dd className="text-muted-foreground">
            So the reviewers understand the context of your answers. Nothing is blocked, and proctoring never ends your test or changes your score.
          </dd>
        </div>
        <div>
          <dt className="font-medium">Who sees it</dt>
          <dd className="text-muted-foreground">
            Only {COMPANY_NAME} staff with proctoring access. A person reviews every summary; nothing is decided automatically.
          </dd>
        </div>
        <div>
          <dt className="font-medium">How long it is kept</dt>
          <dd className="text-muted-foreground">
            {level === "camera" ? "Photos and detailed records are" : "Detailed records are"} deleted after {retentionDays} days. A short summary stays with your result. Data is stored with
            Cloudflare.
          </dd>
        </div>
      </dl>
      {level === "camera" && <p className="text-muted-foreground">You can turn the camera off at any time during the test. The test continues.</p>}
    </div>
  );
}

type CameraState = { kind: "idle" } | { kind: "starting" } | { kind: "on"; hint: string | null } | { kind: "error"; error: CameraErrorKind };

function CameraCheck({ state, onCheck, videoRef }: { state: CameraState; onCheck: () => void; videoRef: React.RefObject<HTMLVideoElement | null> }) {
  const resultRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const prev = useRef(state.kind);
  // When a check the person started finishes, keep their place: the result on success, Try again on failure.
  useEffect(() => {
    if (prev.current === "starting" && state.kind === "on") resultRef.current?.focus();
    if (prev.current === "starting" && state.kind === "error") buttonRef.current?.focus();
    prev.current = state.kind;
  }, [state.kind]);
  const busy = state.kind === "starting";
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-start gap-4">
        <video
          ref={videoRef}
          muted
          playsInline
          aria-label="Your camera preview"
          className={state.kind === "on" ? "h-36 w-48 rounded-md border bg-muted object-cover" : "hidden"}
        />
        <div ref={resultRef} tabIndex={-1} className="grid min-w-0 flex-1 gap-2 outline-none" role="status" aria-live="polite">
          {state.kind === "idle" && <p className="text-muted-foreground">Check that your camera works and can see your face.</p>}
          {state.kind === "starting" && <p>Starting the camera…</p>}
          {state.kind === "on" && (
            <>
              <p className="font-medium">Your camera is working.</p>
              <p className="text-muted-foreground">{state.hint ?? "The light looks fine. Keep your face in view during the test."}</p>
            </>
          )}
          {state.kind === "error" && (
            <Alert variant="warning" role="none">
              <AlertTitle>{CAMERA_ERROR_HELP[state.error].title}</AlertTitle>
              <AlertDescription>{CAMERA_ERROR_HELP[state.error].help}</AlertDescription>
            </Alert>
          )}
        </div>
      </div>
      {state.kind !== "on" && (
        <div>
          <Button
            ref={buttonRef}
            type="button"
            variant="outline"
            onClick={() => !busy && onCheck()}
            aria-disabled={busy || undefined}
            className={busy ? "opacity-50" : undefined}
          >
            <Camera aria-hidden /> {state.kind === "error" ? "Try again" : "Check my camera"}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * The proctoring part of the intro screen and the Start button: notice, consent (Browser and Camera), camera
 * and lighting check, "my camera can't see me well", and a no-camera route that is recorded neutrally.
 */
export function ProctoringGate({ token, starting, onStart }: { token: string; starting: boolean; onStart: () => void }) {
  const info = useQuery(proctoringInfoQuery(token));
  const queryClient = useQueryClient();
  const [agreed, setAgreed] = useState(false);
  const [noCamera, setNoCamera] = useState(false);
  const [faceChecksOff, setFaceChecksOff] = useState(false);
  const [cam, setCam] = useState<CameraState>({ kind: "idle" });
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const consentId = useId();
  const consent = useMutation({
    mutationFn: (body: { agreed: boolean; camera: "granted" | "refused" | "unavailable" | "not_needed"; camera_error?: CameraErrorKind; face_checks_off: boolean }) =>
      unwrap(p.consent.$post({ param: { token }, json: body })),
  });

  useEffect(() => {
    if (info.data?.consent?.agreed) setAgreed(true);
  }, [info.data?.consent?.agreed]);

  const level = (info.data?.level ?? "off") as ProctoringLevel;

  const check = async () => {
    setCam({ kind: "starting" });
    try {
      const stream = await openCamera();
      const v = videoRef.current;
      if (v) {
        v.srcObject = stream;
        await v.play().catch(() => {});
      }
      setCam({ kind: "on", hint: null });
      // Give the camera a moment to adjust its exposure before judging the light.
      setTimeout(() => {
        const luma = videoRef.current ? frameLuma(videoRef.current) : null;
        setCam((c) => (c.kind === "on" ? { kind: "on", hint: luma === null ? null : lightingHint(luma) } : c));
      }, 1500);
    } catch (e) {
      setCam({ kind: "error", error: cameraSupported() ? cameraErrorKind(e) : "not_found" });
    }
  };

  if (info.isPending) return <LoadingState label="Loading the test settings" rows={2} />;
  if (info.isError) return <ErrorState error={info.error} onRetry={() => info.refetch()} title="We couldn't load the test settings" />;

  const camOk = cam.kind === "on" && !!currentCamera();
  const ready = level === "off" || (agreed && (level !== "camera" || noCamera || camOk));
  const begin = async () => {
    if (level !== "off") {
      const camera = level !== "camera" ? "not_needed" : noCamera ? "refused" : camOk ? "granted" : "unavailable";
      if (camera !== "granted") stopCamera();
      try {
        const saved = await consent.mutateAsync({
          agreed,
          camera,
          ...(cam.kind === "error" ? { camera_error: cam.error } : {}),
          face_checks_off: camera === "granted" && faceChecksOff,
        });
        // The test page reads consent from this cache: update it now so the camera runner takes over the
        // checked stream (and shows "Turn off camera") instead of waiting for a stale copy to expire.
        queryClient.setQueryData(proctoringInfoQuery(token).queryKey, (d: typeof info.data) => d && { ...d, consent: saved.consent });
      } catch {
        return;
      }
    }
    onStart();
  };

  return (
    <div className="grid gap-6">
      <section aria-labelledby="proctoring" className="grid gap-2">
        <h2 id="proctoring" className="text-lg font-semibold">
          {level === "off" ? "Proctoring" : level === "camera" ? "Proctoring with your camera" : "Proctoring in your browser"}
        </h2>
        <ProctoringNotice level={level} retentionDays={info.data?.retention_days ?? 90} />
      </section>

      {level === "camera" && (
        <section aria-labelledby="camera-check" className="grid gap-3">
          <h2 id="camera-check" className="text-lg font-semibold">
            Camera check
          </h2>
          {!noCamera && <CameraCheck state={cam} onCheck={() => void check()} videoRef={videoRef} />}
          {camOk && !noCamera && (
            <Label className="font-normal">
              <Checkbox checked={faceChecksOff} onCheckedChange={(c) => setFaceChecksOff(c === true)} />
              My camera can't see me well (for example, low light). Turn off face checks. This has no effect on your result.
            </Label>
          )}
          <Label className="font-normal">
            <Checkbox
              checked={noCamera}
              onCheckedChange={(c) => {
                setNoCamera(c === true);
                if (c === true) {
                  stopCamera();
                  setCam((x) => (x.kind === "error" ? x : { kind: "idle" }));
                }
              }}
            />
            <span className="inline-flex items-center gap-1.5">
              <VideoOff className="size-4" aria-hidden /> Continue without the camera. The reviewers will see that the camera was not used.
            </span>
          </Label>
        </section>
      )}

      {level !== "off" && (
        <div className="flex items-start gap-3 rounded-md border p-3">
          <Checkbox id={consentId} checked={agreed} onCheckedChange={(c) => setAgreed(c === true)} className="mt-0.5" />
          <Label htmlFor={consentId} className="font-normal leading-normal">
            I have read how this test is proctored and I agree{level === "camera" && !noCamera ? ", including the camera" : ""}.
          </Label>
        </div>
      )}

      {consent.isError && (
        <Alert variant="destructive">
          <AlertTitle>We couldn't save your choice</AlertTitle>
          <AlertDescription>{errorMessage(consent.error)}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-2">
        <div>
          <Button size="lg" onClick={() => void begin()} disabled={!ready || starting || consent.isPending}>
            {starting || consent.isPending ? "Starting…" : "Start the assessment"}
          </Button>
        </div>
        {!ready && (
          <p className="text-sm text-muted-foreground">
            {!agreed ? "Tick the box above to start." : "Check your camera, or choose to continue without it."}
          </p>
        )}
      </div>
    </div>
  );
}
