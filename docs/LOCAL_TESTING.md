# Owner testing guide (local, offline)

A hands-on script for this build. You try the app as an **admin**, a **reviewer** and a **test taker**, with the offline fake AI (`mock:mock`), so every answer and every assistant reply is predictable. Each step says what to do and what you should see (✅).

What is new in this build, and where to test it:

| Feature | Section |
|---|---|
| Test Builder assistant (chat that drafts a test) | [2](#2-test-builder-assistant) |
| Scope chips on topics and tests | [3](#3-scope-chips) |
| Question Author assistant, bank builds over several levels, bulk review, coverage matrix, Bank Steward | [4](#4-question-author-and-the-bank) |
| Proctoring levels (Off, Browser, Camera), consent screen, integrity panel | [5](#5-taking-a-test-with-proctoring), [9](#9-integrity-review) |
| Random first question, adaptive difficulty, surprises, calibration log | [6](#6-adaptive-difficulty-and-the-calibration-log) |
| End test = no score; walked away = score for staff only | [7](#7-ending-early-and-walking-away) |
| Retakes never repeat a question; cohorts, teams and exposure | [8](#8-retakes-cohorts-teams-and-exposure) |
| New permissions (`questions.review`, `agents.use`, `cohorts.manage`, `proctoring.view`) | [10](#10-permissions) |

## 0. Setup

Node 22.12 or newer. `.dev.vars` should contain:

```
ADMIN_API_KEY=my-local-key
BETTER_AUTH_SECRET=any-long-random-string-for-local-dev
```

(`npm run dev:offline` also works without `BETTER_AUTH_SECRET`; it falls back to a local-only value.)

Install, reset the local database (this deletes all local data), apply the schema and create the seeded users:

```bash
npm install
```

```bash
rm -rf .wrangler/state/v3/d1
```

```bash
npm run db:migrate:local
```

```bash
npm run db:seed:local
```

Start the app offline (fake AI, no Cloudflare login):

```bash
npm run dev:offline
```

Open `http://localhost:8787/login`. Staff land on the console (`/admin`), participants on My tests (`/me`). Use a **private/incognito window for the test taker**, so the two roles never share cookies. Emails are not sent locally: each one is printed in the terminal running the app, and every invitation also shows its link on screen to copy.

Run the scheduled job (closes timed-out sessions, expires invitations) without waiting:

```bash
curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=*/5+*+*+*+*"
```

The weekly job (Bank Steward check, 90-day proctoring purge):

```bash
curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=41+2+*+*+1"
```

## 1. Seeded users and data

| Who | Username | Password | Can do |
|---|---|---|---|
| Ada Admin | `admin` | `ardhamaindha-admin` | Everything (built-in **Admin** role, all permissions including the new ones) |
| Ravi Reviewer | `reviewer` | `ardhamaindha-reviewer` | Custom **Reviewer** role: `dashboard.view`, `sessions.view`, `sessions.review` only. No bank, no assistants, no proctoring details. |
| Asha Employee | `asha` | `ardhamaindha-asha` | Participant: sees only her own tests |

The seed also creates:
- Topics **JavaScript** (scope: JavaScript ES2022, TypeScript left out) and **SQL** (scope: SQL, PostgreSQL and MySQL left out).
- The cohort **Sample campus drive** and the team **Platform team** (Asha is in it).
- A published internal test **Sample: JavaScript and SQL basics** (10 minutes, 6 questions, **Browser** proctoring) with an invitation for Asha. The seed prints Asha's private link (`/take#…`); it stays the same across seeds.

Running the seed again leaves existing data alone. For a remote database, `npm run db:seed:remote` creates one Admin from `SEED_ADMIN_EMAIL`, `SEED_ADMIN_USERNAME` and `SEED_ADMIN_PASSWORD` (12+ characters), and nothing else.

## How the fake AI answers (so you can steer results)

Every generated question (live, from a bank build, or from the Question Author) has fixed right answers:

| Question type | Right answer |
|---|---|
| Single choice | **"Right answer"** |
| Multiple answers | **"Right 1"** and **"Right 2"** only |
| Matching | Alpha → **First**, Beta → **Second**, Gamma → **Third** |
| Ordering | **Step one, Step two, Step three, Step four** |
| Written answer | full marks if it contains: *Because of tradeoffs between performance and maintainability.* |
| Coding | full marks for `def sum_list(xs):` / `    return sum(xs)` |

- Written, coding and follow-up answers are scored by keyword overlap. Below full marks triggers a "why" follow-up when follow-ups are on.
- Bank-build drafts start with a tag like `[JavaScript · L3 · a1b2]`, so you can see the planned level of each draft.
- The **assistants** follow a fixed script: they ask one question at a time, accept `key: value` lines at any point (`duration: 30`, `proctoring: camera`, `surprise: 10%`, `exclude: jQuery`), show a summary, then ask for your approval. Their exact questions are in sections 2 and 4.
- The **Scope Judge** fails closed: a name the scope does not know, or an excluded name in the text, marks a question out of scope.
- The **Calibrator** agent is off by default (`AGENT_RUNTIME=off`); the engine chooses each next question. With it on, the mock agrees with the engine.

## 2. Test Builder assistant

1. Sign in as `admin`. **Tests → Ask the assistant** (or **Assistants** in the menu). ✅ The **Test Builder** tab is open, with a short intro and example prompts.
2. Type `Hi`. ✅ "What should the test be called?"
3. `Frontend basics` → ✅ "Is it for hiring or for internal learning?"
4. `internal` → ✅ "Which topics should it cover? …"
5. `JavaScript` → ✅ "What is in scope? …"
6. `concepts: closures, promises; exclude: jQuery` → ✅ a list of the other settings, ending "Reply "ok" to keep them, or change any line".
7. Change several lines in one message (Shift+Enter for a new line):
   ```
   proctoring: browser
   duration: 15
   surprise: 10%
   ```
   ✅ A summary of the whole draft, and an approval card **Create this draft test?** with the title, purpose, topics, time and proctoring. The message box is disabled until you decide.
8. Choose **Change**. ✅ "No problem. What would you like to change?" Nothing is created. Type `max questions: 6`. ✅ A new card.
9. **Approve**. ✅ "Draft test created" with **Open the draft test**. Nothing is ever published by the assistant.
10. Open it. ✅ Status *Draft*. **Setup** shows *Proctoring: Browser* and *Surprise questions: Up to 10% of questions*. The **Scope** card shows the chips inherited *From JavaScript* and the test's own *Leave out: jQuery*.
11. **Publish** and confirm, then invite someone (*Candidate*, *Private link only*). ✅ The private link appears once, with a Copy button.

Try also: an invalid value (`duration: 900`) ✅ a short hint and the same question again; a topic that does not exist ✅ the card fails with a plain reason and nothing is created.

## 3. Scope chips

1. **Topics** → the tag icon **Scope of JavaScript**. ✅ A dialog with the chips (JavaScript ES2022 included, TypeScript left out) and a live preview "What questions may use".
2. Add a chip: type `React`, pick it from the suggestions, set **Chip type** *Include*, save. Add `Zustand` as *Leave out*. ✅ The preview lists React's built-ins (hooks, Context) and not Zustand.
3. Add a sub-topic `State management` under a `React` topic and give it no chips. ✅ It inherits the parent's scope.
4. On a **draft test**, the **Scope** card: **Leave out** an inherited chip, or pin a version, then **Save scope**. ✅ The test can only narrow: trying to include something its topics don't include shows an error naming it. After publishing, the card says the scope is frozen.
5. **Question bank → Re-check scope** (with a topic filter). ✅ A summary such as "12 checked, 11 in scope, 1 out of scope."; out-of-scope questions get a badge.
6. Golden case: questions about "React state management" must not use Zustand or Redux unless named (covered by `test/scope.test.ts`).

## 4. Question Author and the bank

**Question Author**

1. **Assistants → Question Author**. Type `Please make some questions`. ✅ "Which topic should the questions cover? …"
2. `JavaScript` → ✅ "What is in scope? …"
3. `none` → ✅ "Which difficulty levels, from 1 (fundamentals) to 5 (expert)? …"
4. `1-3` → ✅ "Which question types, and how many questions in total? …"
5. `single choice, 6 questions` → ✅ a build plan table (sub-topic × type × level × count) and a card **Start this question build?** showing *Difficulty: levels 1, 2, 3*.
6. **Approve**. ✅ "Build started" with a progress bar that fills, then "Done: 6 draft questions ready for review."

**Bank builds** (menu **Bank builds**)

7. **Builds** tab. ✅ The build with its progress and **Review drafts**. **New build** opens a dialog for a whole test, a topic, a sub-topic or a type, with a level range, counts per level, *balanced*, or *fill gaps*, and a preview of the plan.
8. **Coverage** tab, **Show coverage for** *JavaScript*. ✅ A matrix of sub-topic × level 1–5: active/target per cell, "+N draft" for drafts waiting, and **Fill N** buttons for gaps. The line above it reads like "0 active and 6 draft questions against … wanted".
9. **Drafts** tab, filter **Topic** *JavaScript*. ✅ The drafts at several levels, each with checks (*Checks passed*, near-duplicate, out of scope) and a suggested level where the blind solve disagrees. Click a prompt to edit it.
10. Tick **Select all shown**, then **Approve**. ✅ "Nothing to review here". Also try **Reject**, **Accept suggested level**, **Set level… → Apply** and **Approve all passing**.
11. Back to **Coverage**. ✅ The approved questions now count as active: "6 active and 0 draft …".
12. **Steward** tab → **Check the bank now**. ✅ Proposals (relabel from observed difficulty, retire over-exposed, merge duplicates, out of scope, fill gaps) with the reason, each waiting for **Approve** or **Reject**. Nothing changes until someone approves. Relabel proposals need real usage (15+ answers per question), so a fresh bank mostly shows gap and duplicate proposals; create two nearly identical questions to see a duplicate one.

## 5. Taking a test with proctoring

1. Open Asha's link (printed by the seed) in the private window. ✅ "Hello Asha Employee", the topics, time and question types, and **Proctoring in your browser**: what is recorded, why, what is never done (nothing is blocked; it never changes the score).
2. ✅ **Start the assessment** is disabled until you tick *I have read how this test is proctored and I agree*.
3. Start. ✅ Question 1 with a calm timer, the muggu progress strip and a small *Proctoring on* indicator. A **Full screen** button is offered, never forced.
4. Switch to another tab for a few seconds and back; copy some text; open the same link in a second tab. ✅ Nothing is blocked or shown as a warning; the test simply continues.
5. **Camera level**: make a test with *Proctoring: Camera* (test form, or `proctoring: camera` in the Test Builder). ✅ The intro adds a **Camera check** with a preview and a lighting hint, *My camera can't see me well … Turn off face checks*, and *Continue without the camera* (recorded neutrally, the test goes on). Snapshots are small, random (every 1–5 minutes) or on a signal, and stored in the local R2 bucket.
6. **Per-person override**: on the test page, the invite form has **Proctoring for this person** with a required reason (for example an accommodation).

## 6. Adaptive difficulty and the calibration log

1. Create a test (*Starting difficulty* 2, max questions 8) and answer everything **correctly** (table above). ✅ The difficulty rises; you see it later on the staff side.
2. Answer everything **wrong** in another session. ✅ It drops, and the final score is clearly lower.
3. Staff: open the session → **More about this session → How questions were chosen**. ✅ One row per question: *random first question* for #1, then "engine suggested L… · target L… · served L…", the tier it was served from and the reason. Surprises (only from the 5th question, never two in a row, at most the test's rate, max 20%) are marked *Easier surprise* / *Harder surprise*. Set *Occasional surprises* to 0 to switch them off.

## 7. Ending early and walking away

**End test (no score)**

1. As a taker, answer two or three questions, then **End test**. ✅ A dialog: "End the test now? If you end now, there will be no score for this test. Your answers so far are kept and shared with the team. You can't continue afterwards." with **Keep going** and **End test without a score**.
2. Confirm. ✅ "Thank you. You ended the test. Because the test was ended early, there is no score." Reloading the link shows the same; no score or report, ever.
3. Staff: the session. ✅ Status *Ended early*, a note "The person chose End test at question N after X minutes. There is no score for this session.", **Scores** says "No score. The test was ended early…", and every answer is listed.

**Walked away (score for staff only)**

4. Start a 5-minute test, answer one question, close the window and wait 6 minutes (or see the shortcut below). Run the scheduled job (section 0). ✅ The session closes as *Left without finishing* and is evaluated.
5. Open the link again. ✅ "Time is up. Thank you." and "The evaluation team will share the results with you." No score, even on an internal test with the full report on.
6. Staff: the session. ✅ "Left without finishing: Time ran out after the person had stopped responding… The score below is for staff only; the person was not shown it." with the 0–10 score.
7. **Active time-up**: stay on the page until time runs out. ✅ "Time is up. Thank you." and, as the test's report setting allows, the score and report.

Shortcut for step 4 (make a session look abandoned and overdue; replace the id, shown in the session page URL):

```bash
npx wrangler d1 execute skill-eval-db --local --command "UPDATE sessions SET deadline_at = datetime('now','-1 minute') || 'Z', last_activity_at = datetime('now','-11 minutes') || 'Z' WHERE id = 'ss_…'"
```

## 8. Retakes, cohorts, teams and exposure

1. After a session ends (for example ended early), invite **the same email** to the same test again. ✅ A fresh link; the old record stays.
2. Take it. ✅ No question from the first attempt appears again (a person never sees the same question twice). When no unseen question is left at the target, the engine widens to nearby levels or other types; a *Hybrid* test then writes a new question, and a *Bank only* test ends normally instead of repeating one.
3. **Cohorts and teams** (menu): create a cohort (a hiring drive) and a team. When inviting, choose **Cohort** and **Team**. ✅ Within a cohort or team the least-exposed questions are preferred over a rolling 90 days.
4. Staff: session → **Exposure** tab. ✅ For each served question, how often it was seen in the window by everyone, this cohort and this team, and whether it is over the soft cap.

## 9. Integrity review

1. Open the session from section 5 (Asha's) as `admin`. ✅ **More about this session → Integrity**: a concern level (*Low concern*, *Medium concern*, *High concern*; one event alone never raises it), *Proctoring: Browser*, plain summary lines (for example "Left the test tab or window 2 times, 4 s in total."), and **Timeline (N)** with each event (*Agreed to the proctoring notice*, *Left the test tab*, *Copied*, *Test open in another tab*, …).
2. Camera sessions also show **Snapshots** (short-lived links, deleted after 90 days).
3. Add a note and **Mark as reviewed**. ✅ A *Reviewed* badge; **Reopen** undoes it.
4. Events sent by the page in its last seconds (it sends what it queued as the test ends) are kept if they happened before the end.

## 10. Permissions

| # | Do this | You should see |
|---|---|---|
| 10.1 | Sign in as `reviewer` | Menu: Dashboard, Tests, Test takers only. No Question bank, Bank builds, Topics, Assistants, Cohorts, Users or Roles. |
| 10.2 | As `reviewer`, open `/admin/bank` and `/admin/agents` | "You don't have access to bank builds" / "…the assistants" |
| 10.3 | As `reviewer`, open a session | Scores and answers; no Integrity tab (needs `proctoring.view`) |
| 10.4 | **Roles → New role** | The catalog includes *Review generated questions*, *Use the assistants*, *Manage cohorts and teams*, *View proctoring* |
| 10.5 | A role with `agents.use` but not `tests.manage` | The Test Builder tab is disabled with "Needs Manage tests" |

The APIs refuse the same things (`403`), not just the pages.

## 11. Earlier scenarios (still worth a pass)

| # | Do this | You should see |
|---|---|---|
| 11.1 | Admin → **Tests → New test**, tick topics, set time, max questions, proctoring and surprises; **Create draft**, **Publish**, **Invite** | The private link once, with Copy |
| 11.2 | Answer a written question with `performance matters` | A "why … trade-off" follow-up, not numbered as a new question |
| 11.3 | A test with follow-ups **off** | No follow-ups |
| 11.4 | A *Hiring* test, finished normally | The taker sees no report (evaluator-only by default) |
| 11.5 | Revoke an invitation before it is used | The link shows "This invitation has been revoked" |
| 11.6 | Reload mid-test | Same question and remaining time |
| 11.7 | Session → **Override** a score, **Re-evaluate**, **Re-grade** | Tagged *human*; overrides kept on re-evaluation |
| 11.8 | A *Bank only* test whose sub-topic has no active questions, then **Publish** | Publishing is refused with a plain reason (the earlier bug is fixed) |
| 11.9 | Edit a published test | Not allowed; only drafts can be edited |
| 11.10 | Sign in as `asha`, finish the sample test | Her score and report under My tests |
| 11.11 | **Users → Invite staff** with the Reviewer role; accept in a private window | Choose a username and password; land on the console with Reviewer permissions |

API checks with `curl` (a cookie file plays the browser):

```bash
curl -s -c admin.jar -H 'Content-Type: application/json' -d '{"username":"admin","password":"ardhamaindha-admin"}' http://localhost:8787/api/auth/sign-in/username
```

```bash
curl -s -b admin.jar http://localhost:8787/api/me
```

✅ `kind: "staff"`, role *Admin*, every permission. Sign in as `reviewer` into `reviewer.jar` the same way: `GET /api/admin/bank/builds`, `GET /api/agents/modes` and `GET /api/proctoring/sessions/<id>` give `403`. Cookie-authenticated writes need JSON (`-H 'Content-Type: application/json'`); bodiless writes (`DELETE`, `POST …/publish`) need `-H 'Origin: http://localhost:8787'`.

Look inside the database:

```bash
npx wrangler d1 execute skill-eval-db --local --command "SELECT id, status, end_kind, score_visibility, overall_score FROM sessions"
```

```bash
npx wrangler d1 execute skill-eval-db --local --command "SELECT session_id, seq, source, served_difficulty, served_tier, surprise, reason FROM calibration_decisions ORDER BY session_id, seq"
```

## 12. Automated tests

```bash
npm run typecheck
```

```bash
npm test
```

Vitest, two projects:
- **worker** (Workers runtime, D1, Workflows, R2, mock AI): engine and Calibrator guardrails, session lifecycle (ended early, walked away, retake, never repeat, exposure caps), scope model (inheritance, narrowing, code check, judge, the React-state golden set), bank builds and the Steward, proctoring (ingest, lease, thresholds, permissions, purge), the staff assistants (scripted conversations, drafts only, permission gating), accounts and roles.
- **web** (jsdom): answer inputs, timer, proctoring hook and intro, integrity panel, scope chips, drafts panel, chat panel, session details, report view.

Browser tests on a throwaway database (`.wrangler/e2e`, port 8791), so your local data is untouched:

```bash
npm run test:e2e
```

- `e2e/journeys.spec.ts`, the owner journeys with the mock AI: (a) Test Builder draft with scope chips and Browser proctoring → publish → invite; (b) Question Author → multi-level build → bulk approve → coverage; (c) consent → difficulty rises → End test → no score → staff record and calibration log; (d) walked away → taker sees no score, staff do; (e) retake never repeats; (f) integrity timeline after tab switches and a second tab; (g) a reviewer cannot reach the bank, assistants or proctoring.
- `e2e/smoke.spec.ts`, `e2e/agents.spec.ts`: the classic admin + taker path and the Test Builder.
- `e2e/a11y.spec.ts`: axe-core WCAG 2.2 AA on sign-in, the taker pages, the dashboard and every staff page (including Bank builds, Cohorts and teams, Assistants), light and dark, plus phone-width layout checks.

It uses the installed Google Chrome (`PW_CHANNEL=chromium` for Playwright's own Chromium).

## 13. Real Workers AI instead of the fake AI

1. Remove any `LLM_DEFAULT=mock:mock` from `.dev.vars`.
2. `npx wrangler login`.
3. `npm run dev` (not `dev:offline`).

Questions, grading, reports, the Scope Judge and both assistants now use Workers AI `@cf/openai/gpt-oss-120b` (this can cost money beyond the free allowance). The answer table above no longer applies, and the assistants word their questions freely but still need your approval for every write. Optional per-agent models: `LLM_GENERATOR`, `LLM_GRADER`, `LLM_REPORTER`, `LLM_CALIBRATOR`, `LLM_SCOPE_JUDGE`, `LLM_STEWARD`, `LLM_STAFF` (see README). To let the LLM Calibrator propose the next question (always inside guardrails, the engine as fallback), set `AGENT_RUNTIME=on`, or `agent_runtime: "on"` on one test through the API.

## 14. Known limitations and deferred items

Deferred on purpose (docs/IMPLEMENTATION_PLAN.md §6):
- **`SessionAgent` Durable Object runtime and shadow mode.** Sessions run on the proven Worker + D1 path, which implements the same rules.
- **AG-UI protocol.** The assistants use the Agents SDK chat (WebSocket) instead.
- **LLM second-opinion grading and a human gate** for grades: after the first owner test round.
- **Face landmarker (looking away), phone detection, screen sharing, live proctors, voice.** Camera proctoring counts faces only.

Known limitations of this build:
- Snapshots and face checks need a real camera; headless browsers and the e2e tests cover Browser level only.
- There is no "Retake" button: a retake is a fresh invitation to the same email (section 8).
- The LLM Calibrator has no switch in the test form; use `AGENT_RUNTIME` or the API.
- Assistant conversations are kept per user and mode; a new draft is added below the earlier ones.
- Bank Steward relabel proposals need real answer data, so they rarely appear on a fresh local database.
- The production build warns that one JavaScript chunk is over 500 kB (MediaPipe and the chat); it works, and splitting it is a later optimisation.

## Sign-in page video (optional)

The sign-in page can show the "Ardham avuthundaa?" clip next to the form. It is off until you set `LOGIN_VIDEO_URL`:
- a YouTube link (any form: `watch?v=`, `youtu.be/`, `shorts/`). The player loads only after a click, from `youtube-nocookie.com`;
- or a video file you are allowed to host: put it in `web/public/media/` and use `/media/<file>.mp4`, or any `https://` video URL.

`LOGIN_VIDEO_CAPTION` sets the text under it. Locally, add both to `.dev.vars`, or try it once with:

```bash
LOGIN_VIDEO_URL="https://youtu.be/<video-id>" npm run dev:offline
```

✅ On a laptop the video sits to the right of the sign-in card; on a phone it sits below it. Nothing plays until you press play.

Only use a clip you have the rights to show: the film's producers own it. Embedding the official upload through YouTube is the safest option.
