# Proctoring for "Ardhamaindha? by Vasista": how to do it and what is ready-made

*Checked as of 2026-12-04. Facts come from the npm registry, the cloudflare-docs repo and vendor pages. Anything we could not confirm is marked **(unverified)**.*

## 1. Short answer

- **No mature, ready-made open-source proctoring library fits our needs.** The npm packages are new, have one maintainer, or are tied to a vendor. The best of them, Scaler's `@exam_guard/core`, blocks the candidate first and has a disqualify path, which breaks our never-auto-fail rule.
- **Build the Browser level ourselves.** It needs only a few native browser APIs plus a few small, well-kept helper libraries. Checks that cannot be trusted in the browser, such as a second device or an IP or browser change, belong on the server in a Durable Object (DO) per attempt.
- **For the Camera level, use Google's `@mediapipe/tasks-vision` (Apache-2.0) on the candidate's laptop.** It counts faces and estimates head pose. Only events and consented low-resolution snapshots go to a private R2 bucket. No face recognition, ever.
- **Treat every signal as a hint for a person to review, never a verdict.** The output is an advisory integrity summary for staff, and the candidate can see it and contest it.
- **Paid vendors are optional.** They are worth a look only for live human proctors or certified, high-stakes exams. Most need a browser extension or an installed app. Only OctoProctor still looks browser-only.

## 2. Ready-made options

| Name | What it gives us | Licence / cost | Maintained? | Verdict |
|---|---|---|---|---|
| `@exam_guard/core` (Scaler) | Tab and blur blocking, fullscreen, copy/paste and shortcut blocking, interval webcam snapshots and screenshots. AI face, object and eye tracking still listed as "To be Done". | ISC on npm (GitHub says Apache-2.0, unverified). Free. | Active. `latest` tag is 10.1.0 (2026-10-13), but builds up to 10.1.10 (2026-11-29) are on a `stage` tag. No README on npm. | **Maybe, as a reference only.** It blocks first and has a `forceDisqualify` path. |
| `@asmitgh/proctoring-detector` | DOM events (blur, fullscreen, paste, DevTools keys, offline) with a typed violation callback. Blocking is optional. | MIT | Single 1.0.0 release (2026-04-20) | **Maybe:** copy the code into our repo or use it as a reference |
| `@talentnation/proctoring-sdk` | Consent gate, face missing or multiple faces (BlazeFace), tab and blur debounce, typed camera errors | MIT. Tied to the vendor's backend. | 0.4.1, pre-release, only weeks old. README out of date. No repo link. | **Avoid as a dependency.** Copy its API design. |
| `invigilator` | MediaPipe face and gaze tracking, multi-screen detection, lockdown | MIT | 1.2.0 (2026-11-15), about 5 months old, **no repo on npm**, so we cannot audit it | **Avoid** |
| `@timadey/proctor` | Faces, gaze, head pose, phone and book detection, audio | MIT | 1.2.6, one maintainer. Features are README claims only. | **Avoid.** Its audio and mouth monitoring go beyond our spec. |
| `@newtonschool/react_proctoring_library` | Looking away and multiple people (TF body-pix), tab and fullscreen | No licence field on npm (badge says MIT) | Active, but uses an old model. Not tested on React 19. | **Avoid** |
| `@peepl/proctoring`, `mereos` | Clients for vendor platforms | MIT library, paid vendor behind it | Active | **Avoid** (vendor lock-in, extra data processor) |
| Native APIs (`visibilitychange`, `blur`/`focus`, `fullscreenchange`, `copy`/`paste`, `BroadcastChannel`) | All core Browser-level signals | Free | Web standards | **Use** |
| `broadcast-channel` 7.4.0 or `tab-election` 4.6.2 | Detects a second tab and elects a leader tab | MIT | Active | **Use one** (or about 20 lines of native code) |
| `react-idle-timer` 5.7.3 | Idle detection | MIT | Active | **Use, log only** |
| `bowser` 2.15.1 | Parses the user-agent (UA) string | MIT | Active | **Use** (avoid `ua-parser-js` v2, which is AGPL) |
| `devtools-detect` 4.0.2, `disable-devtool` 0.3.9 | DevTools heuristics | MIT | Low activity | **Maybe**, detect-and-log only. Never close or redirect the page. |
| `@rolobits/is-human-cadence` 1.6.0, `@slopit/behavioral` 0.2.0 | Typing rhythm and paste signals (key identities not stored) | MIT | Early, one maintainer | **Maybe later**, with consent notice |
| `writetrack` 0.17.0 | Rich paste and AI-typing analysis (WASM, about 145 KB) | Proprietary. 28-day trial. Price unknown. | Active | **Maybe later** if paste or AI typing becomes a real problem |
| `@mediapipe/tasks-vision` | On-device face detection, face landmarker (head pose), object detector (phone) | Apache-2.0, free | Very active. 1.3.0 came out 2026-12-03 (one day ago). Previous stable is 1.2.3. | **Use** (pin and test the version) |
| TF.js models, `face-api.js`, `@vladmandic/face-api` | Older face libraries | Apache-2.0 / MIT | Stagnant (TF.js 2024) or abandoned (face-api.js 2020) | **Avoid** |
| `@vladmandic/human` 3.3.6 | Face, gaze and objects in one package | MIT | Infrequent releases, sits on stagnant TF.js | **Avoid** |
| `onnxruntime-web` 1.31.1 | Runs any model we bring | MIT | Active | **Maybe later**, only if MediaPipe's phone detection is too weak. Avoid Ultralytics YOLO weights (AGPL). |
| Cloudflare Workers AI vision LLMs | Second-pass review notes on flagged snapshots | Per token, e.g. `llama-3.2-11b-vision` $0.0485/M in, $0.676/M out; `gemma-4-26b-a4b-it` $0.10/$0.30 | In the catalogue (2026-12-04) | **Maybe later**, as a staff aid only |
| Cloudflare RealtimeKit | Live proctor video plus recording to our own R2 | 10,000 A/V participant-min and 100 export-min free each month, then $0.002/participant-min and $0.010/min video export | Billed per the current docs | **Maybe later** (live or Screen level) |
| Cloudflare Stream (WHIP) | Live playback only. It **cannot record WebRTC/WHIP input.** | $1 per 1,000 delivered min | GA | **Avoid for recording** |

