# Ardhamaindha? by Vasista

Adaptive technical evaluations conducted by AI agents, running entirely on Cloudflare. ("Ardhamaindha?" is Telugu for "Got it?")

You choose the technologies, topics and sub-topics. The agents run a timed, adaptive test:
- They pick each question at the right difficulty.
- They ask interview-style "why" follow-ups.
- They grade written and coding answers.

Each person gets a **0–10 score per topic and overall**, plus a **detailed assessment report**.

The full requirements are in [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md). To try this build step by step (seeded users, the fake-AI answer table, every feature with expected results), follow [`docs/LOCAL_TESTING.md`](docs/LOCAL_TESTING.md).

**In this build:**
- **Staff assistants** (Cloudflare Agents SDK): the **Test Builder** collects the details and creates a *draft* test; the **Question Author** asks a few clarifying questions and starts a bank build. Every write needs the person's approval.
- **Bank builds** over several difficulty levels in one run (Workflows), bulk review of drafts, a coverage matrix, and a **Bank Steward** that proposes relabels, retirements, merges and gap fills for staff to approve.
- **Scope chips** per topic, sub-topic and test (technologies with versions, concepts, exclusions), enforced in generation, selection, grading and reports.
- **Adaptivity:** a random first question, then harder or easier within guardrails, occasional surprises, every choice logged. **Exposure control:** a person never sees a question twice; cohorts and teams spread questions over 90 days.
- **Ending:** *End test* gives no score; walking away until time runs out gives a score for staff only.
- **Proctoring** per test or per person: Off, Browser (tab, window, full screen, clipboard, second tab or device) or Camera (on-device face count, consented snapshots in R2, deleted after 90 days). It never blocks and never changes the score; staff see an integrity summary and timeline.

## How it works

| Piece | Cloudflare product |
|-------|--------------------|
| API, staff console, My tests and the test page | One Worker: Hono API (`src/`) + React app (`web/`) served as static assets |
| Data: topics, question bank, tests, sessions, results | D1 |
| AI agents (Question Generator, Grader/Interviewer, Report Writer) | Workers AI by default; other providers through AI Gateway |
| Post-session grading and report, with retries | Workflows |
| Closing sessions whose time ran out | Cron Triggers |
| Staff and test-taker accounts, sign-in, roles | Better Auth on D1 (username + password, optional Google / Microsoft SSO) |

**The adaptive engine** (`src/engine/`):
- Picks the next topic by weight, the least-covered sub-topic, and a rotating question type.
- Sets the difficulty from a per-topic ability estimate, using a partial-credit Rasch model.
- Converts that ability estimate to the 0–10 score, shown with a ± error.

**Question types:** single- and multi-answer MCQ, written answers, coding, matching and ordering.
- MCQ, matching and ordering are graded automatically.
- Written answers, code and follow-ups are graded by the Grader agent against a rubric.

**Where questions come from:** in the default `hybrid` mode the engine uses the question bank first. If the bank has no unused question for the target, the generator writes one on the spot and adds it to the bank.

## Sign-in, users and roles

Accounts are **invite-only**. Nobody can sign themselves up, by password or by SSO.

**Two kinds of account:**
- **Staff** sign in to the admin console. What they can do comes from their **roles**.
- **Participants** are test takers with an account (employees by default). They only see their own tests ("My tests") and can never call staff APIs.

**Signing in** (Better Auth, mounted at `/api/auth/*`):
- Username + password: `POST /api/auth/sign-in/username` (email + password works too: `/api/auth/sign-in/email`).
- Google and Microsoft SSO, when their client id and secret are set. SSO signs in an existing account with the same email, or completes a pending invitation for exactly that email. Any other email is refused.
- Sessions are HttpOnly, Secure, SameSite=Lax cookies. Cookie-authenticated writes must come from the app's own origin (CSRF check).

**Roles** are sets of permissions from a fixed catalog (`src/auth/permissions.ts`):

| Permission | Allows |
|------------|--------|
| `dashboard.view` | the dashboard and AI model settings |
| `topics.manage` | topics and sub-topics |
| `questions.manage` | the question bank |
| `tests.manage` / `tests.publish` | editing draft tests / publishing and archiving |
| `invitations.manage` | inviting test takers, revoking, giving them accounts |
| `sessions.view` / `sessions.review` | reading results / overriding scores and re-evaluating |
| `users.manage` / `roles.manage` | staff users / roles |
| `questions.review` | approving or rejecting draft questions and Bank Steward proposals |
| `agents.use` | the Test Builder and Question Author assistants (each also needs `tests.manage` / `questions.manage`) |
| `cohorts.manage` | cohorts and teams |
| `proctoring.view` | integrity summaries, timelines and snapshots |

