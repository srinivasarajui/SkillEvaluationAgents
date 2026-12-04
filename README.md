# Skill Evaluation Agents

Adaptive technical evaluations conducted by AI agents, running entirely on Cloudflare.

You choose the technologies, topics and sub-topics. The agents run a timed, adaptive test:
- They pick each question at the right difficulty.
- They ask interview-style "why" follow-ups.
- They grade written and coding answers.

Each person gets a **0–10 score per topic and overall**, plus a **detailed assessment report**.

The full requirements are in [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md).

## How it works

| Piece | Cloudflare product |
|-------|--------------------|
| API + admin console + test page | Workers (Hono) + static assets (`public/`) |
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

**Email:** Resend when `RESEND_API_KEY` and `MAIL_FROM` are set; otherwise the Cloudflare Email Service binding `EMAIL` if configured; otherwise each email, with its link, is printed to the Worker console.

**Participant API:** `GET /api/me` (who am I, kind, permissions), `GET /api/me/sessions` (my tests, each with a start/continue link), `GET /api/me/sessions/:id/report` (as the test's report visibility allows).

The frontend can call the API with typed requests: `hc<AppType>()` from `hono/client`, with `AppType` exported from `src/index.ts`.

## AI models: the adapter

Every agent calls one interface (`src/llm/`). The model is set per agent as `provider:model`:

| Variable | Used by | Default |
|----------|---------|---------|
| `LLM_DEFAULT` | all agents | `workers-ai:@cf/openai/gpt-oss-120b` |
| `LLM_GENERATOR` / `LLM_GRADER` / `LLM_REPORTER` | one agent | falls back to `LLM_DEFAULT` |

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

Then edit `.dev.vars`: set `BETTER_AUTH_SECRET` (any long random string) and `ADMIN_API_KEY`, and add `LLM_DEFAULT=mock:mock` to work offline.

```bash
npm run db:migrate:local
```

Create the local users and a sample test (usernames and passwords are in [`docs/LOCAL_TESTING.md`](docs/LOCAL_TESTING.md)):

```bash
npm run db:seed:local
```

To run offline with the mock agents (no Cloudflare login needed):

```bash
npm run dev:offline
```

To use real Workers AI instead (needs `wrangler login`):

```bash
npm run dev
```

Then open:
- `http://localhost:8787/admin.html`: enter your `ADMIN_API_KEY`, add topics, build the question bank, create and publish a test, and invite someone. (This console still uses the API key; sign-in screens come with the new frontend. The sign-in API is usable today, see `docs/LOCAL_TESTING.md`.)
- The invitation link (`/take.html#<token>`): take the test.

## Tests

```bash
npm test
```

```bash
npm run typecheck
```

The tests run inside the Workers runtime (Vitest + Miniflare) with D1, Workflows and the mock agents. They cover:
- The engine: auto-grading, shuffling, the ability estimate and question selection
- The model adapter, plus Workers AI and AI Gateway request shapes
- End-to-end flows: adaptive difficulty, follow-ups, reports, overrides and access control
- Accounts: sign-in, invite-only rules (no sign-up, SSO refusal), invitations (accept, expiry, reuse), CSRF, the admin key
- Roles and permissions: every staff route per permission, role CRUD, no escalation, the last-Admin guard
- Participants: account vs link delivery, My tests, report visibility, link-to-account conversion
- The typed client (`hc<AppType>`)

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

Set `AUTH_BASE_URL` in `wrangler.jsonc` to the app's public origin, then:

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
| `TRUSTED_ORIGINS` | var | Other origins allowed to call the API with cookies |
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
public/                 Admin console and test page (plain HTML/JS)
test/                   Vitest suites
```