## 3. Recommended approach for each level

### Off
No monitoring. We still show a clear notice that no proctoring is running.

### Browser level

**Browser (React 19)**
- One `useProctoring()` hook, written in-house, listens to `visibilitychange`, `blur`/`focus`, `fullscreenchange` (or `screenfull`), and `copy`/`cut`/`paste`/`contextmenu`. It only logs. It never blocks.
- A second tab on the same browser is detected with `broadcast-channel` or `tab-election`.
- Idle time comes from `react-idle-timer` and is logged only.
- DevTools detection (`devtools-detect`, or `disable-devtool` with only `ondevtoolopen`) is optional and low weight.
- We debounce events the way TalentNation does (for example, blur of 2 s or more, hidden tab of 1 s or more), so a brief flicker does not count.

**Durable Object (one per attempt)**
- Holds a WebSocket or heartbeat connection. A second live connection means a second device or browser profile.
- Batches events and writes them to D1.
- Builds the integrity summary.

**Worker (Hono)**
- Compares `CF-Connecting-IP` and `User-Agent` (parsed with `bowser`) against the values at session start. An IP change is logged as a neutral fact, because mobile networks change IP for normal reasons.
- We do no browser fingerprinting (ThumbmarkJS or FingerprintJS) unless we add consent and a stated purpose.

**D1**
- Stores events: type, time, duration and severity.
- Stores the summary, for example "left the tab 3 times, 41 s total".

### Camera level (opt-in per test, with consent)

**Browser**
- `getUserMedia` provides the camera feed.
- `@mediapipe/tasks-vision` runs in a **Web Worker**, sampling one frame every 1 to 5 s. It uses:
  - Face Detector (BlazeFace short-range, about 230 KB) for face present or more than one face.
  - Face Landmarker (about 3.76 MB) for head pose, as a rough "looking away" signal.
  - Optionally, EfficientDet-Lite0 int8 (about 4.6 MB) for a soft "cell phone" signal. It misses small or hidden phones.
