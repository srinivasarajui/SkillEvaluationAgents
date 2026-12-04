# Testing the current version locally

A hands-on script for trying the app as an **admin** and as a **test taker**, using the offline fake AI agents. Each scenario says what to do and what you should see.

## 0. Start clean

`.dev.vars` should contain:

```
ADMIN_API_KEY=my-local-key
LLM_DEFAULT=mock:mock
```

Reset the local database (optional; deletes all local data), apply the schema, and start the app with the scheduled-job test hook:

```bash
rm -rf .wrangler/state/v3/d1
```

```bash
npm run db:migrate:local
```

```bash
npm run dev:offline -- --test-scheduled
```

Admin console: `http://localhost:8787/admin.html`. Use a separate private/incognito window for the test taker, so the two roles never share a browser tab.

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

1. Open the admin console, go to **Settings**, paste `my-local-key`, and save. ✅ The home view loads.
2. **Topics:** add `React` with sub-topics `Hooks` and `State management`, then add `PostgreSQL`. ✅ Both appear; adding `react` again shows a "already exists" error.
3. **Question bank:** choose React / Hooks, type *Written answer*, click **Generate**. ✅ Draft questions appear. Click **Activate** on one.
4. **Tests:** create a test: title `Frontend engineer`, purpose *Internal*, 10 minutes, max 6 questions, tick both topics, keep all question types and follow-ups on. ✅ It opens in *draft*.
5. Click **Publish**. ✅ Status becomes *published* and an **Invite someone** form appears.
6. Invite `Asha`, `asha@example.com`. ✅ A private link appears **once**. Copy it.

## 2. Test taker: a strong run

1. Open the link in the private window. ✅ Intro shows Asha's name, the topics, sub-topics, time limit and question types.
2. Click **Start**. ✅ Question 1 appears with a countdown.
3. Answer every question **correctly** (table above). ✅ After correct answers, the difficulty rises; you can confirm this later in the admin view.
4. After the last question: ✅ "assessment is complete". Within a few seconds the report appears (internal tests show the full report to the taker).

## 3. Admin: review the result

1. Back in the admin console, open the test, then click **Open** on Asha's session. ✅ Overall score and level, per-topic scores with ± error, every question with the answer given, the score and who graded it (*auto* or *ai*), plus the full report.
2. Override one item: type a score (0–100) and save. ✅ It is tagged *human*, and the overall score updates.

## 4. More scenarios to try

| # | Do this | You should see |
|---|---|---|
| 4.1 | Invite a second person and answer everything **wrong** | Difficulty drops; final score clearly lower than Asha's (below 4) |
| 4.2 | Answer a written question with `performance matters` | A "why … trade-off" follow-up appears, not numbered as a new question |
| 4.3 | Create a test with follow-ups **off** and repeat 4.2 | No follow-up |
| 4.4 | Click **Finish** early on the first question | Session ends as *finished early*; the open question is marked skipped |
| 4.5 | Create a *Hiring* test, finish it as a taker | The taker sees no report (hiring tests are evaluator-only by default) |
| 4.6 | Invite someone, then **Revoke** before they start | Starting the test fails with "This invitation has been revoked" |
| 4.7 | Start a test, reload the page mid-test | Same question and same remaining time come back |
| 4.8 | Open the same link in two tabs and answer in one | The other tab gets "already answered" and moves on after refresh |
| 4.9 | Start a 5-minute test and walk away for 6 minutes, then run the scheduled job (below) | Session closes as *time up* and is evaluated |
| 4.10 | Admin → session → **Re-evaluate** (or **Re-grade**) | Scores and report are recomputed; human overrides are kept |
| 4.11 | Edit a published test | Not allowed; only drafts can be edited |
| 4.12 | Create a *Bank only* test whose sub-topic has no active questions, publish, invite and start | **Known bug:** it publishes, and the taker gets zero questions |

Run the scheduled job (closes timed-out sessions, expires old invitations) without waiting 5 minutes:

```bash
curl "http://localhost:8787/__scheduled?cron=*/5+*+*+*+*"
```

## 5. Look inside the database

```bash
npx wrangler d1 execute skill-eval-db --local --command "SELECT id, status, end_reason, overall_score FROM sessions"
```

```bash
npx wrangler d1 execute skill-eval-db --local --command "SELECT seq, type, difficulty, status, score, graded_by FROM session_items ORDER BY session_id, seq"
```

## 6. Automated tests

```bash
npm test
```

108 tests: engine, model adapter, providers, end-to-end flows, and the bug-hunting suites (`test/bughunt.*.test.ts`). Two are marked as expected failures for the known bug in 4.12.

## 7. Real AI instead of the fake agents

Remove `LLM_DEFAULT=mock:mock` from `.dev.vars`, run `npx wrangler login`, then `npm run dev`. Questions, grading and reports now come from Workers AI (this can cost money), so the answer table above no longer applies.
