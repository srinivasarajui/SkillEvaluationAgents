# Testing the current version locally

A hands-on script for trying the app as an **admin** and as a **test taker**, using the offline fake AI agents. Each scenario says what to do and what you should see.

## 0. Start clean

`.dev.vars` should contain:

```
ADMIN_API_KEY=my-local-key
BETTER_AUTH_SECRET=any-long-random-string-for-local-dev
```

`BETTER_AUTH_SECRET` signs the session cookies. Without it, sign-in answers "Sign-in is not configured" under `npm run dev`; `npm run dev:offline` falls back to a local-only value. `dev:offline` always uses the fake agents (`mock:mock`).

Reset the local database (optional; deletes all local data), apply the schema, create the seeded users, and start the app:

```bash
rm -rf .wrangler/state/v3/d1
```

```bash
npm run db:migrate:local
```

```bash
npm run db:seed:local
```

```bash
npm run dev:offline
```

No Cloudflare login is needed. Emails are not sent locally: each one is printed in the terminal running the app, with its link, and every invitation also shows its link on screen to copy.

Sign in at `http://localhost:8787/login`. Staff land on the console (`/admin`), participants on My tests (`/me`). Use a separate private/incognito window for the test taker, so the two roles never share cookies.

## Seeded users

`npm run db:seed:local` creates these accounts (local development only; the passwords are fixed on purpose):

| Who | Username | Password | Can do |
|---|---|---|---|
| Ada Admin | `admin` | `ardhamaindha-admin` | Everything (built-in **Admin** role) |
| Ravi Reviewer | `reviewer` | `ardhamaindha-reviewer` | Custom **Reviewer** role: `dashboard.view`, `sessions.view`, `sessions.review` |
| Asha Employee | `asha` | `ardhamaindha-asha` | Participant: sees only her own tests |

It also creates the topics *JavaScript* and *SQL* with scope chips (plain JavaScript without TypeScript; standard SQL without PostgreSQL or MySQL), the cohort *Sample campus drive*, the team *Platform team* (Asha is in it), a published internal test **Sample: JavaScript and SQL basics** (10 minutes, 6 questions, Browser proctoring, so tick the consent box before Start), and an invitation to it for Asha. The seed prints Asha's private link (`/take#…`), which stays the same across seeds. Running the seed again leaves existing users and data alone.

For a remote database, `npm run db:seed:remote` creates one Admin from `SEED_ADMIN_EMAIL`, `SEED_ADMIN_USERNAME` and `SEED_ADMIN_PASSWORD` (12+ characters), and nothing else.

## How the fake agents answer (so you can steer the results)

With `mock:mock`, questions are generated with fixed content, so you know the right answers:

| Question type | Right answer |
|---|---|
| Single choice | the option **"Right answer"** |
| Multiple choice | **"Right 1"** and **"Right 2"** only |
| Matching | Alpha → **First**, Beta → **Second**, Gamma → **Third** |
| Ordering | **Step one, Step two, Step three, Step four** |
| Written answer | full marks if it contains: *Because of tradeoffs between performance and maintainability.* |
| Coding | full marks for `def sum_list(xs):` / `    return sum(xs)` |

Written, coding and follow-up answers are scored by keyword overlap. Any score below full marks triggers a "why" follow-up question, when follow-ups are on.

## 1. Admin: set up a test

1. Sign in as `admin` / `ardhamaindha-admin`. ✅ The **Dashboard** shows this week's activity, sessions in progress, average scores by topic, recent sessions and anything flagged for review.
2. **Topics:** add `React` with sub-topics `Hooks` and `State management`, then add `PostgreSQL`. ✅ Both appear; adding `react` again shows an "already exists" error.
3. **Question bank:** filter to React / Hooks, choose **Generate with AI**, type *Written answer*. ✅ Draft questions appear. **Activate** one (row actions menu). **New question** opens a form for each question type.
4. **Tests → New test:** title `Frontend engineer`, purpose *Internal*, 10 minutes, max 6 questions, tick both topics, keep all question types and follow-ups on, **Create draft**. ✅ It opens as *Draft*.
5. Click **Publish** and confirm. ✅ Status becomes *Published* and the **Invite someone** form appears.
6. Invite `Casey`, `casey@example.com`, *Candidate*, *Private link only*. ✅ The private link appears **once**, with a Copy button. Copy it.