- We pin the version: 1.3.0 after testing, or stay on 1.2.3.
- We self-host the WASM file (about 14.9 MB) and the models from Worker static assets or R2, with long caching.

**Worker**
- Issues short-lived presigned PUT URLs to R2 (expiry 1 s to 7 days; use minutes).

**R2**
- A private bucket per environment.
- Low-resolution JPEG snapshots every 60 to 120 s, plus a snapshot when a flag fires.
- A lifecycle rule deletes media after 30 to 90 days. The text summary is kept.
- Cost: $0.015/GB-month, egress free.

**Workers AI (optional, later)**
- A vision LLM reviews flagged snapshots only, as a note for staff. It never decides anything.
- Candidates from the catalogue: `llama-3.2-11b-vision-instruct`, `gemma-4-26b-a4b-it`, `moondream3.1`, `clef`.
- Avoid `llava-1.5-7b`, `glm-5.3-flash`, `kimi-k2.6` and `kimi-k2.7-code`, which have a planned deprecation of 2026-11-20.
- This must be named in the consent text.

**What we never upload:** face embeddings, recognition data, or ID-to-face matches.

### Screen and live levels (later, only if needed)

- **Screen share:** `getDisplayMedia`. We cannot force a whole-screen share, because the browser always lets the user pick. After sharing starts, we read `track.getSettings().displaySurface` and log "partial share" if it is not the whole screen. The `monitorTypeSurfaces` option is Chrome-only. We never block the test, and Safari and Firefox users must not be penalised. Screen capture stays off by default because it exposes other apps and notifications.
- **Live proctor view or recording:** **Cloudflare RealtimeKit**, always with `storage_config` pointing at our R2 bucket. If we disable RealtimeKit's own bucket without giving our own storage, the recording is lost.
- **DIY alternative:** Realtime SFU plus the WebSocket adapter (GA 2026-09-30). Cloudflare's `video-to-jpeg` example sends 1 fps frames to a DO. Traffic through the adapter is billed egress at $0.05/GB, sharing the 1,000 GB/month free tier.
- **Do not use Cloudflare Stream WHIP for recording.** It cannot record WebRTC input.
- **LiveKit:** self-hosting gives full residency control. It is Apache-2.0 (egress v1.15.0, server v1.13.11) but needs VMs. LiveKit Cloud pricing is **(unverified)**.

## 4. Build vs buy

**Build the Browser and Camera levels ourselves.** The parts are free, run on our Cloudflare account, keep data in our bucket, and let us enforce never-auto-fail and WCAG.

**Buy only if one of these becomes true:**
- We need **live human proctors** or human review at scale, which no library provides.
- A client needs a **recognised third-party proctoring attestation** for certification-grade exams.
- We need **ID verification**, which brings heavy biometric rules. Better to outsource it to a vendor that carries those obligations.

**Shortlist and the questions to ask:**

| Vendor | What we know | Open questions |
|---|---|---|
| **OctoProctor** (ProctorEdu Inc.) | Browser JS SDK. Our Worker issues a JWT and results come back by webhook. Data defaults to AWS Ireland; other regions by order form. | Price is not public. Founded in Moscow per CB Insights **(unverified)**, so do vendor-risk and sanctions checks. |
| **Talview Proview SDK v8** | India-origin. Hosts in the US, EU, Australia and Canada, **not India**. | It has a Chrome extension and a Windows/macOS secure browser, so get written confirmation that the embedded SDK needs neither. Price is not public. |
| **AutoProctor** | Cheapest self-serve option: Elite plan about $60/month for 150 attempts, or about $640/year for 1,800, per a mirror site **(unverified)**. Returns a trust score, not a verdict. | Residency and install needs are unknown. |
| **Mercer \| Mettl** | Hiring focus. India, EU or China storage by contract. | API is sales-gated. |
| **Constructor Proctor** | Has a no-install iframe mode. | Chrome 87+ only, and its marketing mentions an extension. |