- The built-in **Admin** role has every permission and can't be edited or deleted.
- Users can hold several roles. Nobody can grant a permission they don't hold themselves.
- The last active Admin can't be demoted, suspended or deleted.
- `ADMIN_API_KEY` (bearer) still works as a break-glass and automation key with every permission.

**Invitations:**
- **Staff:** `POST /api/admin/invitations` with `kind: "staff"` and `role_ids`.
- **Test takers:** when inviting someone to a test, choose `delivery`:
  - `"link"` (default for candidates): today's private link.
  - `"account"` (default for employees): the test shows up under My tests; an account invitation is sent if the person has none.
- A link-only person can be converted to an account later: `POST /api/admin/people/:id/account`. From their own link they can also ask for one: `POST /api/session/:token/account`.
- The invitee accepts at `POST /api/invitations/:token/accept` (choose a username and password), or with SSO.
- Invitations last 7 days (`INVITE_TTL_DAYS`) and work once. The API always returns the link so the admin can copy it.

**Email:** Resend when `RESEND_API_KEY` and `MAIL_FROM` are set; otherwise the Cloudflare Email Service binding `EMAIL` if configured; otherwise, in local development only (a `localhost` origin, or `MAIL_CONSOLE=on`), each email with its link is printed to the Worker console. A deployed app with no email provider sends nothing and logs no links (password-reset and invitation links are secrets); invitation links are still shown to the admin in the console to copy.