## 2. Test taker: a strong run

1. Open the link in the private window. ✅ Intro shows Casey's name, the topics, sub-topics, time limit and question types.
2. Click **Start the assessment**. ✅ Question 1 appears with the time left. The timer stays calm: near the end it says "nearly done", never red or flashing.
3. Answer every question **correctly** (table above). Everything works from the keyboard: arrow keys in choices, a select per matching item, **Move up / Move down** buttons for ordering, and in the code editor Tab indents (press Esc, then Tab, to leave it). ✅ After correct answers, the difficulty rises; you can confirm this later in the admin view.
4. After the last question: ✅ "Your assessment is complete". Within a few seconds the report appears (internal tests show the full report to the taker), plus an offer to create an account.

## 3. Admin: review the result

1. Back in the console, open the test, then click Casey's name in **Sessions**. ✅ Overall score and level, per-topic scores with ± error, every question with the answer given, the score and who graded it (*auto* or *ai*), the full report and integrity signals.
2. **Override** one item: type a score (0–100) and save. ✅ It is tagged *human*, and the overall score updates.
3. **Give them an account** on the session page. ✅ An account invitation link to copy; after accepting it, Casey sees this test under My tests.

## 4. More scenarios to try

| # | Do this | You should see |
|---|---|---|
| 4.1 | Invite a second person and answer everything **wrong** | Difficulty drops; final score clearly lower than Asha's (below 4) |
| 4.2 | Answer a written question with `performance matters` | A "why … trade-off" follow-up appears, not numbered as a new question |
| 4.3 | Create a test with follow-ups **off** and repeat 4.2 | No follow-up |
| 4.4 | Click **Finish** early on the first question | Session ends as *finished early*; the open question is marked skipped |
| 4.5 | Create a *Hiring* test, finish it as a taker | The taker sees no report (hiring tests are evaluator-only by default) |
| 4.6 | Invite someone, then **Revoke** (session actions menu) before they start | Their link shows "This invitation has been revoked" |
| 4.7 | Start a test, reload the page mid-test | Same question and same remaining time come back |
| 4.8 | Open the same link in two tabs and answer in one | The other tab gets "already answered" and moves on after refresh |
| 4.9 | Start a 5-minute test and walk away for 6 minutes, then run the scheduled job (below) | Session closes as *time up* and is evaluated |
| 4.13 | Sign in as `reviewer` | Only Dashboard, Tests and Test takers in the menu; sessions open, but no edit or invite buttons |
| 4.14 | Sign in as `asha` | My tests with the sample test; finish it and open its report from there |
| 4.15 | **Users → Invite staff**, choose the Reviewer role, then open the link in a private window | Choose a username and password; you land on the console with Reviewer permissions |
| 4.16 | **Roles**: open the Admin role | Read-only; it can't be edited or deleted. A new role shows the permission catalog grouped and explained |
| 4.10 | Admin → session → **Re-evaluate** (or **Re-grade**) | Scores and report are recomputed; human overrides are kept |
| 4.11 | Edit a published test | Not allowed; only drafts can be edited |
| 4.12 | Create a *Bank only* test whose sub-topic has no active questions, publish, invite and start | **Known bug:** it publishes, and the taker gets zero questions |

Run the scheduled job (closes timed-out sessions, expires old invitations) without waiting 5 minutes:

```bash
curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=*/5+*+*+*+*"
```

## 5. Sign-in, roles and accounts (API)

Everything below can be done in the app; these `curl` checks show the API rules directly. A cookie file plays the browser.

Sign in as the admin and see who you are:

```bash
curl -s -c admin.jar -H 'Content-Type: application/json' -d '{"username":"admin","password":"ardhamaindha-admin"}' http://localhost:8787/api/auth/sign-in/username
```

```bash
curl -s -b admin.jar http://localhost:8787/api/me
```

✅ `kind: "staff"`, role *Admin*, and every permission.

