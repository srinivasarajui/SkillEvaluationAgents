# Owner decisions log

Newest first. Each entry is a product decision made by the owner; docs/REQUIREMENTS.md and docs/ARCHITECTURE.md must reflect them.

## 2026-12-04

### Online proctoring (built in)
Owner asked for built-in online exam proctoring. The defaults below were chosen by Claude without asking, to keep the build moving; the owner can change any of them.
- **Level per test:** *Off*, *Browser* (signals from the browser only) or *Camera* (browser signals plus webcam snapshots). Defaults: hiring tests *Browser*, internal tests *Off*. Admins can override per invitation (for example, as an accessibility accommodation).
- **Browser signals:** the tab or window lost focus (count and duration), full screen exited, copy, paste and right-click, the test opened in a second tab or device, IP or user-agent change mid-test, and long idle periods. Signals are recorded, not blocked; full screen is requested, not forced.
- **Camera:** taken only after explicit consent on the intro screen. Snapshots at random intervals and when a signal fires, low resolution, stored privately (R2), visible only to staff with the `proctoring.view` permission, deleted after 90 days. If the camera is refused or lost on a *Camera* test, the test continues and this is flagged.
- **Never automatic:** proctoring never ends a test or changes a score. It produces an **integrity summary** (low / medium / high concern, with a timeline of events and snapshots) on the session for a person to review; staff can mark it reviewed with a note.
- **Calm for the test taker:** the intro states plainly what is recorded and why. During the test there are no warnings, alarms or countdown threats; a quiet indicator shows that proctoring is on.
- **Later:** face-presence checks, screen recording and live human proctors.

### Ending a test early, walking away, retakes
- **Ending early ("End test" clicked before the test is complete):** no score is given. The session is recorded as *ended early*, with the question it was ended at, the time used and the answers given. No 0–10 score, level or report score is produced or shown to anyone as a result; staff see the record and the answers.
- **Walking away (the page was closed or idle and the time ran out):** the score is computed and stored internally for staff, marked *left without finishing*, and is **not shown to the test taker**. A test taker who was still active when time ran out finishes normally (time up) and is scored as usual.
- **After ending early:** the admin decides. The record stays; an admin can send a fresh invitation, and questions the person has already seen are not repeated.

### Question scope and the question bank
- **Scope discipline:** never assume knowledge outside the stated scope. Questions, follow-ups, rubrics and reports use only the technologies, frameworks, libraries and concepts the scope names, plus the core built-ins of a named technology. "React state management" means useState, useReducer, lifting state up and Context, not Zustand or Redux unless named. (A prompt-level fix shipped in commit 862f80e; code-level enforcement is in the architecture.)
- **Scope model:** per topic, sub-topic and test, admins list technologies, frameworks and libraries (optional versions), topics and concepts, and exclusions. A test inherits and can narrow its topics' scope.
- **Generator and maintainer redesign:** one generation run covers several difficulty levels (a spread), types and sub-topics, for a whole test, a topic or a type. A Bank Steward agent maintains the bank (coverage gaps, relabelling from observed difficulty, retiring over-exposed or duplicate or out-of-scope questions) through proposals the admin approves.
- **Agents for staff:** a Question Author agent asks a few clarifying questions, then generates; a Test Builder agent collects the details and creates the draft test.

### Adaptivity and repeats
- **First question is random**; after each answer a Calibrator agent chooses harder or easier **within guardrails** (bounded steps, occasional deliberate surprises, every choice validated and logged). The 0–10 score comes only from the measured ability estimate.
- **Repeats (soft limits):** a person never sees the same question twice; within their **cohort** (named drive chosen at invite) and **team** (employees), over a **rolling 90 days**, the least-exposed questions are preferred; tests never stall.

### Platform and accounts
- **Agent framework:** Cloudflare Agents SDK with Workflows.
- **Staff sign-in:** Better Auth, username + password and Google/Microsoft SSO, invite-only, seeded users.
- **Roles:** permission-based, admins create roles; built-in Admin role has every permission.
- **Test takers:** employees get accounts by default, external candidates a private link (convertible to an account); the admin chooses per invite.
- **Voice:** later phase. **AG-UI:** for streaming agent screens.
- **Name and design:** product "Ardhamaindha?" by Vasista; Impeccable "Muggulu dot grid" direction; laptop-first; admin home is an activity dashboard; avoid exam-hall stress and a generic SaaS look.
