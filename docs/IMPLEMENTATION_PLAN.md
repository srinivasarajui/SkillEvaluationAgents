# Implementation plan: from today's build to "ready for owner testing"

Goal: build every decided feature (docs/DECISIONS.md, docs/REQUIREMENTS.md v0.3.1, docs/ARCHITECTURE.md v0.3.1, docs/PROCTORING_RESEARCH.md) **fast**, test it ourselves, and open one PR for the owner to test.

Speed rules: prefer free tools already on the stack; prefer code we can test offline with the `mock` LLM; cut scope to what the owner can see and test, and park the rest in §6 with a reason.

## 1. Choices (made, not open)

| Need | Choice | Why |
|---|---|---|
| Agent framework | **Cloudflare Agents SDK** (`agents` 0.34.1) | Owner's decision. Durable Objects with state, scheduling, WebSocket chat, Workflows integration. Free tier covers dev. |
| Staff chat agents (Question Author, Test Builder) | `AIChatAgent` + `useAgentChat` from `@cloudflare/ai-chat` 0.12.3 / `@cloudflare/ai-chat/react` (in `agents` 0.34.1 the old `agents/ai-chat-agent` and `agents/ai-react` entries only throw; `@ai-sdk/react` 4.0.181 matches `ai` 7.0.177), AI SDK `ai` 7 tools with **human approval** for writes | Built into the Agents SDK we already add; no extra protocol. **AG-UI is deferred** (0.x package, 1 day old). |
| Model | Workers AI `@cf/openai/gpt-oss-120b` via the existing `provider:model` router; `mock:mock` offline | Free allowance, already wired. |
| Calibrator | Code-first: engine recommendation + seeded RNG + guardrails G1–G7; the LLM Calibrator is optional behind `AGENT_RUNTIME` (`off` default in tests, `on` per test) and always falls back to the engine | Fast, deterministic, testable. |
| Session runtime | Keep the Worker + D1 session path (proven, tested). `SessionAgent` Durable Object is **deferred** (§6). | Biggest risk and slowest part of the spec; the owner-visible behaviour (adaptive, surprises, exposure) does not need it. |
| Bank builds | Plain `WorkflowEntrypoint` `BankBuildWorkflow`, batches of ≤5, multi-level spread | As specified; no agent needed. |
| Near-duplicates | MinHash/Jaccard in code | Free, no vector DB. |
| Proctoring – browser | Native events (`visibilitychange`, `blur`, `fullscreenchange`, `copy/cut/paste/contextmenu`), native `BroadcastChannel` for a second tab, `react-idle-timer` 5.7.3 (log only), server-side IP/UA compare with `bowser` 2.15.1, second device via a per-session client lease in D1 | Research verdict; no DO needed for the lease. |
| Proctoring – camera | `@mediapipe/tasks-vision` (pin **1.2.3**, the previous stable; 1.3.0 is 1 day old) Face Detector in a Web Worker; consented low-res JPEG snapshots → private **R2** bucket; 90-day delete by cron | Research verdict. Face landmarker / phone detector later. |
| Storage | D1 (system of record), R2 (snapshots) | Free tier. |
| UI | Existing React 19 + TanStack + shadcn/ui; Muggulu tokens in `web/styles/theme.css` | Already built. |
| Tests | Vitest (workers pool) for API/engine, Vitest + Testing Library for web units, Playwright e2e (already set up) | Already set up. |

## 2. Foundation (one agent, before the parallel wave)

So parallel agents do not fight over shared files, one agent lands these first:
- **Migration `0003_features.sql`** with every new table/column used below (sessions: `end_kind`, `score_visibility`, `seed`, `proctoring_level`, `client_lease`, `cohort_id`, `team_id`; tables: `cohorts`, `teams`, `exposures`, `calibration_decisions`, `proctor_events`, `proctor_snapshots`, `integrity_reviews`, `scope_terms`, `scope_items`, `question_terms`, `bank_builds`, `bank_build_items`, `steward_proposals`, `agent_runs`; tests: `proctoring_level`, `surprise_rate`, `agent_runtime`).
- **Permissions:** add `proctoring.view`, `questions.review`, `cohorts.manage`, `agents.use` to `src/auth/permissions.ts` (Admin gets all).
- **Bindings:** R2 `SNAPSHOTS`, Workflow `BANK_BUILD_WORKFLOW`, DO `STAFF_AGENT` (+ migration tag), env `AGENT_RUNTIME`; `src/env.ts` types; test config.
- **Route mounts:** empty Hono routers `src/routes/proctoring.ts`, `scope.ts`, `bank.ts`, `agents.ts` mounted in `src/index.ts`; empty admin route files in `web/routes/` registered.
- Typecheck and all existing tests green.

## 3. Parallel work packages (each in its own worktree, owns its files)