| # | Do this | You should see |
|---|---|---|
| 5.1 | Sign in as `reviewer` (same command, other cookie file), then `GET /api/admin/dashboard` and `GET /api/admin/tests/<id>/sessions` | Both work |
| 5.2 | As `reviewer`, `POST /api/admin/topics` with `{"name":"X"}` | `403`: the Reviewer role has no `topics.manage` |
| 5.3 | Sign in as `asha`, then `GET /api/me/sessions` | The sample test with `action: "start"` and a `url`; open the url to take it |
| 5.4 | As `asha`, `GET /api/admin/topics` | `403`: participants never reach staff APIs |
| 5.5 | Finish Asha's test, then `GET /api/me/sessions` again and `GET /api/me/sessions/<id>/report` | Her score, and the full report (internal test) |
| 5.6 | Sign in with a wrong password four times quickly | `401`, then `429` (rate limit) |
| 5.7 | `POST /api/auth/sign-up/email` with any email and password | Refused: accounts are invite-only |
| 5.8 | As admin, `POST /api/admin/invitations` with `{"email":"new@vasista.test","kind":"staff","role_ids":["role_reviewer"]}` | `accept_url` in the response, and the same link printed in the app's terminal |
| 5.9 | Accept it: `POST /api/invitations/<token>/accept` with `{"username":"newbie","password":"a-long-password"}` (the token is the part after `#`) | `201` and a session cookie; the new user has the Reviewer permissions |
| 5.10 | Accept the same invitation again | `410`: invitations work once |
| 5.11 | As admin, `PUT /api/admin/users/seed_admin/roles` with `{"role_ids":[]}` | `409`: the last Admin can't be demoted |
| 5.12 | Invite an employee to a test (`kind: "employee"`) | `delivery: "account"`, an `account.accept_url`, and the copyable test `url` |
| 5.13 | Invite a candidate, then `POST /api/admin/people/<person_id>/account` | An account invitation; after accepting, the candidate's earlier test appears under `GET /api/me/sessions` |
| 5.14 | Send a form post with a foreign origin: `curl -b admin.jar -H 'Origin: https://evil.example' -d 'name=x' http://localhost:8787/api/admin/topics` | `403`: cross-site writes are blocked |

Cookie-authenticated writes from `curl`: JSON requests (`-H 'Content-Type: application/json'`) work without an `Origin` header, and a body sent with another content type gets `415`. Requests with no body, such as `DELETE` or `POST .../publish`, count as form-like for CSRF protection, so add the app's origin: `-H 'Origin: http://localhost:8787'`. Browsers always send `Origin`, and it must match the app. Calls with the `ADMIN_API_KEY` bearer need no `Origin`.

## 6. Look inside the database

```bash
npx wrangler d1 execute skill-eval-db --local --command "SELECT id, status, end_reason, overall_score FROM sessions"
```

```bash
npx wrangler d1 execute skill-eval-db --local --command "SELECT seq, type, difficulty, status, score, graded_by FROM session_items ORDER BY session_id, seq"
```

## 7. Automated tests

```bash
npm test
```

198 tests in two projects. **worker** (176, in the Workers runtime): engine, model adapter, providers, end-to-end flows, the bug-hunting suites (`test/bughunt.*.test.ts`), and accounts:
- `test/auth.test.ts`: sign-in, invite-only rules, invitations (accept, expiry, reuse), suspension, CSRF, the admin key
- `test/rbac.test.ts`: every staff route per permission, roles, no escalation, the last-Admin guard
- `test/participants.test.ts`: account vs link delivery, My tests, report visibility, link-to-account conversion
- `test/client.test.ts`: the typed `hc<AppType>` client and the mailer fallback
- `test/frontend-api.test.ts`: sign-in options, `has_account` on the test intro, the dashboard aggregates

Two tests are marked as expected failures for the known bug in 4.12. **web** (22, jsdom): answer inputs, timer announcements, formatting, the Markdown renderer, navigation by permission.

Browser tests, on a fresh database of their own (`.wrangler/e2e`, port 8791), so your local data is untouched:

```bash
npm run test:e2e
```

The smoke test signs in as the admin, creates and publishes a test, invites a link-only candidate, takes the test in a second browser context and opens the result. axe checks WCAG 2.2 AA on `/login`, `/take`, `/admin` and the other pages. It uses the installed Google Chrome (`PW_CHANNEL=chromium` for Playwright's own Chromium).

## 8. Real AI instead of the fake agents

Make sure `.dev.vars` has no `LLM_DEFAULT=mock:mock`, run `npx wrangler login`, then `npm run dev`. Questions, grading and reports now come from Workers AI (this can cost money), so the answer table above no longer applies.