**Do not fit (they need an extension or installed browser):** Honorlock (confirmed by its npm `integration-sdk-js`), Proctorio, ProctorU/Meazure (Guardian Browser), Respondus (LockDown Browser).

**SMOWL** sells only annual 5,000-session contracts ($7,500 to $25,000 a year).

**No vendor showed WCAG 2.2 AA evidence.** Ask each for a VPAT/ACR and a DPA.

## 5. Privacy, fairness and accessibility rules

**Consent and notice**
- Use the lowest level that meets the need. Staff pick Off, Browser or Camera per test and record a reason.
- Show a standalone, plain notice before the test, in English and Indian languages. It covers what is captured, why, who sees it, how long it is kept, and any processors (Cloudflare, plus Workers AI if used).
- Withdrawing consent must be as easy as giving it (DPDP s.6, GDPR).
- Offer a no-camera route so consent is really free.
- Under-18 candidates need verifiable parental consent under DPDP.

**Minimise data**
- Do face *detection* on the device only. No recognition, embeddings or face matching.
- European cases (Bocconi fine, Thuringia court, EDPS on EPSO) show that biometric processing triggers GDPR Art. 9. Face detection alone did not, in the Amsterdam Proctorio case **(legal cases not re-verified)**.
- Turn off audio, emotion and age/gender features.

**Retention and security**
- Private R2, short-lived signed URLs, auto-delete media after 30 to 90 days (CodeSignal deletes in 15 days, a good benchmark).
- Staff role-based access, access logs, and a breach runbook.
- A DPIA (GDPR Art. 35) and DPAs with processors.
- DPDP Rules 2025: consent and notice duties are reported to start around May 2027 **(not re-verified; confirm with counsel)**. Design for them now.

**Never auto-fail**
- Every flag goes to a human. The candidate can see and contest the summary.
- Use neutral wording.
- Never flag on a single event. Use thresholds and durations.

**EU AI Act**
- AI that monitors students during tests is listed as high-risk. Obligations were reportedly moved to 2 Dec 2027 **(not re-verified)**.
- AI face or gaze flags likely bring us into scope for EU candidates.

**Fairness**
- Face models do worse with poor lighting, darker skin, glasses and cheap webcams.
- Run a camera and lighting check at the start.
- Add a "my camera can't see me well" option that turns off face flags without penalty.

**Accessibility (WCAG 2.2 AA)**
- Request fullscreen only from a click, and always allow recovery.
- Never block paste or keys in a way that breaks assistive technology.
- Log idle time, do not act on it (SC 2.2.1).
- Support extended time and breaks that pause monitoring.
- Announce warnings politely with `aria-live`, with no modal traps (SC 4.1.3).
- Camera errors must say what to do next (denied, not found, in use).
- The webcam preview must not hide the focused element (SC 2.4.11).
- Keep a visible, high-contrast "camera on" indicator.
- No room scans or ID scans.
- Screen readers, dictation and stimming must not raise gaze or keystroke flags.

## 6. Limits: what browser proctoring cannot stop

- A **second device** (phone or second laptop) out of camera view, or used only to read.
- **Another person** in the room, off camera, or speaking through earbuds.
- A **second monitor or a VM**. Multi-screen hints are unreliable, and we cannot force a whole-screen share.
- **Remote-control tools**, or a helper typing on the candidate's machine.
- **AI answers typed by hand**. Paste detection misses retyped text.
- **Spoofed browsers or extensions** that fake focus and visibility events. Anything that runs in the browser can be tampered with.
- **A phone in view.** Detection is weak (EfficientDet-Lite0 has about 26% COCO mAP **(unverified)**) and misses small or hidden phones.
- **Head pose is not gaze.** Looking down at notes and looking down to think look the same.
- **DevTools detection** gives both false alarms and misses.

Proctoring raises the effort needed to cheat and gives staff evidence to weigh. It does not prove cheating. The strongest protection is the test design itself: adaptive questions, large item pools, time per question and follow-up "explain your answer" probes from the AI examiner.