| WP | Scope | Owns (main files) | Tests it must add |
|---|---|---|---|
| **A. Session lifecycle & adaptivity** | Early end = no score, `ended_early` record (question, time used, answers kept); walked-away time-up = scored, `score_visibility='staff'`, hidden from taker; active time-up scored normally (activity = last heartbeat/answer within 2 min); admin retake = fresh invite, never repeat seen questions; random first item (seeded); Calibrator guardrails G1–G7 + surprises (rate per test, never two in a row, ≤20%), all decisions logged; exposure control (per-person hard rule, cohort/team 90-day soft caps, 4-tier selection); cohorts & teams in invite flow; fix bank-only sub-topic publish bug (flip the `it.fails`) | `src/services/session.ts`, `src/services/results.ts`, `src/engine/*`, `src/agents/calibrator.ts`, `src/routes/session.ts`, `src/routes/me.ts` (visibility), take page end-test confirmation text, admin session detail labels | Early end / walked-away / retake / never-repeat / exposure / calibrator determinism & guardrails / bug fix |
| **B. Proctoring** | Levels Off/Browser/Camera per test (+ per-invite override); intro notice + consent + camera & lighting check + "camera can't see me well" opt-out; `useProctoring` hook (debounced events, second tab, idle log, fullscreen request on click); server lease for second device, IP/UA change; MediaPipe face count in Web Worker; snapshots to R2 (random + on event), signed short-lived staff URLs; integrity summary (low/medium/high, thresholds, never one event) + timeline + snapshots on admin session page; mark reviewed with note; 90-day purge in cron; never blocks, never changes score | `src/routes/proctoring.ts`, `src/services/proctoring.ts`, `web/features/proctoring/*`, `web/features/take/integrity.ts` (replace), admin session integrity panel component | Event ingest, lease/second device, summary thresholds, permission gating, purge, hook unit tests |
| **C. Scope model** | Scope terms (technologies/frameworks/libraries + versions, concepts, exclusions) per topic, sub-topic, test (test narrows only); chips UI on topic and test forms; vocabulary seed; code named-entity check; LLM Scope Judge; generator/grader/report prompts read the scope; selection filter on `question_terms`; `ScopeRecheckWorkflow`-lite as an admin "re-check scope" action; golden test: React state management ≠ Zustand | `src/services/scope.ts`, `src/agents/scopeJudge.ts`, `src/routes/scope.ts`, `src/agents/generator.ts`, `src/agents/grader.ts`, `src/agents/reporter.ts`, `web/features/scope/*` | Inheritance/narrowing, code check, judge mock, golden set |
| **D. Question bank build & Steward** | Generate for whole test / topic / sub-topic / type, one run → several difficulty levels (range, counts, balanced, fill gaps); `BankBuildWorkflow` with batches, validation, near-dup, scope check, progress; drafts with bulk review (approve/reject/edit); coverage matrix (scope × level × type); Bank Steward: stats (observed difficulty, exposure), proposals (relabel, retire, duplicate, out-of-scope, gap-fill) approved by staff | `src/workflows/bankBuild.ts`, `src/services/bank.ts`, `src/services/steward.ts`, `src/routes/bank.ts`, `web/features/bank/*`, `web/routes/admin.questions*.tsx` | Spread planning, batch workflow (mock), dedup, bulk review, coverage counts, proposals |
| **E. Staff agents (Agents SDK)** | `StaffAgent` (`AIChatAgent`) with two modes: **Question Author** (asks a few clarifying questions, proposes a build plan, starts `BankBuildWorkflow` on approval) and **Test Builder** (collects title, purpose, topics, scope, time, types, proctoring, then creates a **draft** test on approval); tools need explicit approval for writes; auth via Better Auth session + `agents.use`; chat panel UI with `useAgentChat`; mock model path for tests | `src/agents/staff/*`, `src/routes/agents.ts`, `web/features/agent-chat/*` | Tool calls create drafts only, permission gating, mock conversation |

Shared-file rule: a WP may make **small additive** edits to shared files (e.g. one line in `src/index.ts`, a new nav item) but must not restructure them. Migrations are not added by WPs; if a WP needs a column the foundation missed, it adds `0004_<wp>.sql` with a letter-suffixed name (`0004a_…`, `0004b_…`).

## 4. Integration, design and self-test (after the wave)

1. Merge WPs in order A → C → D → B → E; resolve conflicts; typecheck; `npm test`.
2. **Muggulu design pass** (Impeccable direction contract in `.impeccable/surfaces/*.md`): tokens, muggu progress strip on the take page, session muggu thumbnails on the dashboard, fixed topic hues, stamped states; `impeccable detect`; finish review.
3. **Self-test:** typecheck, full Vitest suite, Playwright e2e for admin + taker journeys (including early end, proctoring consent, agent chat with the mock model), axe accessibility checks.
4. Independent review (security, correctness, accessibility) → fixes.
5. Update `docs/LOCAL_TESTING.md`, README; open the PR.

## 5. Acceptance (what the owner will test)

- Admin signs in, uses the Test Builder chat to draft a test, sets scope chips, proctoring level and surprise rate, publishes.
- Question Author chat asks clarifying questions, builds a multi-level bank; drafts reviewed in bulk; coverage matrix fills.
- Taker: consent screen (camera test), first question random, difficulty moves with answers, no repeats on retake; End test → "no score" confirmation → ended-early record; walk away → staff see the score, taker does not.
- Staff: integrity summary with timeline and snapshots; calibration log; exposure stats; Steward proposals.

## 6. Deferred (with reason)

- `SessionAgent` Durable Object runtime and `shadow` mode: large, no owner-visible gain now; the classic path implements the same rules.
- AG-UI protocol: young package; Agents SDK chat covers the need.
- LLM second-opinion grading and human gate workflow: after the owner's first test round.
- Face landmarker (looking away), phone detection, screen share, live proctors, voice.