**Participant API:** `GET /api/me` (who am I, kind, permissions), `GET /api/me/sessions` (my tests, each with a start/continue link), `GET /api/me/sessions/:id/report` (as the test's report visibility allows).

The React app calls the API with typed requests: `hc<AppType>()` from `hono/client`, with `AppType` exported from `src/index.ts`.

## The web app

Served by the same Worker as the API (same origin, so cookies and the CSRF check just work).

| Path | Who | What |
|------|-----|------|
| `/login` | everyone | Username or email + password. Google / Microsoft buttons appear only when the server has them configured (`GET /api/sign-in-options`). |
| `/accept-invite#<token>` | invitees | Choose a username and password (or use SSO) to accept an account invitation. |
| `/take#<token>` | test takers | Intro, the timed test (every question type, keyboard operable), follow-ups, then the report as the test's visibility allows, and an optional "create an account". |
| `/me` | participants | My tests: upcoming, in progress, finished, with report links. |
| `/admin` | staff | Dashboard, tests, question bank, topics, test takers, sessions (scores, overrides, re-evaluate, integrity), users and roles. Navigation and actions show only what the user's permissions allow. |

`/take/<token>` and `/accept-invite/<token>` work too, and older `/take.html#<token>`, `/admin.html` and `/my-tests` links are redirected. Tokens stay in the URL fragment, so they never reach server logs.

**Stack:** Vite 8 with `@cloudflare/vite-plugin` (one Worker; `/api/*` runs the Worker first, everything else is the single-page app), React 19, TanStack Router (file routes in `web/routes/`) and TanStack Query, shadcn/ui components on Radix with Tailwind CSS v4 and lucide icons, react-hook-form + zod 4.

**Design tokens:** every colour, radius, font and spacing value is a CSS variable in [`web/styles/theme.css`](web/styles/theme.css), with light and dark values. Components use only these tokens. The app targets WCAG 2.2 AA; the timer stays calm (no red, no flashing) and announces 10, 5 and 1 minutes left politely to screen readers.

## AI models: the adapter

Every agent calls one interface (`src/llm/`). The model is set per agent as `provider:model`:

| Variable | Used by | Default |
|----------|---------|---------|
| `LLM_DEFAULT` | all agents | `workers-ai:@cf/openai/gpt-oss-120b` |
| `LLM_GENERATOR` / `LLM_GRADER` / `LLM_REPORTER` | one agent | falls back to `LLM_DEFAULT` |
| `LLM_CALIBRATOR` / `LLM_SCOPE_JUDGE` / `LLM_STEWARD` / `LLM_STAFF` | the Calibrator, Scope Judge, Bank Steward, staff assistants | falls back to `LLM_DEFAULT` |

| Provider | Description |
|----------|-------------|
| `workers-ai` | Cloudflare Workers AI (default). Routed through AI Gateway when `AI_GATEWAY_ID` is set. |
| `anthropic` | Claude through AI Gateway, e.g. `anthropic:claude-opus-5-5`. Needs `AI_GATEWAY_ID`. |
| `gateway-compat` | Any other provider through AI Gateway's OpenAI-compatible endpoint, e.g. `gateway-compat:openai/gpt-5.2`. |
| `mock` | Deterministic fake agents for offline development and tests (`mock:mock`). |

Authentication for `anthropic` comes in three forms:
- **Key stored in the gateway, or Unified Billing:** set no key in the Worker.
- **Bring your own key:** set the `ANTHROPIC_API_KEY` secret.
- **Authenticated gateway:** set the `AI_GATEWAY_TOKEN` secret, in addition to either of the above.

Example: use Claude to grade and Workers AI for everything else:

```jsonc
"vars": { "LLM_DEFAULT": "workers-ai:@cf/openai/gpt-oss-120b", "LLM_GRADER": "anthropic:claude-opus-5-5", "AI_GATEWAY_ID": "skill-eval" }
```

## Run locally

```bash
npm install
```

```bash
cp .dev.vars.example .dev.vars
```

Then edit `.dev.vars`: set `BETTER_AUTH_SECRET` (any long random string) and `ADMIN_API_KEY`. Node 22.12 or newer is required (`.nvmrc`).

```bash
npm run db:migrate:local
```

Create the local users and a sample test (usernames and passwords are in [`docs/LOCAL_TESTING.md`](docs/LOCAL_TESTING.md)):

```bash
npm run db:seed:local
```

To run offline (no Cloudflare login needed): no remote bindings, the mock agents, emails printed to the terminal, and a local-only auth secret if `.dev.vars` has none:

```bash
npm run dev:offline
```

To use real Workers AI instead (needs `wrangler login`):

```bash
npm run dev
```

Then open `http://localhost:8787/login` and sign in as `admin` / `ardhamaindha-admin`. Create and publish a test, invite someone, and open the private link (`/take#<token>`) in a private window. Every invitation shows its link to copy, so no email setup is needed.

Run the scheduled job (closes timed-out sessions, expires invitations) on demand while `vite dev` runs:

```bash
curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=*/5+*+*+*+*"
```

| Script | Does |
|--------|------|
| `npm run dev` | Vite dev server with the Worker and hot reload, port 8787 (`PORT` to change) |
| `npm run dev:offline` | The same, offline (`CF_OFFLINE=1`) |
| `npm run build` | Production build of the Worker and the app into `dist/` |
| `npm run preview` | Serve the production build locally (`CF_OFFLINE=1 npm run preview` without a Cloudflare login) |
| `npm run deploy` | `vite build && wrangler deploy` |
| `npm run typecheck` | Worker, tests, web app and tooling (TypeScript project references) |
| `npm test` | Vitest: Worker tests (in the Workers runtime) and web component tests (jsdom) |
| `npm run test:e2e` | Playwright smoke and accessibility tests (below) |

## Tests

```bash
npm test
```

```bash
npm run typecheck
```

`npm test` runs two Vitest projects. The **worker** tests run inside the Workers runtime (Miniflare) with D1, Workflows and the mock agents. They cover:
- The engine: auto-grading, shuffling, the ability estimate and question selection
- The model adapter, plus Workers AI and AI Gateway request shapes
- End-to-end flows: adaptive difficulty, follow-ups, reports, overrides and access control
- Accounts: sign-in, invite-only rules (no sign-up, SSO refusal), invitations (accept, expiry, reuse), CSRF, the admin key
- Roles and permissions: every staff route per permission, role CRUD, no escalation, the last-Admin guard
- Participants: account vs link delivery, My tests, report visibility, link-to-account conversion
- The typed client (`hc<AppType>`), and the API additions the web app uses (sign-in options, the dashboard)

The **web** tests (jsdom + Testing Library) cover the answer inputs (keyboard ordering, matching, the code editor's Tab handling), the timer announcements, answer payloads, formatting, safe redirects, the Markdown renderer and permission-based navigation.

**Browser tests** (Playwright + axe-core):

```bash
npm run test:e2e
```

This starts `vite dev` in offline E2E mode on port 8791 with a fresh, seeded database in `.wrangler/e2e`, then:
- Smoke: the seeded admin signs in, creates and publishes a test, invites a link-only candidate; the candidate takes it in a second browser context; the admin opens the evaluated result.
- Owner journeys (`e2e/journeys.spec.ts`): Test Builder draft with scope chips and proctoring; Question Author multi-level build, bulk approval and coverage; consent, adaptive difficulty and End test with no score; walked-away time-up; retakes without repeats; integrity events after tab switches; a reviewer kept out of the bank, assistants and proctoring.
- WCAG 2.2 AA checks (axe) on `/login`, `/take`, `/admin` (light and dark), every staff page (including Bank builds, Cohorts and teams and the Assistants), `/me`, and the pages visited in the journeys; plus a phone-width layout check.

It uses the installed Google Chrome. To use Playwright's Chromium instead: `npx playwright install chromium`, then `PW_CHANNEL=chromium npm run test:e2e`.

## Deploy

```bash
npx wrangler d1 create skill-eval-db
```

Paste the printed `database_id` into `wrangler.jsonc`, then:

```bash
npm run db:migrate:remote
```

```bash
npx wrangler secret put BETTER_AUTH_SECRET
```

Optionally, a break-glass / automation key:

```bash
npx wrangler secret put ADMIN_API_KEY
```

Set `AUTH_BASE_URL` in `wrangler.jsonc` to the app's public origin, then build and deploy the Worker with the app:

```bash
npm run deploy
```

Create the first Admin. The credentials come from environment variables and are never stored in the repo:

```bash
SEED_ADMIN_EMAIL=you@your-company.com SEED_ADMIN_USERNAME=you SEED_ADMIN_PASSWORD='a long password' npm run db:seed:remote
```

Optional settings:

| Setting | How | Purpose |
|---------|-----|---------|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | secrets | "Sign in with Google". Redirect URI: `<AUTH_BASE_URL>/api/auth/callback/google` |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | secrets | "Sign in with Microsoft". Redirect URI: `<AUTH_BASE_URL>/api/auth/callback/microsoft`. Set `MICROSOFT_TENANT_ID` to your tenant to allow only your organisation |
| `RESEND_API_KEY` + `MAIL_FROM` | secret + var | Send invitation emails through Resend |
| `send_email` binding `EMAIL` + `MAIL_FROM` | wrangler.jsonc | Send through Cloudflare Email Service (Workers Paid, onboarded domain) |
| `MAIL_CONSOLE` | var | `on` prints emails (with their links) to the Worker console when no provider is set; `off` never does. Unset: only for `localhost`. Leave it unset in production: without an email provider, password reset by email is unavailable |
| `TRUSTED_ORIGINS` | var | Other origins allowed to call the API with cookies (not needed for the bundled app) |
| AI Gateway | `AI_GATEWAY_ID` + provider secrets above | Other model providers |

Password sign-in hashes with scrypt, which takes about 90 ms of CPU: that needs the Workers Paid plan (the Free plan allows 10 ms). Without Paid, use SSO only.

## Project layout

```
src/
  index.ts              Worker entry: routes, error handling, cron
  routes/admin.ts       Staff API (topics, bank, tests, invitations, sessions, overrides, dashboard)
  routes/access.ts      Staff API: users, roles, account invitations, people
  routes/me.ts          Signed-in user: /api/me, My tests, own reports
  routes/invitations.ts Public account-invitation accept
  routes/session.ts     Test-taker API (token-scoped)
  auth/                 Better Auth setup, permission catalog, invite-only rules, auth middleware
  lib/mailer.ts         Email: Resend, Email Service binding, or console
  services/session.ts   Session runtime: next item, answering, follow-ups, ending
  services/results.ts   0–10 scores, coverage, report generation
  engine/               Adaptive engine: selection, ability estimate, auto-grading, shuffling
  agents/               Question Generator, Grader/Interviewer, Report Writer
  llm/                  Model adapter and providers
  workflows/            EvaluationWorkflow (post-session)
migrations/             D1 schema
scripts/seed.mjs        Seed users (db:seed:local / db:seed:remote)
scripts/e2e-server.mjs  Fresh database + dev server for the Playwright tests
web/
  main.tsx              App entry: router, query client
  routes/               File routes (TanStack Router); routeTree.gen.ts is generated
  features/             Bigger screens: take/ (test taker), questions/, tests/, accept-invite
  components/ui/        shadcn/ui components
  components/           App components: shell, states, report view, score bar, copy field
  lib/                  Typed API client, queries, auth, formatting, guards
  styles/theme.css      Design tokens (light and dark)
test/                   Worker tests (Vitest)
e2e/                    Playwright smoke and accessibility tests
index.html, vite.config.ts, tsconfig.*.json
```
